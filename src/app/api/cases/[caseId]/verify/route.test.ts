import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as SIMULATE } from "@/app/api/cases/[caseId]/simulate-response/route";
import { GET as VERIFICATION } from "@/app/api/cases/[caseId]/verification/route";
import { POST as VERIFY } from "@/app/api/cases/[caseId]/verify/route";
import { utcDate } from "@/core/calendar";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type ScoringDeductor } from "@/core/score";
import { DEFAULT_SEED } from "@/data/generator";
import { HERO_CASES } from "@/data/hero-cases";
import { prisma } from "@/db/client";
import { ingestRevisedStatement, loadEngineDataset } from "@/db/dataset";
import { persistReconciliation, runFingerprint } from "@/db/persist";
import { clearVerificationCache } from "@/db/recovery";

/**
 * The Phase 6 endpoints, driven directly with Requests.
 *
 * These reconcile the whole dataset, so the suite deliberately keeps to a small
 * number of calls: the workflow logic is covered in `src/db/recovery.test.ts`,
 * and what is tested here is the HTTP contract.
 */
const AS_OF = utcDate(2025, 2, 15);

let runId = "";
let recoverableCaseId = "";
let internalCaseId = "";

function post(
  handler: (r: Request, c: { params: Promise<{ caseId: string }> }) => Promise<Response>,
  path: string,
  id: string,
  body?: unknown,
): Promise<Response> {
  return handler(
    new Request(`http://localhost/api/cases/${id}/${path}`, {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve({ caseId: id }) },
  );
}

const verify = (id: string, body?: unknown) => post(VERIFY, "verify", id, body);
const simulate = (id: string, body?: unknown) =>
  post(SIMULATE, "simulate-response", id, body);
const verification = (id: string) =>
  VERIFICATION(new Request(`http://localhost/api/cases/${id}/verification`), {
    params: Promise.resolve({ caseId: id }),
  });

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
    if (
      outcome?.outcome === "MATCHED" &&
      outcome.creditedPaise >= row.expectedPaise &&
      outcome.duplicateCreditIds.length === 0
    ) {
      recoverableCaseId = row.id;
      break;
    }
  }
  if (recoverableCaseId) {
    await prisma.mismatchCase.update({
      where: { id: recoverableCaseId },
      data: { status: "AWAITING_RESPONSE" },
    });
  }

  const internal = await prisma.mismatchCase.findFirst({
    where: { runId, recoveryTrack: { not: "DEDUCTOR_RECOVERY" } },
    orderBy: { id: "asc" },
  });
  internalCaseId = internal?.id ?? "";
});

