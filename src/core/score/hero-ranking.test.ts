import { describe, expect, it } from "vitest";
import { utcDate } from "@/core/calendar";
import { rupeesToPaise } from "@/core/money";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type CaseScore, type ScoringDeductor } from "@/core/score";
import { DEFAULT_SEED, generateDataset } from "@/data/generator";
import { HERO_CASES } from "@/data/hero-cases";

/**
 * Hero-case ranking, discovered from the full dataset.
 *
 * Nothing here is looked up by hero id in the engine or the scorer — the cases
 * are found by reconciling all 6,000 rows and then locating the resulting case
 * *by its ledger row*, exactly as the UI will. The assertions are about where
 * each one lands in the queue and why.
 */
const AS_OF = utcDate(2025, 2, 15); // mid Q4 FY 2024-25

const dataset = generateDataset(DEFAULT_SEED);
const version1 = dataset.credits.filter((c) => c.version === 1);
const engine = toEngineRows({ ledger: dataset.ledger, credits: version1 });
const result = reconcile(engine.ledger, engine.credits, { runId: "run_hero_rank" });
const deductors: ScoringDeductor[] = dataset.deductors.map((d) => ({
  id: d.id,
  segment: d.segment,
  priorCorrectionRate: d.priorCorrectionRate,
  avgResponseDays: d.avgResponseDays,
  contactEmail: d.contactEmail,
}));
const scores = scoreCases(result, { asOf: AS_OF, deductors, ledger: engine.ledger });

const caseByLedgerId = new Map(
  result.cases.filter((c) => c.ledgerId).map((c) => [c.ledgerId as string, c]),
);

function heroScore(ledgerId: string): { score: CaseScore; mismatchType: string } {
  const reconciled = caseByLedgerId.get(ledgerId);
  if (!reconciled) throw new Error(`no case for ${ledgerId}`);
  const score = scores.get(reconciled.id);
  if (!score) throw new Error(`no score for ${reconciled.id}`);
  return { score, mismatchType: reconciled.mismatchType };
}

/** The deductor-recovery queue, ranked exactly as the UI will rank it. */
const recoveryQueue = [...scores.values()]
  .filter((s) => s.eligibility.track === "DEDUCTOR_RECOVERY")
  .sort((a, b) => b.priority.total - a.priority.total);

const queueRank = (caseId: string) =>
  recoveryQueue.findIndex((s) => s.caseId === caseId);

describe("hero cases are found by data, not by id", () => {
  it("locates all five through their ledger rows", () => {
    for (const hero of HERO_CASES) {
      expect(caseByLedgerId.has(hero.ledgerId), hero.key).toBe(true);
    }
  });

  it("has no hero identifier anywhere in the scorer or the engine", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        return statSync(path).isDirectory()
          ? walk(path)
          : entry.endsWith(".ts") && !entry.endsWith(".test.ts")
            ? [path]
            : [];
      });
    const files = [...walk("src/core/score"), ...walk("src/core/reconcile"), ...walk("src/core/match")];
    for (const file of files) {
      const contents = readFileSync(file, "utf8");
      expect(contents.includes("led_hero"), `${file} references a hero id`).toBe(false);
      expect(contents.includes("hero-cases"), `${file} imports hero cases`).toBe(false);
    }
  });
});

describe("H1 — wrong PAN", () => {
  const { score, mismatchType } = heroScore("led_hero_01");

  it("is a recoverable deductor case", () => {
    expect(mismatchType).toBe("PAN_MISMATCH");
    expect(score.eligibility.track).toBe("DEDUCTOR_RECOVERY");
    expect(score.eligibility.eligible).toBe(true);
  });

  it("puts the whole Rs 4,26,000 at stake even though the gap is nil", () => {
    expect(score.eligibility.recoverablePaise).toBe(rupeesToPaise(4_26_000));
  });

  it("estimates a high recovery probability", () => {
    expect(score.probability.probability).toBeGreaterThanOrEqual(0.6);
    expect(score.probability.explanation).toContain("Estimated");
  });

  it("ranks high, and in the top slice of the queue", () => {
    expect(score.priority.total).toBeGreaterThanOrEqual(80);
    expect(queueRank(score.caseId)).toBeGreaterThanOrEqual(0);
    expect(queueRank(score.caseId) / recoveryQueue.length).toBeLessThan(0.02);
  });

  it("names a single, clear action", () => {
    expect(score.recommendedAction).toBe("FILE_CORRECTION_STATEMENT_PAN");
  });
});

