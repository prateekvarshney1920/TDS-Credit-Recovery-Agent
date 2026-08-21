/**
 * The closed recovery loop: a simulated deductor reply, then verification by
 * re-reconciliation.
 *
 * The one invariant worth restating, because this file is where it would be
 * easiest to break:
 *
 *   RECOVERED is derived from re-reconciliation, never asserted.
 *
 * Nothing here branches on a case id, a hero key, a statement version, or a
 * response type to decide recovery. `verifyCase` re-runs the *same* Phase 2
 * engine over the revised statement and hands the engine's verdict to
 * `src/core/verify`, which is pure. The transition to RECOVERED is then asserted
 * against the state machine with actor SYSTEM, so an illegal edge throws before
 * anything is written.
 *
 * No AI is involved at any point. No clock is read except for the audit
 * timestamp, which callers may inject.
 */

import type { DeductorResponseType, MatchLevel, MismatchType } from "@/core/domain";
import type { ReconciliationResult } from "@/core/reconcile";
import { reconcile } from "@/core/reconcile";
import { assertTransition, type CaseStatus } from "@/core/state-machine";
import {
  checkEligibility,
  evaluateVerification,
  summariseVerification,
  type RevisedOutcome,
  type VerificationSubject,
  type VerificationVerdict,
} from "@/core/verify";
import { prisma } from "@/db/client";
import { ingestRevisedStatement, loadEngineDataset } from "@/db/dataset";
import { runFingerprint } from "@/db/persist";

export class CaseNotFoundError extends Error {
  constructor(caseId: string) {
    super(`No case with id ${caseId}`);
    this.name = "CaseNotFoundError";
  }
}

export class ResponseNotPermittedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResponseNotPermittedError";
  }
}

export class VerificationNotPermittedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VerificationNotPermittedError";
  }
}

// ─── Simulated deductor response ─────────────────────────────────────────────

export interface ResponseOutcome {
  caseId: string;
  responseType: DeductorResponseType;
  previousStatus: CaseStatus;
  caseStatus: CaseStatus;
  /** Always false. A reply is a promise; only verification moves money. */
  recovered: false;
  /** What the case is now waiting for. */
  nextStep: string;
}

/**
 * Record a simulated deductor reply and move the case accordingly.
 *
 * A `CORRECTION_FILED` reply is exactly that — a claim that a correction
 * statement was filed. It advances the workflow to CORRECTION_EXPECTED and
 * touches no financial column. Believing it would be the whole bug this phase
 * exists to prevent.
 */
export async function simulateDeductorResponse(input: {
  caseId: string;
  responseType: DeductorResponseType;
  note?: string;
  now?: Date;
}): Promise<ResponseOutcome> {
  const { caseId, responseType } = input;

  const row = await prisma.mismatchCase.findUnique({ where: { id: caseId } });
  if (!row) throw new CaseNotFoundError(caseId);

  const previousStatus = row.status as CaseStatus;
  if (previousStatus !== "AWAITING_RESPONSE") {
    throw new ResponseNotPermittedError(
      `case is ${previousStatus}; a deductor response can only be recorded while AWAITING_RESPONSE`,
    );
  }

  const stamp = input.now ?? new Date();
  const note = input.note?.trim();

  if (responseType === "NO_RESPONSE") {
    // Nothing changes. The absence of a reply is still worth recording, but it
    // is not a state change and must not be dressed up as one.
    await prisma.caseEvent.create({
      data: {
        caseId,
        ts: stamp,
        actor: "SYSTEM",
        type: "STATE_CHANGED",
        summary: `No response recorded — the case remains ${previousStatus}`,
        payloadJson: JSON.stringify({
          responseType,
          transitioned: false,
          note: note ?? null,
        }),
      },
    });
    return {
      caseId,
      responseType,
      previousStatus,
      caseStatus: previousStatus,
      recovered: false,
      nextStep: "send a follow-up, or escalate",
    };
  }

  const target: CaseStatus =
    responseType === "CORRECTION_FILED" ? "CORRECTION_EXPECTED" : "DISPUTED";
  const next = assertTransition(previousStatus, target, "SYSTEM");

  await prisma.$transaction(async (tx) => {
    await tx.caseEvent.create({
      data: {
        caseId,
        ts: stamp,
        actor: "SYSTEM",
        type: "REPLY_RECEIVED",
        summary:
          responseType === "CORRECTION_FILED"
            ? "Deductor reply: a correction statement has been filed (simulated)"
            : "Deductor reply: the deduction is disputed (simulated)",
        payloadJson: JSON.stringify({ responseType, note: note ?? null }),
      },
    });

    if (responseType === "CORRECTION_FILED") {
      await tx.caseEvent.create({
        data: {
          caseId,
          ts: stamp,
          actor: "SYSTEM",
          type: "CORRECTION_EXPECTED",
          summary:
            "Awaiting the revised statement. Nothing is recovered until re-reconciliation proves it.",
        },
      });
    }

    await tx.caseEvent.create({
      data: {
        caseId,
        ts: stamp,
        actor: "SYSTEM",
        type: "STATE_CHANGED",
        summary: `${previousStatus} -> ${next}`,
      },
    });

    // Only the lifecycle column moves. recoveredPaise is untouched.
    await tx.mismatchCase.update({ where: { id: caseId }, data: { status: next } });
  });

  return {
    caseId,
    responseType,
    previousStatus,
    caseStatus: next,
    recovered: false,
    nextStep:
      responseType === "CORRECTION_FILED"
        ? "verify against a revised tax statement"
        : "review the dispute with a human",
  };
}

