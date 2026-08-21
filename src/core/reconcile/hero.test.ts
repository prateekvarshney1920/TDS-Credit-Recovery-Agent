import { describe, expect, it } from "vitest";
import { evaluate } from "@/core/evaluate";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import { DEFAULT_SEED, generateDataset } from "@/data/generator";
import { HERO_CASES } from "@/data/hero-cases";

/**
 * Hero cases must be *discovered*, not recognised. The engine has no knowledge
 * of hero ids — it reconciles all 6,000 rows and these five have to fall out
 * with the right verdict on their own.
 */
const dataset = generateDataset(DEFAULT_SEED);
const version1 = dataset.credits.filter((c) => c.version === 1);
const engine = toEngineRows({ ledger: dataset.ledger, credits: version1 });
const result = reconcile(engine.ledger, engine.credits, { runId: "run_hero" });
const byLedgerId = new Map(result.ledgerOutcomes.map((o) => [o.ledgerId, o]));

describe("hero cases discovered from the full dataset", () => {
  it("H1 — wrong PAN: same amount, PAN one character out", () => {
    const outcome = byLedgerId.get("led_hero_01");
    expect(outcome?.outcome).toBe("PAN_MISMATCH");
    expect(outcome?.rootCause).toBe("DEDUCTOR_WRONG_PAN");
    // Rs 4,26,000 expected and Rs 4,26,000 credited: the money is all there.
    expect(outcome?.expectedPaise).toBe(42_600_000n);
    expect(outcome?.creditedPaise).toBe(42_600_000n);
    expect(outcome?.mismatchAmountPaise).toBe(0n);

    const pan = outcome?.evidence.signals.find((s) => s.field === "pan");
    expect(pan?.result).toBe("near_miss");
    expect(pan?.creditValue).toBe("AABCN1234R");
    expect(pan?.ledgerValue).toBe("AABCN1234K");
  });

  it("H2 — never filed: no candidate anywhere", () => {
    const outcome = byLedgerId.get("led_hero_02");
    expect(outcome?.outcome).toBe("MISSING_CREDIT");
    expect(outcome?.rootCause).toBe("DEDUCTOR_NOT_FILED");
    expect(outcome?.expectedPaise).toBe(29_000_000n); // Rs 2,90,000
    expect(outcome?.creditedPaise).toBe(0n);
    expect(outcome?.mismatchAmountPaise).toBe(29_000_000n);
    expect(outcome?.candidateCount).toBe(0);
    expect(outcome?.confidence).toBe(1);
  });

  it("H3 — wrong rate: Rs 3,80,000 due, Rs 76,000 credited", () => {
    const outcome = byLedgerId.get("led_hero_03");
    expect(outcome?.outcome).toBe("PARTIAL_CREDIT");
    expect(outcome?.rootCause).toBe("RATE_APPLIED_INCORRECTLY");
    expect(outcome?.expectedPaise).toBe(38_000_000n);
    expect(outcome?.creditedPaise).toBe(7_600_000n);
    expect(outcome?.mismatchAmountPaise).toBe(30_400_000n); // Rs 3,04,000 gap
    // The tell: the gross agrees exactly, so only the rate can be wrong.
    const gross = outcome?.evidence.signals.find((s) => s.field === "gross");
    expect(gross?.result).toBe("exact");
  });

  it("H4 — quarter shift: right money, wrong quarter", () => {
    const outcome = byLedgerId.get("led_hero_04");
    expect(outcome?.outcome).toBe("PERIOD_MISMATCH");
    expect(outcome?.rootCause).toBe("QUARTER_SHIFT_TIMING");
    expect(outcome?.expectedPaise).toBe(19_200_000n);
    expect(outcome?.creditedPaise).toBe(19_200_000n);
    // No money is missing — that is the whole point of the case.
    expect(outcome?.mismatchAmountPaise).toBe(0n);
    const period = outcome?.evidence.signals.find((s) => s.field === "period");
    expect(period?.result).toBe("adjacent");
  });

  it("H5 — duplicate: one claim, two challans", () => {
    const outcome = byLedgerId.get("led_hero_05");
    expect(outcome?.outcome).toBe("DUPLICATE_CREDIT");
    expect(outcome?.rootCause).toBe("DEDUCTOR_DOUBLE_REPORTED");
    expect(outcome?.duplicateCreditIds).toHaveLength(1);
    // The gap is negative: this is excess credit, not money owed to us.
    expect(outcome?.mismatchAmountPaise).toBe(-6_840_000n);
  });

  it("opens a case for every hero, all at DETECTED", () => {
    const heroIds = new Set(HERO_CASES.map((h) => h.ledgerId));
    const heroCases = result.cases.filter(
      (c) => c.ledgerId !== null && heroIds.has(c.ledgerId),
    );
    expect(heroCases).toHaveLength(HERO_CASES.length);
    for (const c of heroCases) {
      expect(c.status).toBe("DETECTED");
      expect(c.rootCauseSource).toBe("RULE");
    }
  });

  it("carries enough evidence for an investigator to read the case unaided", () => {
    const outcome = byLedgerId.get("led_hero_01");
    const fields = new Set(outcome?.evidence.signals.map((s) => s.field));
    for (const field of ["tan", "pan", "tds", "date", "gross", "period", "section"]) {
      expect(fields, field).toContain(field);
    }
    for (const signal of outcome?.evidence.signals ?? []) {
      expect(signal.detail.length).toBeGreaterThan(10);
    }
  });
});

