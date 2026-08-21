import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/cases/[caseId]/investigate/route";
import { utcDate } from "@/core/calendar";
import type { FilingStatus, LedgerEntry, Section, TaxCreditEntry } from "@/core/domain";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type ScoringDeductor } from "@/core/score";
import { prisma } from "@/db/client";
import { persistReconciliation, runFingerprint } from "@/db/persist";

/**
 * Exercises the route handler directly with a Request, which is all a Next route
 * handler needs. AI_MODE is `cached` in .env and the cache is empty, so the
 * gateway refuses — which is exactly the path this suite wants to assert: the
 * endpoint must report REVIEW_REQUIRED honestly rather than fake a success.
 */
const AS_OF = utcDate(2025, 2, 15);
/** A slice is enough: this suite tests the endpoint, not the engine. */
const SLICE = 400;

let caseId = "";
let runId = "";

function post(id: string): Promise<Response> {
  return POST(new Request(`http://localhost/api/cases/${id}/investigate`, { method: "POST" }), {
    params: Promise.resolve({ caseId: id }),
  });
}

beforeAll(async () => {
  const ledgerRows = await prisma.ledgerEntry.findMany({
    orderBy: { id: "asc" },
    take: SLICE,
  });
  if (ledgerRows.length === 0) return;

  const tans = [...new Set(ledgerRows.map((r) => r.deductorTanRaw))];
  const creditRows = await prisma.taxCreditEntry.findMany({
    where: { version: 1, deductorTan: { in: tans } },
    orderBy: { id: "asc" },
  });
  const deductorRows = await prisma.deductor.findMany({
    where: { id: { in: [...new Set(ledgerRows.map((r) => r.deductorId))] } },
  });

  const ledger: LedgerEntry[] = ledgerRows.map((r) => ({
    ...r,
    section: r.section as Section,
    quarter: r.quarter as LedgerEntry["quarter"],
    bookStatus: r.bookStatus as LedgerEntry["bookStatus"],
    gtDefect: "CLEAN",
  }));
  const credits: TaxCreditEntry[] = creditRows.map((r) => ({
    ...r,
    section: r.section as Section,
    quarter: r.quarter as TaxCreditEntry["quarter"],
    filingStatus: r.filingStatus as FilingStatus,
    gtDefect: "CLEAN",
    gtLedgerId: null,
  }));

  const engine = toEngineRows({ ledger, credits });
  runId = runFingerprint({
    ledger: engine.ledger,
    credits: engine.credits,
    asOf: AS_OF,
    statementVersion: 1,
  });
  const result = reconcile(engine.ledger, engine.credits, { runId });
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
    scores: scoreCases(result, { asOf: AS_OF, deductors, ledger: engine.ledger }),
    source: "SYNTHETIC_SEED",
    seed: 20240425,
    asOf: AS_OF,
    statementVersion: 1,
    durationMs: 0,
  });

  const row = await prisma.mismatchCase.findFirst({
    where: { runId, recoveryTrack: "DEDUCTOR_RECOVERY" },
    orderBy: { priorityScore: "desc" },
  });
  caseId = row?.id ?? "";
});

afterAll(async () => {
  if (runId) {
    await prisma.investigation.deleteMany({ where: { case: { runId } } });
    await prisma.aiCall.deleteMany({ where: { case: { runId } } });
    await prisma.caseEvent.deleteMany({ where: { case: { runId } } });
    await prisma.mismatchCase.deleteMany({ where: { runId } });
    await prisma.matchLink.deleteMany({ where: { runId } });
    await prisma.reconRun.deleteMany({ where: { id: runId } });
  }
  await prisma.$disconnect();
});

describe("POST /api/cases/:caseId/investigate", () => {
  it("rejects a caseId that is not a case identifier", async () => {
    const response = await post("not-a-case");
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBe("validation_failed");
    expect(body.issues[0].path).toBe("caseId");
  });

  it("returns 404 for a well-formed but unknown case", async () => {
    const response = await post("case_missing_000001");
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("case_not_found");
  });

  it("reports REVIEW_REQUIRED honestly when no model output is available", async () => {
    expect(caseId, "database must be seeded and reconciled").not.toBe("");

    const response = await post(caseId);
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.caseId).toBe(caseId);
    expect(body.status).toBe("REVIEW_REQUIRED");
    expect(body.finding).toBeNull();
    // The failure is named, not swallowed.
    expect(body.validation.reason.length).toBeGreaterThan(5);
    expect(body.meta.source).toBe("CACHE");

    // Persisted as a review, and the case is parked for a human.
    const investigation = await prisma.investigation.findUnique({
      where: { id: body.investigationId },
    });
    expect(investigation?.status).toBe("REVIEW_REQUIRED");
    expect(investigation?.resultJson).toBeNull();

    const row = await prisma.mismatchCase.findUnique({ where: { id: caseId } });
    expect(row?.status).toBe("MANUAL_REVIEW");
    // Financial facts are untouched by a failed investigation.
    expect(row?.recoverablePaise).toBeGreaterThan(0n);
  });

  it("returns a payload small enough for a dashboard", async () => {
    const text = await (await post(caseId)).text();
    expect(text.length).toBeLessThan(2_000);
  });
});