afterAll(async () => {
  if (runId) {
    await prisma.verification.deleteMany({ where: { case: { runId } } });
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

describe("input validation", () => {
  it("rejects a caseId that is not a case identifier", async () => {
    for (const response of [
      await verify("not-a-case"),
      await simulate("not-a-case", { responseType: "NO_RESPONSE" }),
      await verification("not-a-case"),
    ]) {
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBe("validation_failed");
      expect(body.issues[0].path).toBe("caseId");
    }
  });

  it("returns 404 for a well-formed but unknown case", async () => {
    expect((await verify("case_missing_000001")).status).toBe(404);
    expect(
      (await simulate("case_missing_000001", { responseType: "NO_RESPONSE" })).status,
    ).toBe(404);
    expect((await verification("case_missing_000001")).status).toBe(404);
  });

  it("rejects an unknown response type and an unknown field", async () => {
    expect(recoverableCaseId, "database must be seeded and reconciled").not.toBe("");
    for (const body of [
      { responseType: "PAID_US_DIRECTLY" },
      { responseType: "CORRECTION_FILED", markRecovered: true },
    ]) {
      const response = await simulate(recoverableCaseId, body);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("validation_failed");
    }
  });

  it("rejects a statement version outside the known range", async () => {
    for (const body of [{ statementVersion: 3 }, { statementVersion: 0 }, { version: 2 }]) {
      const response = await verify(recoverableCaseId, body);
      expect(response.status).toBe(400);
    }
  });
});

describe("POST /api/cases/:caseId/simulate-response", () => {
  it("CORRECTION_FILED advances the workflow and recovers nothing", async () => {
    const response = await simulate(recoverableCaseId, { responseType: "CORRECTION_FILED" });
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.previousStatus).toBe("AWAITING_RESPONSE");
    expect(body.caseStatus).toBe("CORRECTION_EXPECTED");
    expect(body.recovered).toBe(false);
    expect(body.note).toContain("Nothing is recovered");

    const row = await prisma.mismatchCase.findUnique({ where: { id: recoverableCaseId } });
    expect(row?.recoveredPaise).toBe(0n);
  });

  it("refuses a second reply for a case no longer awaiting one", async () => {
    const response = await simulate(recoverableCaseId, { responseType: "CORRECTION_FILED" });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("response_not_permitted");
  });
});

describe("POST /api/cases/:caseId/verify", () => {
  it("recovers only what the re-reconciliation proves", async () => {
    const response = await verify(recoverableCaseId, { statementVersion: 2 });
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.verificationStatus).toBe("VERIFIED_RECOVERED");
    expect(body.code).toBe("RECOVERED_FULL_CREDIT_ATTRIBUTED");
    expect(body.caseStatus).toBe("RECOVERED");
    expect(body.recovered).toBe(true);
    expect(body.revised.outcome).toBe("MATCHED");
    expect(body.revised.statementVersion).toBe(2);
    expect(body.criteria).toHaveLength(8);
    expect(body.criteria.every((c: { met: boolean }) => c.met)).toBe(true);
    expect(body.note).toContain("No AI");

    // Identified and verified are reported as separate figures.
    expect(body.amounts.identifiedGapPaise).toBe(body.amounts.verifiedRecoveredPaise);
    expect(body.amounts.remainingPaise).toBe("0");
    expect(body.amounts.verifiedRecovered).toMatch(/^₹[\d,]+/);
  });

  it("is idempotent over HTTP", async () => {
    const first = await (await verify(recoverableCaseId, { statementVersion: 2 })).json();
    expect(first.idempotent).toBe(true);
    expect(first.verificationStatus).toBe("VERIFIED_RECOVERED");
    expect(
      await prisma.verification.count({ where: { caseId: recoverableCaseId } }),
    ).toBe(1);
  });

  it("returns NOT_APPLICABLE for an internal-track case without touching it", async () => {
    expect(internalCaseId, "expected an internal-track case").not.toBe("");
    const before = await prisma.mismatchCase.findUnique({ where: { id: internalCaseId } });

    const body = await (await verify(internalCaseId, { statementVersion: 2 })).json();
    expect(body.verificationStatus).toBe("NOT_APPLICABLE");
    expect(body.recovered).toBe(false);
    expect(body.verificationId).toBeNull();
    expect(body.revised).toBeNull();

    const after = await prisma.mismatchCase.findUnique({ where: { id: internalCaseId } });
    expect(after?.status).toBe(before?.status);
    expect(after?.recoveredPaise).toBe(0n);
    expect(await prisma.verification.count({ where: { caseId: internalCaseId } })).toBe(0);
  });

  it("defaults to the revised statement", async () => {
    // No body at all: the endpoint verifies against version 2.
    const body = await (await verify(recoverableCaseId)).json();
    expect(body.statementVersion).toBe(2);
  });
});

describe("GET /api/cases/:caseId/verification", () => {
  it("returns the trail with both sides and the criteria", async () => {
    const body = await (await verification(recoverableCaseId)).json();
    expect(body.caseStatus).toBe("RECOVERED");
    expect(body.verifications).toHaveLength(1);

    const record = body.verifications[0];
    expect(record.status).toBe("VERIFIED_RECOVERED");
    expect(record.actor).toBe("SYSTEM");
    expect(record.statementVersion).toBe(2);
    expect(record.previous.mismatchType).not.toBe("MATCHED");
    expect(record.revised.outcome).toBe("MATCHED");
    expect(record.criteria).toHaveLength(8);
    expect(record.evidenceSummary).toContain("statement v2");

    // Identified vs verified, stated separately at the case level too.
    expect(body.amounts.identifiedGap).toBe(body.amounts.verifiedRecovered);
    expect(body.amounts.remaining).toBe("₹0");
  });

  it("returns an empty trail for a case that was never verified", async () => {
    const body = await (await verification(internalCaseId)).json();
    expect(body.verifications).toHaveLength(0);
    expect(body.amounts.verifiedRecovered).toBe("₹0");
  });
});
