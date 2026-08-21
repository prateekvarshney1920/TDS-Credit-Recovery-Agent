import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeGateway } from "@/agents/gateway";
import {
  approveCommunication,
  draftCommunication,
  buildCommunicationBrief,
  deterministicDraft,
} from "@/agents/communicator";
import {
  CASE_INCLUDE,
  buildEvidenceBundle,
  investigateCase,
  type EvidenceBundle,
  type InvestigationResult,
} from "@/agents/investigator";
import { APP } from "@/config/app";
import { utcDate } from "@/core/calendar";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type ScoringDeductor } from "@/core/score";
import type { CaseStatus } from "@/core/state-machine";
import { DEFAULT_SEED } from "@/data/generator";
import { HERO_CASES } from "@/data/hero-cases";
import { prisma } from "@/db/client";
import { ingestRevisedStatement, loadEngineDataset } from "@/db/dataset";
import { persistReconciliation, runFingerprint } from "@/db/persist";
import {
  CaseNotFoundError,
  ResponseNotPermittedError,
  clearVerificationCache,
  listVerifications,
  simulateDeductorResponse,
  verifyCase,
} from "@/db/recovery";

/**
 * The closed recovery loop, end to end, against the real reconciliation engine.
 *
 * No AI is required anywhere in this suite except where the workflow genuinely
 * involves it (investigate, draft), and there a FakeGateway stands in. Nothing
 * here touches a network.
 */
const AS_OF = utcDate(2025, 2, 15);
const SENDER = { organisation: APP.entity.name, pan: APP.entity.pan };

let runId = "";
const caseIdByKey = new Map<string, string>();
/** A non-hero case the revised statement fully corrects. */
let recoverableCaseId = "";
/** A non-hero case the revised statement leaves mismatched. */
let stuckCaseId = "";

beforeAll(async () => {
  const v1 = await loadEngineDataset(1);
  if (v1.ledger.length === 0) return;

  runId = runFingerprint({
    ledger: v1.ledger,
    credits: v1.credits,
    asOf: AS_OF,
    statementVersion: 1,
  });
  const result = reconcile(v1.ledger, v1.credits, { runId });
  const deductorRows = await prisma.deductor.findMany({ orderBy: { id: "asc" } });
  const deductors: ScoringDeductor[] = deductorRows.map((d) => ({
    id: d.id,
    segment: d.segment,
    priorCorrectionRate: d.priorCorrectionRate,
    avgResponseDays: d.avgResponseDays,
    contactEmail: d.contactEmail,
  }));
  await persistReconciliation({
    runId,
    result,
    scores: scoreCases(result, { asOf: AS_OF, deductors, ledger: v1.ledger }),
    source: "SYNTHETIC_SEED",
    seed: DEFAULT_SEED,
    asOf: AS_OF,
    statementVersion: 1,
    durationMs: 0,
  });

  for (const hero of HERO_CASES) {
    const row = await prisma.mismatchCase.findFirst({
      where: { runId, ledgerId: hero.ledgerId },
      select: { id: true },
    });
    if (row) caseIdByKey.set(hero.key, row.id);
  }

  // Pick the working cases by re-reconciling the revised statement here, so the
  // tests below assert on real engine verdicts rather than assumptions. The
  // result is cached by fingerprint, so verifyCase reuses this same run.
  await ingestRevisedStatement({ seed: DEFAULT_SEED });
  const v2 = await loadEngineDataset(2);
  const revisedRunId = runFingerprint({
    ledger: v2.ledger,
    credits: v2.credits,
    asOf: AS_OF,
    statementVersion: 2,
  });
  const revised = reconcile(v2.ledger, v2.credits, { runId: revisedRunId });
  const byLedger = new Map(revised.ledgerOutcomes.map((o) => [o.ledgerId, o]));

  const heroLedgerIds = new Set(HERO_CASES.map((h) => h.ledgerId));
  const candidates = await prisma.mismatchCase.findMany({
    where: { runId, recoveryTrack: "DEDUCTOR_RECOVERY", recoverablePaise: { gt: 0 } },
    orderBy: { id: "asc" },
  });
  for (const row of candidates) {
    if (!row.ledgerId || heroLedgerIds.has(row.ledgerId)) continue;
    const outcome = byLedger.get(row.ledgerId);
    if (!outcome) continue;
    const fullyFixed =
      outcome.outcome === "MATCHED" &&
      outcome.creditedPaise >= row.expectedPaise &&
      outcome.duplicateCreditIds.length === 0;
    if (fullyFixed && !recoverableCaseId) recoverableCaseId = row.id;
    if (!fullyFixed && !stuckCaseId) stuckCaseId = row.id;
    if (recoverableCaseId && stuckCaseId) break;
  }
});