// ─── Verification ────────────────────────────────────────────────────────────

export interface VerificationOutcome {
  caseId: string;
  verificationId: string | null;
  verificationRunId: string | null;
  statementVersion: number;
  status: VerificationVerdict["status"];
  code: VerificationVerdict["code"];
  reason: string;
  caseStatus: CaseStatus;
  /** Before: what the original reconciliation said. */
  previous: {
    status: CaseStatus;
    mismatchType: MismatchType;
    expectedPaise: bigint;
    creditedPaise: bigint;
    recoverablePaise: bigint;
  };
  /** After: what the same engine says about the revised statement. */
  revised: RevisedOutcome | null;
  amounts: {
    /** What Phase 3 identified as unclaimable. Never called "recovered". */
    identifiedGapPaise: bigint;
    /** Proven by this verification. Zero unless the status is VERIFIED_RECOVERED. */
    verifiedRecoveredPaise: bigint;
    remainingPaise: bigint;
  };
  criteria: VerificationVerdict["criteria"];
  evidenceSummary: string;
  /** True when this verification had already been performed for the same data. */
  idempotent: boolean;
  durationMs: number;
}

/**
 * Reconciliation results keyed by run fingerprint, so verifying a second case
 * against the same revised statement is a lookup rather than a second full
 * reconciliation. Bounded to the two most recent runs.
 */
const resultCache = new Map<string, ReconciliationResult>();
const CACHE_LIMIT = 2;

function cacheResult(runId: string, result: ReconciliationResult): void {
  resultCache.set(runId, result);
  while (resultCache.size > CACHE_LIMIT) {
    const oldest = resultCache.keys().next().value;
    if (oldest === undefined) break;
    resultCache.delete(oldest);
  }
}

/** Test hook. The cache is a speed optimisation, never a correctness one. */
export function clearVerificationCache(): void {
  resultCache.clear();
}

/** The persisted columns this module replays on an idempotent repeat. */
interface VerificationRecord {
  id: string;
  caseId: string;
  verificationRunId: string;
  statementVersion: number;
  status: string;
  code: string;
  reason: string;
  previousStatus: string;
  previousMismatchType: string;
  expectedPaise: bigint;
  previousCreditedPaise: bigint;
  previousRecoverablePaise: bigint;
  newOutcome: string;
  newMatchedCreditId: string | null;
  newMatchLevel: string | null;
  newConfidence: number;
  newCreditedPaise: bigint;
  verifiedRecoveredPaise: bigint;
  remainingPaise: bigint;
  criteriaJson: string;
  evidenceSummary: string;
}

