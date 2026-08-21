import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { utcDate } from "@/core/calendar";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type ScoringDeductor } from "@/core/score";
import { DEFAULT_SEED } from "@/data/generator";
import { prisma } from "@/db/client";
import { loadEngineDataset } from "@/db/dataset";
import { persistReconciliation, runFingerprint } from "@/db/persist";
import { clearVerificationCache, simulateDeductorResponse, verifyCase } from "@/db/recovery";
import { caseDetail, caseQueue, dashboardData, heroCaseIds, money } from "@/db/views";

/**
 * The UI's read layer.
 *
 * What matters here is not layout — it is that the numbers the screens render
 * are the stored ones, and that "potential recovery" and "verified recovered"
 * never become the same field by accident.
 */
const AS_OF = utcDate(2025, 2, 15);

let runId = "";
let heroCaseId = "";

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

  const heroes = await heroCaseIds();
  heroCaseId = heroes["led_hero_01"] ?? "";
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

describe("money crosses the boundary safely", () => {
  it("carries the exact integer alongside the display string", () => {
    const value = money(42_600_000n);
    expect(value.display).toBe("₹4,26,000");
    expect(value.compact).toBe("₹4.26 L");
    expect(value.paise).toBe("42600000");
    expect(value.isZero).toBe(false);
    // A string, so BigInt precision survives serialisation to the client.
    expect(typeof value.paise).toBe("string");
  });

  it("reports zero as zero, not as a rounding artefact", () => {
    const zero = money(0n);
    expect(zero.isZero).toBe(true);
    expect(zero.paise).toBe("0");
  });

  it("never loses a paisa on a large amount", () => {
    expect(money(999_999_999_99n).paise).toBe("99999999999");
  });
});

describe("the dashboard", () => {
  it("reports on the latest original-statement run", async () => {
    const data = await dashboardData();
    expect(data, "database must be seeded and reconciled").not.toBeNull();
    expect(data?.run.id).toBe(runId);
    expect(data?.run.statementVersion).toBe(1);
    expect(data?.run.ledgerCount).toBeGreaterThan(0);
  });

  it("keeps potential recovery and verified recovered as separate figures", async () => {
    const data = await dashboardData();
    expect(data?.kpi.potentialRecovery.isZero).toBe(false);
    // Nothing has been verified yet, so recovered must be exactly zero.
    expect(data?.kpi.recoveredAmount.paise).toBe("0");
    expect(data?.kpi.recoveryRate.percent).toBe(0);
    expect(data?.kpi.recoveryRate.recoveredCases).toBe(0);
    expect(data?.kpi.recoveryRate.eligibleCases).toBeGreaterThan(0);
  });

  it("sums the potential recovery from the stored integers", async () => {
    const data = await dashboardData();
    const rows = await prisma.mismatchCase.findMany({
      where: { runId, recoveryTrack: "DEDUCTOR_RECOVERY" },
      select: { recoverablePaise: true },
    });
    const expected = rows.reduce((total, row) => total + row.recoverablePaise, 0n);
    expect(data?.kpi.potentialRecovery.paise).toBe(expected.toString());
  });

  it("covers the whole pipeline, including empty stages", async () => {
    const data = await dashboardData();
    expect(data?.pipeline).toHaveLength(9);
    expect(data?.pipeline[0].status).toBe("DETECTED");
    expect(data?.pipeline.at(-1)?.status).toBe("RECOVERED");
    // A fresh run has every case at DETECTED and nothing recovered.
    expect(data?.pipeline[0].count).toBeGreaterThan(0);
    expect(data?.pipeline.at(-1)?.count).toBe(0);
  });

  it("breaks the gap down by root cause, largest first", async () => {
    const data = await dashboardData();
    const causes = data?.rootCauses ?? [];
    expect(causes.length).toBeGreaterThan(3);
    for (let i = 1; i < causes.length; i += 1) {
      expect(BigInt(causes[i - 1].amount.paise)).toBeGreaterThanOrEqual(
        BigInt(causes[i].amount.paise),
      );
    }
  });

  it("shows no activity until something actually happens", async () => {
    const data = await dashboardData();
    expect(data?.activity).toHaveLength(0);
  });
});