afterAll(async () => {
  if (runId) {
    await prisma.verification.deleteMany({ where: { case: { runId } } });
    await prisma.communication.deleteMany({ where: { case: { runId } } });
    await prisma.investigation.deleteMany({ where: { case: { runId } } });
    await prisma.aiCall.deleteMany({ where: { case: { runId } } });
    await prisma.caseEvent.deleteMany({ where: { case: { runId } } });
    await prisma.mismatchCase.deleteMany({ where: { runId } });
    await prisma.matchLink.deleteMany({ where: { runId } });
    await prisma.reconRun.deleteMany({ where: { version: 2 } });
    await prisma.reconRun.deleteMany({ where: { id: runId } });
    await prisma.taxCreditEntry.deleteMany({ where: { version: 2 } });
  }
  clearVerificationCache();
  await prisma.$disconnect();
});

const caseOf = (key: string) => caseIdByKey.get(key) as string;

/** Test staging only. The workflow tests below use the real transitions. */
async function stage(caseId: string, status: CaseStatus): Promise<void> {
  await prisma.mismatchCase.update({ where: { id: caseId }, data: { status } });
}

const events = (caseId: string) => prisma.caseEvent.findMany({ where: { caseId } });
const caseRow = (caseId: string) => prisma.mismatchCase.findUnique({ where: { id: caseId } });

/**
 * A plausible investigation, composed from the bundle so it invents nothing.
 * Mirrors the shape the Phase 4 guardrails accept.
 */
function investigationFor(bundle: EvidenceBundle): InvestigationResult {
  const fields = bundle.signals.map((s) => s.field);
  return {
    finding: {
      rootCause: (bundle.rootCause ?? "UNKNOWN") as InvestigationResult["finding"]["rootCause"],
      confidence: 0.88,
      whatHappened:
        "The deterministic comparison shows the reported statement entry does not reconcile to our ledger entry on the field the engine flagged.",
      whyItMatters:
        "Until it is corrected the credit cannot be set off against our tax liability.",
    },
    evidence: [
      {
        field: (fields[0] ?? "candidateCount") as InvestigationResult["evidence"][number]["field"],
        observation: "The field comparison in the evidence records a disagreement here.",
        importance: "HIGH",
      },
      {
        field: (fields[1] ?? "candidateCount") as InvestigationResult["evidence"][number]["field"],
        observation: "A second signal is consistent with the same explanation.",
        importance: "MEDIUM",
      },
    ],
    recovery: {
      recommendedAction:
        (bundle.recovery.deterministicAction ??
          "MANUAL_REVIEW") as InvestigationResult["recovery"]["recommendedAction"],
      reason: "This is the remedy that matches the disagreement the evidence records.",
      expectedOutcome: "The statement entry reconciles to our ledger entry once corrected.",
      estimatedEffort: "LOW",
    },
    communication: {
      shouldContactDeductor: bundle.recovery.track === "DEDUCTOR_RECOVERY",
      reason: "The party who filed the statement is the only one who can amend it.",
    },
    uncertainty: { hasMaterialUncertainty: false, reason: "" },
  };
}

describe("setup", () => {
  it("found the hero cases and two working cases", () => {
    expect(caseIdByKey.size, "database must be seeded — run `npm run seed`").toBe(
      HERO_CASES.length,
    );
    expect(recoverableCaseId, "expected a case the revised statement fixes").not.toBe("");
    expect(stuckCaseId, "expected a case the revised statement does not fix").not.toBe("");
  });

  it("ingests the revised statement idempotently", async () => {
    const first = await ingestRevisedStatement({ seed: DEFAULT_SEED });
    expect(first.alreadyIngested).toBe(true);
    const count = await prisma.taxCreditEntry.count({ where: { version: 2 } });
    expect(count).toBeGreaterThan(1_000);

    const second = await ingestRevisedStatement({ seed: DEFAULT_SEED });
    expect(second.rowsInserted).toBe(0);
    expect(await prisma.taxCreditEntry.count({ where: { version: 2 } })).toBe(count);
  });

  it("applies the merge rule: the revised quarter, the original ones", async () => {
    const v2 = await loadEngineDataset(2);
    expect(v2.versionByQuarter[3]).toBe(2);
    expect(v2.versionByQuarter[1]).toBe(1);
    expect(v2.versionByQuarter[2]).toBe(1);
    expect(v2.versionByQuarter[4]).toBe(1);
    expect(v2.revisedRowCount).toBeGreaterThan(0);
    // Requesting version 1 must never see revised rows.
    const v1 = await loadEngineDataset(1);
    expect(v1.revisedRowCount).toBe(0);
    expect(v1.versionByQuarter[3]).toBe(1);
  });
});