/** Replays a persisted verdict, so a repeat verification recomputes nothing. */
function outcomeFromRecord(
  record: VerificationRecord,
  caseStatus: CaseStatus,
  startedAt: number,
): VerificationOutcome {
  return {
    caseId: record.caseId,
    verificationId: record.id,
    verificationRunId: record.verificationRunId,
    statementVersion: record.statementVersion,
    status: record.status as VerificationVerdict["status"],
    code: record.code as VerificationVerdict["code"],
    reason: record.reason,
    caseStatus,
    previous: {
      status: record.previousStatus as CaseStatus,
      mismatchType: record.previousMismatchType as MismatchType,
      expectedPaise: record.expectedPaise,
      creditedPaise: record.previousCreditedPaise,
      recoverablePaise: record.previousRecoverablePaise,
    },
    revised: {
      outcome: record.newOutcome as RevisedOutcome["outcome"],
      matchedCreditId: record.newMatchedCreditId,
      matchLevel: record.newMatchLevel as MatchLevel | null,
      confidence: record.newConfidence,
      creditedPaise: record.newCreditedPaise,
      duplicateCreditIds: [],
      matchedCreditVersion: record.newMatchedCreditId ? record.statementVersion : null,
    },
    amounts: {
      identifiedGapPaise: record.previousRecoverablePaise,
      verifiedRecoveredPaise: record.verifiedRecoveredPaise,
      remainingPaise: record.remainingPaise,
    },
    criteria: JSON.parse(record.criteriaJson) as VerificationVerdict["criteria"],
    evidenceSummary: record.evidenceSummary,
    idempotent: true,
    durationMs: Math.round(performance.now() - startedAt),
  };
}