describe("the recovery queue", () => {
  it("defaults to highest priority first", async () => {
    const queue = await caseQueue();
    expect(queue.rows.length).toBeGreaterThan(1);
    for (let i = 1; i < queue.rows.length; i += 1) {
      expect(queue.rows[i - 1].priorityScore ?? 0).toBeGreaterThanOrEqual(
        queue.rows[i].priorityScore ?? 0,
      );
    }
    // H1 is the highest-priority case in this dataset.
    expect(queue.rows[0].id).toBe(heroCaseId);
    expect(queue.rows[0].potentialRecovery.paise).toBe("42600000");
  });

  it("sorts by amount when asked", async () => {
    const queue = await caseQueue({ sort: "amount", limit: 10 });
    for (let i = 1; i < queue.rows.length; i += 1) {
      expect(BigInt(queue.rows[i - 1].potentialRecovery.paise)).toBeGreaterThanOrEqual(
        BigInt(queue.rows[i].potentialRecovery.paise),
      );
    }
  });

  it("filters by status and by root cause", async () => {
    const byStatus = await caseQueue({ status: "DETECTED", limit: 5 });
    expect(byStatus.rows.every((r) => r.status === "DETECTED")).toBe(true);

    const byCause = await caseQueue({ rootCause: "DEDUCTOR_WRONG_PAN", limit: 5 });
    expect(byCause.rows.every((r) => r.rootCause === "DEDUCTOR_WRONG_PAN")).toBe(true);
    expect(byCause.total).toBeGreaterThan(0);
  });

  it("searches by deductor name and by case id", async () => {
    const byName = await caseQueue({ search: "Meridian", limit: 5 });
    expect(byName.rows.length).toBeGreaterThan(0);
    expect(byName.rows.every((r) => r.deductorName.includes("Meridian"))).toBe(true);

    const byId = await caseQueue({ search: heroCaseId });
    expect(byId.rows).toHaveLength(1);
    expect(byId.rows[0].id).toBe(heroCaseId);
  });

  it("returns an honest empty result rather than nothing", async () => {
    const queue = await caseQueue({ search: "no-such-deductor-anywhere" });
    expect(queue.rows).toHaveLength(0);
    expect(queue.total).toBe(0);
    expect(queue.pageCount).toBe(0);
    // The facets still describe the run, so the filters stay usable.
    expect(queue.facets.statuses.length).toBeGreaterThan(0);
  });

  it("paginates without dropping or repeating a case", async () => {
    const first = await caseQueue({ limit: 10, page: 1 });
    const second = await caseQueue({ limit: 10, page: 2 });
    expect(first.rows).toHaveLength(10);
    expect(second.rows).toHaveLength(10);
    const ids = new Set([...first.rows, ...second.rows].map((r) => r.id));
    expect(ids.size).toBe(20);
    expect(first.pageCount).toBeGreaterThan(1);
  });
});

describe("case detail", () => {
  it("returns null for an unknown case rather than throwing", async () => {
    expect(await caseDetail("case_nope_000001")).toBeNull();
  });

  it("carries the deterministic facts for H1", async () => {
    const detail = await caseDetail(heroCaseId);
    expect(detail?.mismatchType).toBe("PAN_MISMATCH");
    expect(detail?.rootCause).toBe("DEDUCTOR_WRONG_PAN");
    expect(detail?.rootCauseSource).toBe("RULE");
    expect(detail?.amounts.expected.paise).toBe("42600000");
    expect(detail?.amounts.potentialRecovery.paise).toBe("42600000");
    // Nothing is recovered before verification.
    expect(detail?.amounts.recovered.paise).toBe("0");

    // The two PANs the case exists because of.
    expect(detail?.ledger?.deducteePan).toBe("AABCN1234K");
    expect(detail?.taxCredit?.deducteePan).toBe("AABCN1234R");
  });

  it("carries the engine's own field verdicts, not a string diff", async () => {
    const detail = await caseDetail(heroCaseId);
    const byField = new Map(detail?.evidence.map((s) => [s.field, s.result]) ?? []);
    expect(byField.get("pan")).toBe("near_miss");
    expect(byField.get("tan")).toBe("exact");
    // The period agrees, even though FY and AY are written differently.
    expect(byField.get("period")).toBe("exact");
  });

  it("carries the Phase 3 scoring without recomputing it", async () => {
    const detail = await caseDetail(heroCaseId);
    const stored = await prisma.mismatchCase.findUnique({ where: { id: heroCaseId } });
    expect(detail?.scoring.priorityScore).toBe(stored?.priorityScore);
    expect(detail?.scoring.recoveryProbability).toBe(stored?.recoveryProbability);
    // The five factors sum to exactly the total.
    const sum = detail?.scoring.priorityFactors.reduce((t, f) => t + f.value, 0);
    expect(sum).toBe(detail?.scoring.priorityScore);
    expect(detail?.scoring.priorityExplanation.length).toBe(5);
  });

  it("has no communication, investigation or verification to show yet", async () => {
    const detail = await caseDetail(heroCaseId);
    expect(detail?.communications).toHaveLength(0);
    expect(detail?.investigation).toBeNull();
    expect(detail?.verification).toBeNull();
    expect(detail?.events.length).toBeGreaterThan(0);
  });
});