describe("the simulated deductor response", () => {
  it("CORRECTION_FILED reaches CORRECTION_EXPECTED and recovers nothing", async () => {
    const caseId = stuckCaseId;
    await stage(caseId, "AWAITING_RESPONSE");
    const before = await caseRow(caseId);

    const outcome = await simulateDeductorResponse({ caseId, responseType: "CORRECTION_FILED" });

    expect(outcome.caseStatus).toBe("CORRECTION_EXPECTED");
    expect(outcome.recovered).toBe(false);
    // The whole point: a promise to file is not a filing.
    expect(outcome.caseStatus).not.toBe("RECOVERED");

    const after = await caseRow(caseId);
    expect(after?.status).toBe("CORRECTION_EXPECTED");
    expect(after?.recoveredPaise).toBe(0n);
    // Financial columns are untouched by a reply.
    expect(after?.expectedPaise).toBe(before?.expectedPaise);
    expect(after?.creditedPaise).toBe(before?.creditedPaise);
    expect(after?.recoverablePaise).toBe(before?.recoverablePaise);

    const log = await events(caseId);
    expect(log.some((e) => e.type === "REPLY_RECEIVED")).toBe(true);
    expect(log.some((e) => e.type === "CORRECTION_EXPECTED")).toBe(true);
    expect(log.some((e) => e.type === "RECOVERED")).toBe(false);
    expect(log.some((e) => e.type === "VERIFICATION_COMPLETED")).toBe(false);
  });

  it("NO_RESPONSE leaves the case exactly where it was", async () => {
    const caseId = caseOf("H3");
    await stage(caseId, "AWAITING_RESPONSE");

    const outcome = await simulateDeductorResponse({ caseId, responseType: "NO_RESPONSE" });
    expect(outcome.caseStatus).toBe("AWAITING_RESPONSE");
    expect(outcome.previousStatus).toBe("AWAITING_RESPONSE");
    expect((await caseRow(caseId))?.status).toBe("AWAITING_RESPONSE");

    const log = await events(caseId);
    // Recorded, but not dressed up as a reply that never came.
    expect(log.some((e) => e.type === "REPLY_RECEIVED")).toBe(false);
    expect(log.some((e) => e.summary.includes("No response recorded"))).toBe(true);
  });

  it("DISPUTED routes to the dispute path", async () => {
    const caseId = caseOf("H2");
    await stage(caseId, "AWAITING_RESPONSE");

    const outcome = await simulateDeductorResponse({
      caseId,
      responseType: "DISPUTED",
      note: "They say the payment was to a different vendor.",
    });
    expect(outcome.caseStatus).toBe("DISPUTED");
    expect(outcome.recovered).toBe(false);
    expect((await caseRow(caseId))?.recoveredPaise).toBe(0n);
  });

  it("refuses a reply for a case that is not awaiting one", async () => {
    const caseId = caseOf("H2");
    expect((await caseRow(caseId))?.status).toBe("DISPUTED");
    await expect(
      simulateDeductorResponse({ caseId, responseType: "CORRECTION_FILED" }),
    ).rejects.toThrow(ResponseNotPermittedError);
  });

  it("rejects an unknown case", async () => {
    await expect(
      simulateDeductorResponse({ caseId: "case_nope_000001", responseType: "NO_RESPONSE" }),
    ).rejects.toThrow(CaseNotFoundError);
  });
});