describe("full-dataset engine invariants", () => {
  it("returns a verdict for every ledger row, exactly once", () => {
    expect(result.ledgerOutcomes).toHaveLength(dataset.ledger.length);
    const ids = result.ledgerOutcomes.map((o) => o.ledgerId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("never links one credit to two claims", () => {
    const linked = result.ledgerOutcomes.flatMap((o) =>
      [o.matchedCreditId, ...o.duplicateCreditIds].filter(
        (id): id is string => id !== null,
      ),
    );
    expect(new Set(linked).size).toBe(linked.length);
  });

  it("keeps every amount a bigint", () => {
    for (const outcome of result.ledgerOutcomes) {
      expect(typeof outcome.expectedPaise).toBe("bigint");
      expect(typeof outcome.creditedPaise).toBe("bigint");
      expect(typeof outcome.mismatchAmountPaise).toBe("bigint");
    }
    expect(typeof result.run.totalGapPaise).toBe("bigint");
  });

  it("opens no case in any state other than DETECTED", () => {
    for (const c of result.cases) expect(c.status).toBe("DETECTED");
  });

  it("never produces a RECOVERED anything", () => {
    const serialised = JSON.stringify(
      result.cases.map((c) => ({ ...c, expectedPaise: "", creditedPaise: "", gapPaise: "" })),
    );
    expect(serialised).not.toContain("RECOVERED");
  });

  it("is deterministic — the same input reconciles identically", () => {
    const again = reconcile(engine.ledger, engine.credits, { runId: "run_hero" });
    const digest = (r: typeof result) =>
      r.ledgerOutcomes
        .map((o) => `${o.ledgerId}|${o.outcome}|${o.matchedCreditId}|${o.rootCause}|${o.confidence}`)
        .join("\n");
    expect(digest(again)).toBe(digest(result));
  });

  it("stays well inside the 5 second budget for 6,000 rows", () => {
    const startedAt = performance.now();
    reconcile(engine.ledger, engine.credits, { runId: "run_perf" });
    expect(performance.now() - startedAt).toBeLessThan(5_000);
  });

  it("avoids the full cross product by a wide margin", () => {
    const crossProduct = dataset.ledger.length * version1.length;
    expect(result.run.candidatePairsEvaluated).toBeLessThan(crossProduct / 50);
  });

  it("meets the macro-F1 target against held-out ground truth", () => {
    const report = evaluate({ result, ledger: dataset.ledger, credits: version1 });
    expect(report.classification.macroF1).toBeGreaterThanOrEqual(0.95);
  });

  it("keeps the false-match rate under one in a thousand links", () => {
    const report = evaluate({ result, ledger: dataset.ledger, credits: version1 });
    const links =
      report.financial.correctlyMatchedCount + report.financial.falseMatchCount;
    expect(report.financial.falseMatchCount / links).toBeLessThan(0.001);
  });
});