describe("recovered vs potential, through the whole loop", () => {
  it("only reports a recovered amount once verification proves it", async () => {
    // Stage H1 at the point a deductor has replied.
    await prisma.mismatchCase.update({
      where: { id: heroCaseId },
      data: { status: "AWAITING_RESPONSE" },
    });

    await simulateDeductorResponse({
      caseId: heroCaseId,
      responseType: "CORRECTION_FILED",
    });

    // A reply changes nothing financial, and the UI must not imply it did.
    let detail = await caseDetail(heroCaseId);
    expect(detail?.status).toBe("CORRECTION_EXPECTED");
    expect(detail?.amounts.recovered.paise).toBe("0");
    expect(detail?.verification).toBeNull();

    const outcome = await verifyCase({ caseId: heroCaseId, statementVersion: 2 });
    expect(outcome.status).toBe("VERIFIED_RECOVERED");

    detail = await caseDetail(heroCaseId);
    expect(detail?.status).toBe("RECOVERED");
    expect(detail?.amounts.recovered.paise).toBe("42600000");
    // The identified gap is unchanged — recovery is recorded beside it, not over it.
    expect(detail?.amounts.potentialRecovery.paise).toBe("42600000");

    const view = detail?.verification;
    expect(view?.status).toBe("VERIFIED_RECOVERED");
    expect(view?.actor).toBe("SYSTEM");
    expect(view?.revised.outcome).toBe("MATCHED");
    expect(view?.revised.matchLevel).toBe("L1_EXACT");
    // Before and after, both read from the record.
    expect(view?.previous.pan).toBe("AABCN1234R");
    expect(view?.revised.pan).toBe("AABCN1234K");
    expect(view?.amounts.verifiedRecovered.paise).toBe("42600000");
    expect(view?.amounts.remaining.paise).toBe("0");
    expect(view?.criteria.every((c) => c.met)).toBe(true);
  });

  it("shows the recovery on the dashboard, labelled as verified", async () => {
    const data = await dashboardData();
    expect(data?.kpi.recoveredAmount.paise).toBe("42600000");
    expect(data?.kpi.recoveryRate.recoveredCases).toBe(1);
    expect(data?.kpi.recoveryRate.percent).toBeGreaterThan(0);
    // And the activity feed now has real events.
    expect(data?.activity.some((e) => e.type === "RECOVERED")).toBe(true);
  });

  it("marks the case recovered in the queue without inflating the gap", async () => {
    const queue = await caseQueue({ status: "RECOVERED" });
    expect(queue.rows).toHaveLength(1);
    const row = queue.rows[0];
    expect(row.id).toBe(heroCaseId);
    expect(row.recoveredAmount.paise).toBe("42600000");
    expect(row.potentialRecovery.paise).toBe("42600000");
  });
});

describe("approval affordances come from the backend", () => {
  it("mirrors the communications endpoint's own canApprove rule", async () => {
    // A recovered case has a sent communication; nothing may be approved again.
    const detail = await caseDetail(heroCaseId);
    for (const comm of detail?.communications ?? []) {
      if (comm.status !== "DRAFT") {
        expect(comm.canApprove, comm.status).toBe(false);
      }
      // Approval additionally requires the case to be awaiting it.
      if (comm.canApprove) {
        expect(detail?.status).toBe("APPROVAL_PENDING");
        expect(comm.guardrailsPassed).toBe(true);
      }
    }
  });

  it("never marks a guardrail-failed draft approvable", async () => {
    const rows = await prisma.communication.findMany({
      where: { case: { runId }, factFencePassed: false },
      select: { caseId: true, id: true },
    });
    for (const row of rows) {
      const detail = await caseDetail(row.caseId);
      const comm = detail?.communications.find((c) => c.id === row.id);
      expect(comm?.canApprove, row.id).toBe(false);
    }
  });
});