describe("verification derives recovery from re-reconciliation", () => {
  it("recovers a case the revised statement genuinely fixes", async () => {
    const caseId = recoverableCaseId;
    await stage(caseId, "CORRECTION_EXPECTED");
    const before = await caseRow(caseId);

    const outcome = await verifyCase({ caseId, statementVersion: 2 });

    expect(outcome.status).toBe("VERIFIED_RECOVERED");
    expect(outcome.code).toBe("RECOVERED_FULL_CREDIT_ATTRIBUTED");
    expect(outcome.caseStatus).toBe("RECOVERED");
    // The engine's own verdict, not ours.
    expect(outcome.revised?.outcome).toBe("MATCHED");
    expect(outcome.revised?.matchedCreditId).not.toBeNull();
    // Matched against a row from the revised statement.
    expect(outcome.revised?.matchedCreditVersion).toBe(2);

    const after = await caseRow(caseId);
    expect(after?.status).toBe("RECOVERED");
    expect(after?.recoveredPaise).toBe(before?.recoverablePaise);
    expect(after?.recoveredPaise).toBe(outcome.amounts.verifiedRecoveredPaise);
    // The identified figures are unchanged; recovery is recorded alongside them.
    expect(after?.expectedPaise).toBe(before?.expectedPaise);
    expect(after?.recoverablePaise).toBe(before?.recoverablePaise);

    const log = await events(caseId);
    expect(log.some((e) => e.type === "VERIFICATION_STARTED")).toBe(true);
    expect(log.some((e) => e.type === "VERIFICATION_COMPLETED")).toBe(true);
    expect(log.some((e) => e.type === "RECOVERED" && e.actor === "SYSTEM")).toBe(true);
    expect(log.some((e) => e.type === "VERIFICATION_FAILED")).toBe(false);
  });

  it("persists the verification record with both sides of the comparison", async () => {
    const { verifications } = await listVerifications(recoverableCaseId);
    expect(verifications).toHaveLength(1);

    const record = verifications[0];
    expect(record.status).toBe("VERIFIED_RECOVERED");
    expect(record.statementVersion).toBe(2);
    expect(record.actor).toBe("SYSTEM");
    expect(record.verificationRunId).toMatch(/^run_[0-9a-f]{16}$/);
    expect(record.previousStatus).toBe("CORRECTION_EXPECTED");
    expect(record.previousMismatchType).not.toBe("MATCHED");
    expect(record.newOutcome).toBe("MATCHED");
    expect(record.newCreditedPaise).toBeGreaterThanOrEqual(record.expectedPaise);
    expect(record.verifiedRecoveredPaise).toBeGreaterThan(0n);
    expect(record.remainingPaise).toBe(0n);
    expect(record.evidenceSummary).toContain("statement v2");
    expect(JSON.parse(record.criteriaJson)).toHaveLength(8);
    expect(record.verifiedAt).toBeInstanceOf(Date);
  });

  it("records the re-reconciliation run it used", async () => {
    const { verifications } = await listVerifications(recoverableCaseId);
    const run = await prisma.reconRun.findUnique({
      where: { id: verifications[0].verificationRunId },
    });
    expect(run?.version).toBe(2);
    // The revised statement reconciles more rows than the original did.
    const original = await prisma.reconRun.findUnique({ where: { id: runId } });
    expect(run?.matchedCount).toBeGreaterThan(original?.matchedCount ?? 0);
  });

  it("does not recover a case the revised statement leaves mismatched", async () => {
    const caseId = stuckCaseId;
    expect((await caseRow(caseId))?.status).toBe("CORRECTION_EXPECTED");

    const outcome = await verifyCase({ caseId, statementVersion: 2 });

    expect(outcome.status).not.toBe("VERIFIED_RECOVERED");
    expect(outcome.caseStatus).toBe("VERIFICATION_PENDING");
    expect(outcome.amounts.verifiedRecoveredPaise).toBe(0n);
    expect(outcome.amounts.remainingPaise).toBe(outcome.previous.recoverablePaise);

    const after = await caseRow(caseId);
    expect(after?.status).toBe("VERIFICATION_PENDING");
    expect(after?.recoveredPaise).toBe(0n);

    const log = await events(caseId);
    expect(log.some((e) => e.type === "VERIFICATION_FAILED")).toBe(true);
    expect(log.some((e) => e.type === "RECOVERED")).toBe(false);
  });

  it("needs no AI call to decide anything", async () => {
    const calls = await prisma.aiCall.count({
      where: { caseId: { in: [recoverableCaseId, stuckCaseId] } },
    });
    expect(calls).toBe(0);
  });
});