export async function verifyCase(input: {
  caseId: string;
  statementVersion: number;
  now?: Date;
}): Promise<VerificationOutcome> {
  const startedAt = performance.now();
  const { caseId, statementVersion } = input;

  const row = await prisma.mismatchCase.findUnique({
    where: { id: caseId },
    include: { run: true },
  });
  if (!row) throw new CaseNotFoundError(caseId);

  const subject: VerificationSubject = {
    caseId,
    status: row.status as CaseStatus,
    recoveryTrack: row.recoveryTrack,
    mismatchType: row.mismatchType as MismatchType,
    expectedPaise: row.expectedPaise,
    creditedPaise: row.creditedPaise,
    recoverablePaise: row.recoverablePaise,
  };

  const previous = {
    status: subject.status,
    mismatchType: subject.mismatchType,
    expectedPaise: subject.expectedPaise,
    creditedPaise: subject.creditedPaise,
    recoverablePaise: subject.recoverablePaise,
  };

  // ── An already-recovered case is answered from its own proof. Re-verifying a
  //    terminal case must return what was proved, not "no longer eligible".
  if (subject.status === "RECOVERED") {
    const proof = await prisma.verification.findFirst({
      where: { caseId, status: "VERIFIED_RECOVERED" },
      orderBy: { verifiedAt: "desc" },
    });
    if (proof) return outcomeFromRecord(proof, subject.status, startedAt);
  }

  // ── Refuse before touching anything. An internal correction has nothing to
  //    verify, and dragging it through the loop would misrepresent it.
  const eligibility = checkEligibility(subject);
  if (!eligibility.eligible) {
    const verdict = evaluateVerification({
      subject,
      revised: emptyRevisedOutcome(subject),
      revisedDataExists: false,
    });
    return {
      caseId,
      verificationId: null,
      verificationRunId: null,
      statementVersion,
      status: verdict.status,
      code: verdict.code,
      reason: verdict.reason,
      caseStatus: subject.status,
      previous,
      revised: null,
      amounts: {
        identifiedGapPaise: subject.recoverablePaise,
        verifiedRecoveredPaise: 0n,
        remainingPaise: subject.recoverablePaise,
      },
      criteria: verdict.criteria,
      evidenceSummary: verdict.reason,
      idempotent: false,
      durationMs: Math.round(performance.now() - startedAt),
    };
  }

  if (!row.ledgerId) {
    throw new VerificationNotPermittedError(
      "the case has no ledger row, so there is no claim to re-reconcile",
    );
  }

  // ── The revised statement. Ingested from the Phase 1 fixture, once. A seed
  //    mismatch refuses rather than ingesting a foreign statement; the dataset
  //    then carries no revised rows and the verdict is NO_REVISED_DATA.
  if (statementVersion > 1) {
    await ingestRevisedStatement({ seed: row.run.seed, statementVersion });
  }

  const dataset = await loadEngineDataset(statementVersion);
  const verificationRunId = runFingerprint({
    ledger: dataset.ledger,
    credits: dataset.credits,
    asOf: row.run.asOf,
    statementVersion,
  });

  // ── Idempotency. Same case, same re-reconciliation, same answer — returned
  //    from the record rather than recomputed, and no second set of events.
  const existing = await prisma.verification.findUnique({
    where: { caseId_verificationRunId: { caseId, verificationRunId } },
  });
  if (existing) {
    return outcomeFromRecord(existing, subject.status, startedAt);
  }

  const stamp = input.now ?? new Date();

  // ── Enter VERIFICATION_PENDING. Asserted, not assumed.
  let caseStatus = subject.status;
  if (caseStatus !== "VERIFICATION_PENDING") {
    caseStatus = assertTransition(caseStatus, "VERIFICATION_PENDING", "SYSTEM");
    await prisma.mismatchCase.update({
      where: { id: caseId },
      data: { status: caseStatus },
    });
    await prisma.caseEvent.create({
      data: {
        caseId,
        ts: stamp,
        actor: "SYSTEM",
        type: "STATE_CHANGED",
        summary: `${subject.status} -> ${caseStatus}`,
      },
    });
  }

  await prisma.caseEvent.create({
    data: {
      caseId,
      ts: stamp,
      actor: "SYSTEM",
      type: "VERIFICATION_STARTED",
      summary: `Re-reconciling against statement v${statementVersion} (${dataset.revisedRowCount} revised rows)`,
      payloadJson: JSON.stringify({ verificationRunId, statementVersion }),
    },
  });

  // ── The same engine, over the revised statement.
  let result = resultCache.get(verificationRunId);
  if (!result) {
    result = reconcile(dataset.ledger, dataset.credits, { runId: verificationRunId });
    cacheResult(verificationRunId, result);
  }

  const engineOutcome = result.ledgerOutcomes.find((o) => o.ledgerId === row.ledgerId);
  const creditVersionById = new Map(dataset.credits.map((c) => [c.id, c.version]));
  const revised: RevisedOutcome = engineOutcome
    ? {
        outcome: engineOutcome.outcome,
        matchedCreditId: engineOutcome.matchedCreditId,
        matchLevel: engineOutcome.matchLevel,
        confidence: engineOutcome.confidence,
        creditedPaise: engineOutcome.creditedPaise,
        duplicateCreditIds: engineOutcome.duplicateCreditIds,
        matchedCreditVersion: engineOutcome.matchedCreditId
          ? creditVersionById.get(engineOutcome.matchedCreditId) ?? null
          : null,
      }
    : emptyRevisedOutcome(subject);

  // ── The verdict, from the pure rule.
  const subjectNow: VerificationSubject = { ...subject, status: caseStatus };
  const verdict = evaluateVerification({
    subject: subjectNow,
    revised,
    revisedDataExists: dataset.revisedRowCount > 0,
  });

  const evidenceSummary = summariseVerification({
    subject: subjectNow,
    revised,
    verdict,
    statementVersion,
  });

  const recovered = verdict.status === "VERIFIED_RECOVERED";
  // Asserted against the state machine, with actor SYSTEM. An illegal edge
  // throws here rather than writing a wrong status.
  const finalStatus = recovered
    ? assertTransition(caseStatus, "RECOVERED", "SYSTEM")
    : caseStatus;

  const verification = await prisma.$transaction(async (tx) => {
    const created = await tx.verification.create({
      data: {
        caseId,
        verificationRunId,
        statementVersion,
        status: verdict.status,
        code: verdict.code,
        reason: verdict.reason,
        previousStatus: subject.status,
        previousMismatchType: subject.mismatchType,
        previousRootCause: row.rootCause,
        expectedPaise: subject.expectedPaise,
        previousCreditedPaise: subject.creditedPaise,
        previousRecoverablePaise: subject.recoverablePaise,
        newOutcome: revised.outcome,
        newMatchedCreditId: revised.matchedCreditId,
        newMatchLevel: revised.matchLevel,
        newConfidence: revised.confidence,
        newCreditedPaise: revised.creditedPaise,
        newDuplicateCount: revised.duplicateCreditIds.length,
        verifiedRecoveredPaise: verdict.verifiedRecoveredPaise,
        newlyClaimablePaise: verdict.newlyClaimablePaise,
        remainingPaise: verdict.remainingPaise,
        criteriaJson: JSON.stringify(verdict.criteria),
        evidenceSummary,
        actor: "SYSTEM",
        verifiedAt: stamp,
      },
    });

    await tx.caseEvent.create({
      data: {
        caseId,
        ts: stamp,
        actor: "SYSTEM",
        type: recovered ? "VERIFICATION_COMPLETED" : "VERIFICATION_FAILED",
        summary: recovered
          ? `Verification passed: ${evidenceSummary}`
          : `Verification did not prove recovery: ${verdict.reason}`,
        payloadJson: JSON.stringify({
          verificationId: created.id,
          verificationRunId,
          code: verdict.code,
        }),
      },
    });

    if (recovered) {
      // The amount comes from the verification, which derived it from the
      // engine's own numbers. Nothing is written here that was not computed.
      await tx.mismatchCase.update({
        where: { id: caseId },
        data: { status: finalStatus, recoveredPaise: verdict.verifiedRecoveredPaise },
      });
      await tx.caseEvent.create({
        data: {
          caseId,
          ts: stamp,
          actor: "SYSTEM",
          type: "RECOVERED",
          summary: `Credit recovered and verified: ${verdict.verifiedRecoveredPaise} paise, derived from re-reconciliation`,
          payloadJson: JSON.stringify({
            verificationId: created.id,
            verifiedRecoveredPaise: verdict.verifiedRecoveredPaise.toString(),
          }),
        },
      });
      await tx.caseEvent.create({
        data: {
          caseId,
          ts: stamp,
          actor: "SYSTEM",
          type: "STATE_CHANGED",
          summary: `${caseStatus} -> ${finalStatus}`,
        },
      });
    }

    return created;
  });

  // The re-reconciliation itself, recorded once per fingerprint so the numbers
  // behind a verification stay auditable.
  await prisma.reconRun.upsert({
    where: { id: verificationRunId },
    update: {},
    create: {
      id: verificationRunId,
      source: row.run.source,
      seed: row.run.seed,
      asOf: row.run.asOf,
      ledgerCount: result.run.ledgerCount,
      creditCount: result.run.creditCount,
      matchedCount: result.run.matchedCount,
      mismatchedCount: result.run.mismatchedCount,
      unresolvedCount: result.run.unresolvedCount,
      unclaimedCount: result.run.unclaimedCount,
      caseCount: result.run.caseCount,
      totalGapPaise: result.run.totalGapPaise,
      reconciledPaise: result.run.reconciledPaise,
      version: statementVersion,
    },
  });

  return {
    caseId,
    verificationId: verification.id,
    verificationRunId,
    statementVersion,
    status: verdict.status,
    code: verdict.code,
    reason: verdict.reason,
    caseStatus: finalStatus,
    previous,
    revised,
    amounts: {
      identifiedGapPaise: subject.recoverablePaise,
      verifiedRecoveredPaise: verdict.verifiedRecoveredPaise,
      remainingPaise: verdict.remainingPaise,
    },
    criteria: verdict.criteria,
    evidenceSummary,
    idempotent: false,
    durationMs: Math.round(performance.now() - startedAt),
  };
}

/** Stands in when the engine produced no outcome for the claim at all. */
function emptyRevisedOutcome(subject: VerificationSubject): RevisedOutcome {
  return {
    outcome: subject.mismatchType,
    matchedCreditId: null,
    matchLevel: null,
    confidence: 0,
    creditedPaise: 0n,
    duplicateCreditIds: [],
    matchedCreditVersion: null,
  };
}

// ─── Read side ───────────────────────────────────────────────────────────────

export async function listVerifications(caseId: string) {
  const row = await prisma.mismatchCase.findUnique({
    where: { id: caseId },
    select: {
      id: true,
      status: true,
      recoveryTrack: true,
      recoverablePaise: true,
      recoveredPaise: true,
    },
  });
  if (!row) throw new CaseNotFoundError(caseId);

  const verifications = await prisma.verification.findMany({
    where: { caseId },
    orderBy: { verifiedAt: "desc" },
  });

  return { caseRow: row, verifications };
}