describe("H2 — never filed", () => {
  const { score, mismatchType } = heroScore("led_hero_02");

  it("is a recoverable deductor case for the full amount", () => {
    expect(mismatchType).toBe("MISSING_CREDIT");
    expect(score.eligibility.track).toBe("DEDUCTOR_RECOVERY");
    expect(score.eligibility.recoverablePaise).toBe(rupeesToPaise(2_90_000));
  });

  it("ranks high", () => {
    expect(score.priority.total).toBeGreaterThanOrEqual(70);
    expect(queueRank(score.caseId) / recoveryQueue.length).toBeLessThan(0.05);
  });

  it("asks the deductor to file the missing return", () => {
    expect(score.recommendedAction).toBe("FILE_MISSING_TDS_RETURN");
  });

  it("scores lower on effort than a one-row correction", () => {
    const h1 = heroScore("led_hero_01").score;
    expect(score.priority.factors.effort).toBeLessThan(h1.priority.factors.effort);
  });
});

describe("H3 — wrong rate", () => {
  const { score, mismatchType } = heroScore("led_hero_03");

  it("is recoverable for the shortfall only", () => {
    expect(mismatchType).toBe("PARTIAL_CREDIT");
    expect(score.eligibility.track).toBe("DEDUCTOR_RECOVERY");
    // Rs 3,80,000 due, Rs 76,000 credited.
    expect(score.eligibility.recoverablePaise).toBe(rupeesToPaise(3_04_000));
  });

  it("carries a meaningful priority", () => {
    expect(score.priority.total).toBeGreaterThanOrEqual(70);
  });

  it("asks for an amount correction", () => {
    expect(score.recommendedAction).toBe("REQUEST_SHORT_AMOUNT_CORRECTION");
  });
});

describe("H4 — quarter shift", () => {
  const { score, mismatchType } = heroScore("led_hero_04");

  it("is on the deductor track with a clear timing action", () => {
    expect(mismatchType).toBe("PERIOD_MISMATCH");
    expect(score.eligibility.track).toBe("DEDUCTOR_RECOVERY");
    expect(score.recommendedAction).toBe("VERIFY_NEXT_TAX_STATEMENT");
  });

  it("puts no money at risk, because the credit is in the same assessment year", () => {
    expect(score.eligibility.recoverablePaise).toBe(0n);
    expect(score.eligibility.reason).toContain("no amount is at risk");
  });

  it("therefore ranks below the cases where money really is missing", () => {
    expect(score.priority.factors.financialImpact).toBe(0);
    expect(score.priority.total).toBeLessThan(heroScore("led_hero_01").score.priority.total);
    expect(score.priority.total).toBeLessThan(heroScore("led_hero_02").score.priority.total);
  });
});

describe("H5 — duplicate", () => {
  const { score, mismatchType } = heroScore("led_hero_05");

  it("does NOT enter the deductor-recovery queue", () => {
    // The distinction that matters: excess credit is a risk to exclude, not
    // money to chase.
    expect(mismatchType).toBe("DUPLICATE_CREDIT");
    expect(score.eligibility.track).toBe("INTERNAL_CORRECTION");
    expect(score.eligibility.eligible).toBe(false);
    expect(queueRank(score.caseId)).toBe(-1);
  });

  it("carries no recoverable amount and no deductor ask", () => {
    expect(score.eligibility.recoverablePaise).toBe(0n);
    expect(score.recommendedAction).toBe("INTERNAL_LEDGER_CORRECTION");
    expect(score.probability.explanation).toContain("Not a deductor recovery");
  });
});

describe("the recovery queue as a whole", () => {
  it("contains only deductor-actionable cases", () => {
    for (const score of recoveryQueue) {
      expect(score.eligibility.eligible, score.caseId).toBe(true);
      expect(score.recommendedAction, score.caseId).not.toBe("INTERNAL_LEDGER_CORRECTION");
    }
  });

  it("is sorted, and its top entries all carry real money", () => {
    for (let i = 1; i < recoveryQueue.length; i += 1) {
      expect(recoveryQueue[i - 1]!.priority.total).toBeGreaterThanOrEqual(
        recoveryQueue[i]!.priority.total,
      );
    }
    for (const score of recoveryQueue.slice(0, 25)) {
      expect(score.eligibility.recoverablePaise > 0n, score.caseId).toBe(true);
    }
  });

  it("excludes every duplicate, excess-credit and unclaimed case", () => {
    const excluded = [...scores.values()].filter((s) =>
      ["INTERNAL_CORRECTION", "CLAIM_OPPORTUNITY", "REVIEW_ONLY"].includes(
        s.eligibility.track,
      ),
    );
    expect(excluded.length).toBeGreaterThan(0);
    for (const score of excluded) expect(queueRank(score.caseId)).toBe(-1);
  });

  it("puts at least one hero case in the top ten", () => {
    const heroCaseIds = new Set(
      HERO_CASES.map((h) => caseByLedgerId.get(h.ledgerId)?.id).filter(Boolean),
    );
    const topTen = recoveryQueue.slice(0, 10).map((s) => s.caseId);
    expect(topTen.some((id) => heroCaseIds.has(id))).toBe(true);
  });
});