describe("recovery cannot be asserted", () => {
  it("a statement version alone recovers nothing", async () => {
    // The same eligible case, verified against the *original* statement. The
    // version number is an input to reconciliation, never a verdict.
    const caseId = caseOf("H1");
    await stage(caseId, "CORRECTION_EXPECTED");

    const outcome = await verifyCase({ caseId, statementVersion: 1 });
    expect(outcome.status).toBe("NOT_RESOLVED");
    expect(outcome.code).toBe("NO_REVISED_DATA");
    expect(outcome.caseStatus).toBe("VERIFICATION_PENDING");
    expect((await caseRow(caseId))?.recoveredPaise).toBe(0n);
  });

  it("a simulated reply alone recovers nothing", async () => {
    // H3 was told "no response"; H2 disputed. Neither moved a paisa.
    for (const key of ["H2", "H3"]) {
      const row = await caseRow(caseOf(key));
      expect(row?.recoveredPaise, key).toBe(0n);
      expect(row?.status, key).not.toBe("RECOVERED");
    }
    const recoveredEvents = await prisma.caseEvent.count({
      where: { caseId: { in: [caseOf("H2"), caseOf("H3")] }, type: "RECOVERED" },
    });
    expect(recoveredEvents).toBe(0);
  });

  it("wrong revised data does not recover the case", async () => {
    const caseId = caseOf("H1");
    const ledger = await prisma.mismatchCase.findUnique({
      where: { id: caseId },
      select: { ledgerId: true, expectedPaise: true },
    });
    const revisedRow = await prisma.taxCreditEntry.findFirst({
      where: { version: 2, gtLedgerId: ledger?.ledgerId ?? "" },
    });
    expect(revisedRow, "expected a revised row for H1").not.toBeNull();
    const originalPan = revisedRow?.deducteePan as string;

    // Break the correction: the deductor "fixes" it to the wrong PAN again.
    await prisma.taxCreditEntry.update({
      where: { id: revisedRow?.id as string },
      data: { deducteePan: "AAACZ9999Z" },
    });
    clearVerificationCache();

    const outcome = await verifyCase({ caseId, statementVersion: 2 });
    expect(outcome.status).not.toBe("VERIFIED_RECOVERED");
    expect(outcome.revised?.outcome).not.toBe("MATCHED");
    expect((await caseRow(caseId))?.status).not.toBe("RECOVERED");
    expect((await caseRow(caseId))?.recoveredPaise).toBe(0n);

    await prisma.taxCreditEntry.update({
      where: { id: revisedRow?.id as string },
      data: { deducteePan: originalPan },
    });
    clearVerificationCache();
  });

  it("a partial correction does not recover the full case", async () => {
    const caseId = caseOf("H3");
    await stage(caseId, "CORRECTION_EXPECTED");
    const subject = await caseRow(caseId);

    const revisedRow = await prisma.taxCreditEntry.findFirst({
      where: { version: 2, gtLedgerId: subject?.ledgerId ?? "" },
    });
    const fullAmount = revisedRow?.tdsCreditedPaise as bigint;
    // Half the correction filed: better than before, still short.
    const halfway = (subject?.creditedPaise ?? 0n) + (subject?.recoverablePaise ?? 0n) / 2n;
    await prisma.taxCreditEntry.update({
      where: { id: revisedRow?.id as string },
      data: { tdsCreditedPaise: halfway },
    });
    clearVerificationCache();

    const outcome = await verifyCase({ caseId, statementVersion: 2 });
    expect(outcome.status).not.toBe("VERIFIED_RECOVERED");
    expect(outcome.amounts.verifiedRecoveredPaise).toBe(0n);
    // The remaining exposure is still the whole identified amount.
    expect(outcome.amounts.remainingPaise).toBe(subject?.recoverablePaise);
    expect((await caseRow(caseId))?.recoveredPaise).toBe(0n);

    await prisma.taxCreditEntry.update({
      where: { id: revisedRow?.id as string },
      data: { tdsCreditedPaise: fullAmount },
    });
    clearVerificationCache();
  });

  it("RECOVERED is never reachable without a verification record", async () => {
    const recovered = await prisma.mismatchCase.findMany({
      where: { runId, status: "RECOVERED" },
      select: { id: true, recoveredPaise: true },
    });
    for (const row of recovered) {
      const proof = await prisma.verification.findFirst({
        where: { caseId: row.id, status: "VERIFIED_RECOVERED" },
      });
      expect(proof, `${row.id} is RECOVERED with no verification`).not.toBeNull();
      expect(proof?.verifiedRecoveredPaise).toBe(row.recoveredPaise);
      expect(proof?.actor).toBe("SYSTEM");
    }
  });

  it("every RECOVERED event was written by SYSTEM", async () => {
    const recoveredEvents = await prisma.caseEvent.findMany({
      where: { case: { runId }, type: "RECOVERED" },
    });
    expect(recoveredEvents.length).toBeGreaterThan(0);
    for (const event of recoveredEvents) expect(event.actor).toBe("SYSTEM");
  });
});

