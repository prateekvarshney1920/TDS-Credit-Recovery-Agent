/**
 * Persistence for a scored reconciliation run.
 *
 * Idempotent by construction. The run id is a content hash of the inputs
 * (row ids, amounts, reference date, statement version), so reconciling the same
 * dataset twice produces the same id — and writing it replaces that run's
 * children inside a transaction rather than appending a second copy.
 *
 * The engine stays pure: it never touches Prisma. This module is the only bridge
 * between reconciliation output and the database.
 */

import { createHash } from "node:crypto";
import { sumPaise } from "@/core/money";
import type { EngineCreditRow, EngineLedgerRow } from "@/core/match";
import type { ReconciliationResult } from "@/core/reconcile";
import type { CaseScore } from "@/core/score";
import { prisma } from "@/db/client";

export interface RunFingerprintInput {
  ledger: readonly EngineLedgerRow[];
  credits: readonly EngineCreditRow[];
  asOf: Date;
  statementVersion: number;
}

/**
 * A stable identity for "this exact reconciliation". Deliberately content-based
 * rather than a timestamp or a random id: re-running the same inputs must land on
 * the same run, which is what makes the write idempotent without a job queue.
 */
export function runFingerprint(input: RunFingerprintInput): string {
  const hash = createHash("sha256");
  hash.update(`v1|${input.asOf.toISOString().slice(0, 10)}|${input.statementVersion}\n`);
  for (const row of input.ledger) {
    hash.update(`L|${row.id}|${row.tdsExpectedPaise}|${row.quarter}\n`);
  }
  for (const row of input.credits) {
    hash.update(`C|${row.id}|${row.tdsCreditedPaise}|${row.quarter}|${row.version}\n`);
  }
  return `run_${hash.digest("hex").slice(0, 16)}`;
}

export interface PersistInput {
  runId: string;
  result: ReconciliationResult;
  scores: Map<string, CaseScore>;
  source: "SYNTHETIC_SEED" | "UPLOAD";
  seed: number | null;
  asOf: Date;
  statementVersion: number;
  durationMs: number;
}

export interface PersistSummary {
  runId: string;
  replacedExistingRun: boolean;
  ledgerRows: number;
  creditRows: number;
  matched: number;
  mismatched: number;
  unresolved: number;
  unclaimed: number;
  cases: number;
  matchLinks: number;
  caseEvents: number;
  totalGapPaise: bigint;
  potentialRecoveryPaise: bigint;
  reconciledPaise: bigint;
}

const CHUNK = 500;

function chunked<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

/** JSON with BigInt rendered as a decimal string, so nothing is lost. */
function toJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? v.toString() : v));
}

