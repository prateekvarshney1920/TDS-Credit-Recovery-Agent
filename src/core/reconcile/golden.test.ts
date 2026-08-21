import { describe, expect, it } from "vitest";
import { GOLDEN_CASES, goldenDataset } from "@/data/golden";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";

/**
 * The 26 hand-built edge cases are the primary correctness suite for the engine.
 *
 * The whole golden dataset is reconciled in one pass — not case by case — so the
 * engine has to cope with the distractors from neighbouring cases too. That is
 * the point: G19's near-miss row and G21's same-amount row only test anything if
 * they are actually in the pool competing for a link.
 */
const golden = goldenDataset();
const engine = toEngineRows({ ledger: golden.ledger, credits: golden.credits });
const result = reconcile(engine.ledger, engine.credits, { runId: "run_golden" });

const outcomeByLedgerId = new Map(result.ledgerOutcomes.map((o) => [o.ledgerId, o]));
const unclaimedByCreditId = new Map(
  result.unclaimedOutcomes.map((o) => [o.creditId, o]),
);

describe("golden cases — outcome", () => {
  for (const golden of GOLDEN_CASES) {
    it(`${golden.id} ${golden.title} -> ${golden.expectedOutcome}`, () => {
      if (golden.ledger) {
        const actual = outcomeByLedgerId.get(golden.ledger.id);
        expect(actual, `${golden.id}: no result for ${golden.ledger.id}`).toBeDefined();
        expect(actual?.outcome, golden.notes).toBe(golden.expectedOutcome);
      } else {
        // Credit-only case: the verdict lands on the credit row.
        const creditId = golden.credits[0]?.id as string;
        const actual = unclaimedByCreditId.get(creditId);
        expect(actual?.outcome, golden.notes).toBe(golden.expectedOutcome);
      }
    });
  }
});

describe("golden cases — root cause", () => {
  for (const golden of GOLDEN_CASES) {
    it(`${golden.id} -> ${golden.expectedRootCause}`, () => {
      if (golden.ledger) {
        const actual = outcomeByLedgerId.get(golden.ledger.id);
        const rootCause = actual?.rootCause ?? "CLEAN";
        expect(rootCause, golden.notes).toBe(golden.expectedRootCause);
      } else {
        const creditId = golden.credits[0]?.id as string;
        expect(unclaimedByCreditId.get(creditId)?.rootCause).toBe(
          golden.expectedRootCause,
        );
      }
    });
  }
});