describe("idempotency", () => {
  it("verifying twice returns the same record and changes nothing", async () => {
    const caseId = recoverableCaseId;
    const first = await listVerifications(caseId);
    const rowBefore = await caseRow(caseId);
    const eventsBefore = (await events(caseId)).length;

    const repeat = await verifyCase({ caseId, statementVersion: 2 });
    expect(repeat.idempotent).toBe(true);
    expect(repeat.verificationId).toBe(first.verifications[0].id);
    expect(repeat.status).toBe("VERIFIED_RECOVERED");
    expect(repeat.amounts.verifiedRecoveredPaise).toBe(
      first.verifications[0].verifiedRecoveredPaise,
    );

    const after = await listVerifications(caseId);
    expect(after.verifications).toHaveLength(1);

    const rowAfter = await caseRow(caseId);
    expect(rowAfter?.recoveredPaise).toBe(rowBefore?.recoveredPaise);
    expect(rowAfter?.status).toBe("RECOVERED");
    // No duplicate events, no second recovery.
    expect((await events(caseId)).length).toBe(eventsBefore);
  });

  it("is idempotent for a case that did not recover either", async () => {
    // Exercises the unique-constraint path rather than the terminal-case
    // shortcut: the case is still VERIFICATION_PENDING, so it is re-checked and
    // finds its own earlier verdict for the same re-reconciliation.
    const caseId = stuckCaseId;
    expect((await caseRow(caseId))?.status).toBe("VERIFICATION_PENDING");
    const before = (await events(caseId)).length;

    const repeat = await verifyCase({ caseId, statementVersion: 2 });
    expect(repeat.idempotent).toBe(true);
    expect(repeat.status).not.toBe("VERIFIED_RECOVERED");
    expect(await prisma.verification.count({ where: { caseId } })).toBe(1);
    expect((await events(caseId)).length).toBe(before);
    expect((await caseRow(caseId))?.recoveredPaise).toBe(0n);
  });

  it("stays idempotent across many attempts", async () => {
    for (let i = 0; i < 3; i += 1) {
      const outcome = await verifyCase({ caseId: recoverableCaseId, statementVersion: 2 });
      expect(outcome.idempotent).toBe(true);
    }
    const recoveredEvents = await prisma.caseEvent.count({
      where: { caseId: recoverableCaseId, type: "RECOVERED" },
    });
    expect(recoveredEvents).toBe(1);
    expect(
      (await prisma.verification.count({ where: { caseId: recoverableCaseId } })),
    ).toBe(1);
  });
});

