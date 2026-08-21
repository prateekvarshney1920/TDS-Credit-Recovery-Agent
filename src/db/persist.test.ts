import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FilingStatus, LedgerEntry, Section, TaxCreditEntry } from "@/core/domain";
import { utcDate } from "@/core/calendar";
import { toEngineRows } from "@/core/match";
import { reconcile, type ReconciliationResult } from "@/core/reconcile";
import { scoreCases, type CaseScore, type ScoringDeductor } from "@/core/score";
import { prisma } from "@/db/client";
import { persistReconciliation, runFingerprint } from "@/db/persist";

/**
 * Persistence runs against the real SQLite file, over a slice of the seeded data.
 *
 * It only ever writes ReconRun / MatchLink / MismatchCase / CaseEvent — never the
 * seeded ledger, credits or deductors — and it removes its own run afterwards, so
 * running the suite does not disturb `npm run seed` output.
 */
const AS_OF = utcDate(2025, 2, 15);
const SLICE = 300;

let result: ReconciliationResult;
let scores: Map<string, CaseScore>;
let runId: string;
let seeded = false;

beforeAll(async () => {
  const ledgerRows = await prisma.ledgerEntry.findMany({
    orderBy: { id: "asc" },
    take: SLICE,
  });
  if (ledgerRows.length === 0) return; // database not seeded; tests skip below

  const deductorIds = [...new Set(ledgerRows.map((r) => r.deductorId))];
  const tans = [...new Set(ledgerRows.map((r) => r.deductorTanRaw))];
  const creditRows = await prisma.taxCreditEntry.findMany({
    where: { version: 1, deductorTan: { in: tans } },
    orderBy: { id: "asc" },
  });
  const deductorRows = await prisma.deductor.findMany({
    where: { id: { in: deductorIds } },
  });

  const ledger: LedgerEntry[] = ledgerRows.map((row) => ({
    ...row,
    section: row.section as Section,
    quarter: row.quarter as LedgerEntry["quarter"],
    bookStatus: row.bookStatus as LedgerEntry["bookStatus"],
    gtDefect: "CLEAN",
  }));
  const credits: TaxCreditEntry[] = creditRows.map((row) => ({
    ...row,
    section: row.section as Section,
    quarter: row.quarter as TaxCreditEntry["quarter"],
    filingStatus: row.filingStatus as FilingStatus,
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
  result = reconcile(engine.ledger, engine.credits, { runId });

  const deductors: ScoringDeductor[] = deductorRows.map((d) => ({
    id: d.id,
    segment: d.segment,
    priorCorrectionRate: d.priorCorrectionRate,
    avgResponseDays: d.avgResponseDays,
    contactEmail: d.contactEmail,
  }));
  scores = scoreCases(result, { asOf: AS_OF, deductors, ledger: engine.ledger });
  seeded = true;
});

afterAll(async () => {
  if (runId) {
    await prisma.caseEvent.deleteMany({ where: { case: { runId } } });
    await prisma.mismatchCase.deleteMany({ where: { runId } });
    await prisma.matchLink.deleteMany({ where: { runId } });
    await prisma.reconRun.deleteMany({ where: { id: runId } });
  }
  await prisma.$disconnect();
});

const persist = () =>
  persistReconciliation({
    runId,
    result,
    scores,
    source: "SYNTHETIC_SEED",
    seed: 20240425,
    asOf: AS_OF,
    statementVersion: 1,
    durationMs: 42,
  });

describe("run identity", () => {
  it("is a content hash, so identical inputs give an identical id", () => {
    expect(seeded, "database must be seeded — run `npm run seed`").toBe(true);
    const again = runFingerprint({
      ledger: toEngineRows({ ledger: [], credits: [] }).ledger,
      credits: [],
      asOf: AS_OF,
      statementVersion: 1,
    });
    expect(again).toBe(
      runFingerprint({ ledger: [], credits: [], asOf: AS_OF, statementVersion: 1 }),
    );
    expect(runId).toMatch(/^run_[0-9a-f]{16}$/);
  });

  it("changes when the reference date or statement version changes", () => {
    const base = { ledger: [], credits: [], asOf: AS_OF, statementVersion: 1 } as const;
    expect(runFingerprint({ ...base, statementVersion: 2 })).not.toBe(
      runFingerprint(base),
    );
    expect(runFingerprint({ ...base, asOf: utcDate(2025, 3, 1) })).not.toBe(
      runFingerprint(base),
    );
  });
});

describe("persistence", () => {
  it("writes the run with its totals", async () => {
    const summary = await persist();
    expect(summary.replacedExistingRun).toBe(false);

    const run = await prisma.reconRun.findUnique({ where: { id: runId } });
    expect(run).not.toBeNull();
    expect(run?.ledgerCount).toBe(result.run.ledgerCount);
    expect(run?.matchedCount).toBe(result.run.matchedCount);
    expect(run?.caseCount).toBe(result.run.caseCount);
    expect(run?.source).toBe("SYNTHETIC_SEED");
    expect(run?.seed).toBe(20240425);
    expect(run?.asOf.toISOString()).toBe(AS_OF.toISOString());
    expect(typeof run?.totalGapPaise).toBe("bigint");
    expect(run?.potentialRecoveryPaise).toBe(summary.potentialRecoveryPaise);
  });

  it("writes one match link per linked pair", async () => {
    const links = await prisma.matchLink.count({ where: { runId } });
    const expected = result.ledgerOutcomes.filter((o) => o.matchedCreditId).length;
    expect(links).toBe(expected);
  });

  it("writes cases with their scoring attached", async () => {
    const cases = await prisma.mismatchCase.findMany({ where: { runId } });
    expect(cases.length).toBeGreaterThan(0);

    for (const row of cases) {
      const score = scores.get(row.id);
      expect(score, row.id).toBeDefined();
      expect(row.recoveryTrack).toBe(score?.eligibility.track);
      expect(row.recoverablePaise).toBe(score?.eligibility.recoverablePaise);
      expect(row.recoveryProbability).toBe(score?.probability.probability);
      expect(row.priorityScore).toBe(score?.priority.total);
      expect(row.recommendedAction).toBe(score?.recommendedAction);
      expect(row.status).toBe("DETECTED");
      expect(row.rootCauseSource).toBe("RULE");
      expect(row.ageDays).toBe(score?.ageDays);
    }
  });

  it("stores a breakdown that still sums to the stored total", async () => {
    const cases = await prisma.mismatchCase.findMany({
      where: { runId },
      take: 50,
    });
    for (const row of cases) {
      const parsed = JSON.parse(row.priorityBreakdownJson as string) as {
        total: number;
        factors: Record<string, number>;
      };
      const sum = Object.values(parsed.factors).reduce((a, b) => a + b, 0);
      expect(sum, row.id).toBe(parsed.total);
      expect(parsed.total).toBe(row.priorityScore);
    }
  });

  it("stores evidence as parseable JSON with its signals intact", async () => {
    const row = await prisma.mismatchCase.findFirst({ where: { runId } });
    const evidence = JSON.parse(row?.evidenceJson as string) as {
      signals: unknown[];
    };
    expect(Array.isArray(evidence.signals)).toBe(true);
    expect(evidence.signals.length).toBeGreaterThan(0);
  });

  it("writes exactly one DETECTED event per case, and nothing else", async () => {
    const cases = await prisma.mismatchCase.count({ where: { runId } });
    const events = await prisma.caseEvent.findMany({ where: { case: { runId } } });
    expect(events).toHaveLength(cases);
    for (const event of events) {
      expect(event.type).toBe("DETECTED");
      expect(event.actor).toBe("SYSTEM");
    }
    // No invented recovery history.
    expect(events.some((e) => e.type === "RECOVERED")).toBe(false);
  });

  it("resolves its relationships", async () => {
    const row = await prisma.mismatchCase.findFirst({
      where: { runId, ledgerId: { not: null } },
      include: { run: true, deductor: true, ledger: true, events: true },
    });
    expect(row?.run.id).toBe(runId);
    expect(row?.deductor.id).toBe(row?.deductorId);
    expect(row?.ledger?.id).toBe(row?.ledgerId);
    expect(row?.events.length).toBe(1);
  });

  it("never persists a case in a state other than DETECTED", async () => {
    const states = await prisma.mismatchCase.findMany({
      where: { runId },
      select: { status: true },
      distinct: ["status"],
    });
    expect(states.map((s) => s.status)).toEqual(["DETECTED"]);
  });
});

describe("idempotency", () => {
  it("re-running the same reconciliation does not duplicate anything", async () => {
    const before = {
      runs: await prisma.reconRun.count({ where: { id: runId } }),
      links: await prisma.matchLink.count({ where: { runId } }),
      cases: await prisma.mismatchCase.count({ where: { runId } }),
      events: await prisma.caseEvent.count({ where: { case: { runId } } }),
    };

    const summary = await persist();
    expect(summary.replacedExistingRun).toBe(true);

    expect(await prisma.reconRun.count({ where: { id: runId } })).toBe(before.runs);
    expect(await prisma.matchLink.count({ where: { runId } })).toBe(before.links);
    expect(await prisma.mismatchCase.count({ where: { runId } })).toBe(before.cases);
    expect(await prisma.caseEvent.count({ where: { case: { runId } } })).toBe(
      before.events,
    );
  });

  it("keeps case ids stable across re-runs", async () => {
    const first = (
      await prisma.mismatchCase.findMany({
        where: { runId },
        select: { id: true },
        orderBy: { id: "asc" },
      })
    ).map((r) => r.id);
    await persist();
    const second = (
      await prisma.mismatchCase.findMany({
        where: { runId },
        select: { id: true },
        orderBy: { id: "asc" },
      })
    ).map((r) => r.id);
    expect(second).toEqual(first);
  });
});