describe("golden cases — engine behaviour beyond the verdict", () => {
  it("never links a credit to more than one ledger row", () => {
    const linked = result.ledgerOutcomes
      .flatMap((o) => [o.matchedCreditId, ...o.duplicateCreditIds])
      .filter((id): id is string => id !== null);
    expect(new Set(linked).size).toBe(linked.length);
  });

  it("reports zero candidates for the never-filed case", () => {
    // G15: the engine must be able to say the absence is a fact.
    const outcome = outcomeByLedgerId.get("led_g15");
    expect(outcome?.candidateCount).toBe(0);
    expect(outcome?.confidence).toBe(1);
    // Rows *were* examined and rejected — the engine did look.
    expect(outcome?.blockedCandidateCount).toBeGreaterThan(0);
  });

  it("refuses the ambiguous pair rather than guessing", () => {
    // G20: two candidates Rs 1,000 away in opposite directions.
    const outcome = outcomeByLedgerId.get("led_g20");
    expect(outcome?.outcome).toBe("UNRESOLVED");
    expect(outcome?.matchedCreditId).toBeNull();
    expect(outcome?.confidence).toBe(0);
    expect(outcome?.candidateCount).toBeGreaterThanOrEqual(2);
  });

  it("does not claim a credit belonging to another taxpayer", () => {
    // G11: the PAN is six characters out, so the credit is not ours.
    const outcome = outcomeByLedgerId.get("led_g11");
    expect(outcome?.outcome).toBe("MISSING_CREDIT");
    expect(outcome?.matchedCreditId).toBeNull();
    expect(unclaimedByCreditId.has("tcr_g11")).toBe(false);
  });

  it("flags a malformed statement row instead of consuming it", () => {
    for (const id of ["led_g23", "led_g24"]) {
      const outcome = outcomeByLedgerId.get(id);
      expect(outcome?.outcome, id).toBe("UNRESOLVED");
      expect(outcome?.matchedCreditId, id).toBeNull();
    }
  });

  it("picks the exact row over a near-miss distractor", () => {
    const outcome = outcomeByLedgerId.get("led_g19");
    expect(outcome?.outcome).toBe("MATCHED");
    expect(outcome?.matchedCreditId).toBe("tcr_g19a");
    expect(outcome?.margin).not.toBeNull();
    expect(outcome?.margin).toBeGreaterThan(0.1);
  });

  it("keeps the same amount from crossing between deductors", () => {
    const outcome = outcomeByLedgerId.get("led_g21");
    expect(outcome?.matchedCreditId).toBe("tcr_g21a");
    // The other deductor's identically-sized credit stays unclaimed.
    expect(unclaimedByCreditId.has("tcr_g21b")).toBe(true);
  });

  it("uses the quarter to break a recurring-retainer tie", () => {
    const outcome = outcomeByLedgerId.get("led_g22");
    expect(outcome?.matchedCreditId).toBe("tcr_g22a");
    expect(unclaimedByCreditId.has("tcr_g22b")).toBe(true);
  });

  it("gives the duplicate-ledger row a cause that points inward", () => {
    // G25: two ledger rows, one credit. The unmatched copy is our bookkeeping
    // error, not a deductor failure — nothing to recover from anyone.
    const a = outcomeByLedgerId.get("led_g25a");
    const b = outcomeByLedgerId.get("led_g25b");
    const matched = [a, b].filter((o) => o?.outcome === "MATCHED");
    const missing = [a, b].filter((o) => o?.outcome === "MISSING_CREDIT");
    expect(matched).toHaveLength(1);
    expect(missing).toHaveLength(1);
    expect(missing[0]?.rootCause).toBe("DUPLICATE_LEDGER_ENTRY");
  });

  it("matches through a badly typed deductor name", () => {
    const outcome = outcomeByLedgerId.get("led_g26");
    expect(outcome?.outcome).toBe("MATCHED");
    expect(outcome?.matchLevel).toBe("L1_EXACT");
  });

  it("assigns rounding-tolerance matches at L2, not L1", () => {
    expect(outcomeByLedgerId.get("led_g01")?.matchLevel).toBe("L1_EXACT");
    expect(outcomeByLedgerId.get("led_g02")?.matchLevel).toBe("L2_STRONG");
    expect(outcomeByLedgerId.get("led_g03")?.matchLevel).toBe("L2_STRONG");
  });

  it("computes the gap by integer arithmetic on every case", () => {
    for (const c of result.cases) {
      expect(typeof c.gapPaise).toBe("bigint");
      if (c.ledgerId && c.mismatchType !== "DUPLICATE_CREDIT" && c.mismatchType !== "UNCLAIMED_CREDIT") {
        expect(c.gapPaise).toBe(c.expectedPaise - c.creditedPaise);
      }
    }
  });

  it("opens every case at DETECTED with a rule-derived cause", () => {
    for (const c of result.cases) {
      expect(c.status).toBe("DETECTED");
      expect(c.rootCauseSource).toBe("RULE");
      expect(c.evidence.signals.length).toBeGreaterThan(0);
    }
  });

  it("creates exactly one case per non-matched claim", () => {
    const nonMatched = result.ledgerOutcomes.filter((o) => o.outcome !== "MATCHED");
    expect(result.cases).toHaveLength(
      nonMatched.length + result.unclaimedOutcomes.length,
    );
  });
});