describe("the hero cases", () => {
  it("H2 — a never-filed credit is recovered once the return is filed", async () => {
    const caseId = caseOf("H2");
    // H2 was routed to DISPUTED earlier; a human moves it on, then it verifies.
    await stage(caseId, "CORRECTION_EXPECTED");

    const outcome = await verifyCase({ caseId, statementVersion: 2 });
    expect(outcome.previous.mismatchType).toBe("MISSING_CREDIT");
    expect(outcome.previous.creditedPaise).toBe(0n);
    expect(outcome.revised?.outcome).toBe("MATCHED");
    expect(outcome.status).toBe("VERIFIED_RECOVERED");
    // Rs 2,90,000, derived: nothing was claimable, now all of it is.
    expect(outcome.amounts.verifiedRecoveredPaise).toBe(29_000_000n);
    expect((await caseRow(caseId))?.status).toBe("RECOVERED");
  });

  it("H3 — a short amount recovers only the shortfall", async () => {
    const caseId = caseOf("H3");
    await stage(caseId, "CORRECTION_EXPECTED");

    const outcome = await verifyCase({ caseId, statementVersion: 2 });
    expect(outcome.previous.expectedPaise).toBe(38_000_000n);
    expect(outcome.previous.creditedPaise).toBe(7_600_000n);
    expect(outcome.revised?.creditedPaise).toBe(38_000_000n);
    expect(outcome.status).toBe("VERIFIED_RECOVERED");
    // Rs 3,04,000 — the previously unclaimable part, not the whole Rs 3,80,000.
    expect(outcome.amounts.verifiedRecoveredPaise).toBe(30_400_000n);
    expect(outcome.amounts.verifiedRecoveredPaise).toBeLessThan(
      outcome.previous.expectedPaise,
    );
  });

  it("H4 — a same-year timing difference has nothing to recover", async () => {
    const caseId = caseOf("H4");
    await stage(caseId, "CORRECTION_EXPECTED");
    const before = await caseRow(caseId);
    // Phase 3 already found this loses nothing: the credit is in the same AY.
    expect(before?.recoverablePaise).toBe(0n);

    const outcome = await verifyCase({ caseId, statementVersion: 2 });
    expect(outcome.status).toBe("NOT_APPLICABLE");
    expect(outcome.code).toBe("NOTHING_WAS_RECOVERABLE");
    // Refused before the engine ran, so the case is untouched.
    expect(outcome.verificationId).toBeNull();
    expect(outcome.caseStatus).toBe("CORRECTION_EXPECTED");
    expect((await caseRow(caseId))?.recoveredPaise).toBe(0n);
  });

  it("H4 — and the revised Q3 statement does not resolve the period either", async () => {
    // Independent of eligibility: the deductor did not correct this one, and the
    // credit sits in Q4, which a revised Q3 statement does not restate.
    const caseId = caseOf("H4");
    const row = await caseRow(caseId);
    const v2 = await loadEngineDataset(2);
    const result = reconcile(v2.ledger, v2.credits, {
      runId: runFingerprint({
        ledger: v2.ledger,
        credits: v2.credits,
        asOf: AS_OF,
        statementVersion: 2,
      }),
    });
    const outcome = result.ledgerOutcomes.find((o) => o.ledgerId === row?.ledgerId);
    expect(outcome?.outcome).toBe("PERIOD_MISMATCH");
  });

  it("H5 — an internal duplicate is never dragged into deductor recovery", async () => {
    const caseId = caseOf("H5");
    const before = await caseRow(caseId);
    expect(before?.recoveryTrack).toBe("INTERNAL_CORRECTION");

    const outcome = await verifyCase({ caseId, statementVersion: 2 });
    expect(outcome.status).toBe("NOT_APPLICABLE");
    expect(outcome.code).toBe("NOT_ON_RECOVERY_TRACK");
    expect(outcome.verificationId).toBeNull();

    // Untouched: same status, no events, no verification record, no recovery.
    const after = await caseRow(caseId);
    expect(after?.status).toBe(before?.status);
    expect(after?.recoveredPaise).toBe(0n);
    expect(await prisma.verification.count({ where: { caseId } })).toBe(0);
    expect(await prisma.caseEvent.count({ where: { caseId, type: "VERIFICATION_STARTED" } })).toBe(0);
  });

  it("H5 — even though the revised statement withdrew the duplicate", async () => {
    // The revised data would look clean, which is exactly why the refusal has to
    // happen on the track, before the engine is consulted.
    const row = await caseRow(caseOf("H5"));
    const v2 = await loadEngineDataset(2);
    const result = reconcile(v2.ledger, v2.credits, {
      runId: runFingerprint({
        ledger: v2.ledger,
        credits: v2.credits,
        asOf: AS_OF,
        statementVersion: 2,
      }),
    });
    const outcome = result.ledgerOutcomes.find((o) => o.ledgerId === row?.ledgerId);
    expect(outcome?.outcome).toBe("MATCHED");
    // And still not recovered.
    expect((await caseRow(caseOf("H5")))?.status).not.toBe("RECOVERED");
  });
});