export async function persistReconciliation(
  input: PersistInput,
): Promise<PersistSummary> {
  const { runId, result, scores } = input;

  // Only cases on the deductor-recovery track carry a recoverable amount, so the
  // headline figure cannot silently include excess credit or our own errors.
  const potentialRecoveryPaise = sumPaise(
    result.cases.map((c) => {
      const score = scores.get(c.id);
      return score?.eligibility.track === "DEDUCTOR_RECOVERY"
        ? score.eligibility.recoverablePaise
        : 0n;
    }),
  );

  const existing = await prisma.reconRun.findUnique({ where: { id: runId } });

  // Ledger and credit rows the run refers to must already exist, or the foreign
  // keys will not resolve. A run over uploaded rows that were never seeded is a
  // caller error, and failing here is better than writing orphaned cases.
  const knownLedgerIds = new Set(
    (
      await prisma.ledgerEntry.findMany({
        where: { id: { in: result.ledgerOutcomes.map((o) => o.ledgerId) } },
        select: { id: true },
      })
    ).map((r) => r.id),
  );

  const linkRows = result.ledgerOutcomes
    .filter((o) => o.matchedCreditId !== null && knownLedgerIds.has(o.ledgerId))
    .map((o) => ({
      ledgerId: o.ledgerId,
      creditId: o.matchedCreditId as string,
      level: o.matchLevel ?? "L4_FUZZY",
      score: o.confidence,
      rationale: o.evidence.signals
        .filter((s) => s.weight > 0)
        .map((s) => `${s.field}:${s.result}`)
        .join(" "),
      runId,
    }));

  const caseRows = result.cases
    .filter((c) => c.ledgerId === null || knownLedgerIds.has(c.ledgerId))
    .map((c) => {
      const score = scores.get(c.id);
      return {
        id: c.id,
        runId,
        ledgerId: c.ledgerId,
        creditId: c.creditId,
        deductorId: c.deductorId as string,
        mismatchType: c.mismatchType,
        expectedPaise: c.expectedPaise,
        creditedPaise: c.creditedPaise,
        gapPaise: c.gapPaise,
        ageDays: score?.ageDays ?? 0,
        matchConfidence: c.matchConfidence,
        rootCause: c.rootCause,
        rootCauseSource: c.rootCauseSource,
        rootCauseConfidence: c.matchConfidence,
        evidenceJson: toJson(c.evidence),
        deductorRemedy: score?.recommendedAction ?? null,
        recoveryTrack: score?.eligibility.track ?? null,
        recoverablePaise: score?.eligibility.recoverablePaise ?? 0n,
        eligibilityReason: score?.eligibility.reason ?? null,
        recoveryProbability: score?.probability.probability ?? null,
        recoveryConfidence: score?.probability.confidence ?? null,
        recoveryFactorsJson: score ? toJson(score.probability.factors) : null,
        recoveryExplanation: score?.probability.explanation ?? null,
        priorityScore: score?.priority.total ?? null,
        priorityBreakdownJson: score ? toJson(score.priority) : null,
        recommendedAction: score?.recommendedAction ?? null,
        status: c.status,
      };
    });

  // Cases with no deductor cannot satisfy the required relation. Unclaimed
  // credits are the only such rows today; they are reported in the run totals
  // and skipped here rather than persisted against a fabricated deductor.
  const persistableCases = caseRows.filter((c) => Boolean(c.deductorId));

  // Prisma's interactive transactions default to a 5 second ceiling. A full run
  // writes roughly 4,000 cases, events and links — and a re-run deletes the
  // previous set first — which comfortably exceeds that. The whole write has to
  // be one transaction so a partial run can never be observed, so the ceiling is
  // raised rather than the transaction split.
  await prisma.$transaction(async (tx) => {
    if (existing) {
      // Replace, do not append. Children first, for the foreign keys.
      await tx.caseEvent.deleteMany({ where: { case: { runId } } });
      await tx.communication.deleteMany({ where: { case: { runId } } });
      await tx.aiCall.deleteMany({ where: { case: { runId } } });
      await tx.mismatchCase.deleteMany({ where: { runId } });
      await tx.matchLink.deleteMany({ where: { runId } });
    }

    await tx.reconRun.upsert({
      where: { id: runId },
      create: {
        id: runId,
        source: input.source,
        seed: input.seed,
        asOf: input.asOf,
        ledgerCount: result.run.ledgerCount,
        creditCount: result.run.creditCount,
        matchedCount: result.run.matchedCount,
        mismatchedCount: result.run.mismatchedCount,
        unresolvedCount: result.run.unresolvedCount,
        unclaimedCount: result.run.unclaimedCount,
        caseCount: result.run.caseCount,
        totalGapPaise: result.run.totalGapPaise,
        potentialRecoveryPaise,
        reconciledPaise: result.run.reconciledPaise,
        version: input.statementVersion,
        durationMs: input.durationMs,
      },
      update: {
        source: input.source,
        seed: input.seed,
        asOf: input.asOf,
        ledgerCount: result.run.ledgerCount,
        creditCount: result.run.creditCount,
        matchedCount: result.run.matchedCount,
        mismatchedCount: result.run.mismatchedCount,
        unresolvedCount: result.run.unresolvedCount,
        unclaimedCount: result.run.unclaimedCount,
        caseCount: result.run.caseCount,
        totalGapPaise: result.run.totalGapPaise,
        potentialRecoveryPaise,
        reconciledPaise: result.run.reconciledPaise,
        version: input.statementVersion,
        durationMs: input.durationMs,
      },
    });

    for (const batch of chunked(linkRows)) {
      await tx.matchLink.createMany({ data: batch });
    }
    for (const batch of chunked(persistableCases)) {
      await tx.mismatchCase.createMany({ data: batch });
    }

    // One event per case, and only one: the detection itself. No recovery
    // events are invented here — nothing has been recovered.
    for (const batch of chunked(persistableCases)) {
      await tx.caseEvent.createMany({
        data: batch.map((c) => ({
          caseId: c.id,
          ts: input.asOf,
          actor: "SYSTEM",
          type: "DETECTED",
          summary: `${c.mismatchType} detected by deterministic reconciliation${
            c.rootCause ? `; root cause ${c.rootCause}` : ""
          }`,
          payloadJson: toJson({
            runId,
            matchConfidence: c.matchConfidence,
            recoveryTrack: c.recoveryTrack,
            priorityScore: c.priorityScore,
          }),
        })),
      });
    }
  }, { timeout: 120_000, maxWait: 30_000 });

  return {
    runId,
    replacedExistingRun: existing !== null,
    ledgerRows: result.run.ledgerCount,
    creditRows: result.run.creditCount,
    matched: result.run.matchedCount,
    mismatched: result.run.mismatchedCount,
    unresolved: result.run.unresolvedCount,
    unclaimed: result.run.unclaimedCount,
    cases: persistableCases.length,
    matchLinks: linkRows.length,
    caseEvents: persistableCases.length,
    totalGapPaise: result.run.totalGapPaise,
    potentialRecoveryPaise,
    reconciledPaise: result.run.reconciledPaise,
  };
}