describe("H1 end to end", () => {
  it("walks the full loop from DETECTED to RECOVERED", async () => {
    const caseId = caseOf("H1");
    // Reset H1 to the state the engine left it in. The earlier statement-version
    // test moved it to VERIFICATION_PENDING.
    await prisma.verification.deleteMany({ where: { caseId } });
    await prisma.caseEvent.deleteMany({ where: { caseId } });
    await stage(caseId, "DETECTED");

    const row = await prisma.mismatchCase.findUnique({
      where: { id: caseId },
      include: CASE_INCLUDE,
    });
    const bundle = buildEvidenceBundle(row as NonNullable<typeof row>);

    // ── Before: the mismatch is real and nothing is recovered.
    expect(row?.mismatchType).toBe("PAN_MISMATCH");
    expect(row?.recoverablePaise).toBe(42_600_000n);
    expect(row?.recoveredPaise).toBe(0n);
    expect(bundle.ledger?.deducteePan).not.toBe(bundle.taxCredit?.deducteePan);

    // ── Investigate (fake gateway; no network).
    const investigated = await investigateCase(caseId, {
      gateway: new FakeGateway(() => investigationFor(bundle)),
    });
    expect(investigated.status).toBe("COMPLETED");
    expect(investigated.caseStatus).toBe("ACTION_REQUIRED");

    // ── Draft, then human approval — the only path to CONTACTED.
    const brief = buildCommunicationBrief({
      row: row as NonNullable<typeof row>,
      investigation: null,
      kind: "INITIAL_REQUEST",
      sender: SENDER,
    });
    const drafted = await draftCommunication(caseId, {
      gateway: new FakeGateway(() => deterministicDraft(brief)),
    });
    expect(drafted.kind).toBe("DRAFTED");
    expect(drafted.caseStatus).toBe("APPROVAL_PENDING");

    const approved = await approveCommunication({
      caseId,
      communicationId: drafted.communicationId as string,
      approvedBy: "controller@nexora.example",
    });
    expect(approved.caseStatus).toBe("AWAITING_RESPONSE");
    expect((await caseRow(caseId))?.recoveredPaise).toBe(0n);

    // ── The deductor says they filed. Still nothing recovered.
    const replied = await simulateDeductorResponse({ caseId, responseType: "CORRECTION_FILED" });
    expect(replied.caseStatus).toBe("CORRECTION_EXPECTED");
    expect((await caseRow(caseId))?.recoveredPaise).toBe(0n);

    // ── Verify against the revised statement. This is where recovery is proven.
    const aiCallsBeforeVerification = await prisma.aiCall.count({ where: { caseId } });
    const verified = await verifyCase({ caseId, statementVersion: 2 });

    expect(verified.previous.mismatchType).toBe("PAN_MISMATCH");
    expect(verified.revised?.outcome).toBe("MATCHED");
    expect(verified.revised?.matchLevel).toBe("L1_EXACT");
    expect(verified.revised?.matchedCreditVersion).toBe(2);
    expect(verified.status).toBe("VERIFIED_RECOVERED");
    expect(verified.caseStatus).toBe("RECOVERED");
    expect(verified.criteria.every((c) => c.met)).toBe(true);

    // ── The amount is derived: nothing was claimable, all Rs 4,26,000 now is.
    expect(verified.amounts.identifiedGapPaise).toBe(42_600_000n);
    expect(verified.amounts.verifiedRecoveredPaise).toBe(42_600_000n);
    expect(verified.amounts.remainingPaise).toBe(0n);

    const final = await caseRow(caseId);
    expect(final?.status).toBe("RECOVERED");
    expect(final?.recoveredPaise).toBe(42_600_000n);

    // ── The trail.
    const log = await events(caseId);
    const types = log.map((e) => e.type);
    for (const expected of [
      "INVESTIGATED",
      "DRAFTED",
      "APPROVED",
      "SENT",
      "REPLY_RECEIVED",
      "CORRECTION_EXPECTED",
      "VERIFICATION_STARTED",
      "VERIFICATION_COMPLETED",
      "RECOVERED",
    ]) {
      expect(types, expected).toContain(expected);
    }
    expect(log.find((e) => e.type === "RECOVERED")?.actor).toBe("SYSTEM");

    // ── And no AI was consulted about the recovery itself. The earlier steps
    //    used a model; verification added not one call.
    expect(aiCallsBeforeVerification).toBeGreaterThan(0);
    expect(await prisma.aiCall.count({ where: { caseId } })).toBe(aiCallsBeforeVerification);
  });

  it("leaves H1 terminal — recovery cannot be repeated", async () => {
    const caseId = caseOf("H1");
    const outcome = await verifyCase({ caseId, statementVersion: 2 });
    expect(outcome.idempotent).toBe(true);
    expect((await caseRow(caseId))?.recoveredPaise).toBe(42_600_000n);
    expect(await prisma.verification.count({ where: { caseId } })).toBe(1);
    expect(
      await prisma.caseEvent.count({ where: { caseId, type: "RECOVERED" } }),
    ).toBe(1);
  });
});
