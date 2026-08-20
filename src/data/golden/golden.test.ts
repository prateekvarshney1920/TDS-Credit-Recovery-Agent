import { describe, expect, it } from "vitest";
import {
  GROUND_TRUTH_DEFECTS,
  MATCH_OUTCOMES,
  SECTION_RATE_BPS,
  isValidPan,
  isValidTan,
} from "@/core/domain";
import { quarterBounds } from "@/data/calendar";
import { GOLDEN_CASES, GOLDEN_DEDUCTORS, goldenDataset } from "@/data/golden";
import { tdsAtBps } from "@/data/money";

const FY = "2024-25";

/**
 * These tests check that the fixtures say what they mean. They do not run a
 * reconciliation engine — that does not exist until Phase 2, when
 * `expectedOutcome` becomes the assertion target.
 */
describe("golden fixtures — shape", () => {
  it("has between 20 and 30 cases", () => {
    expect(GOLDEN_CASES.length).toBeGreaterThanOrEqual(20);
    expect(GOLDEN_CASES.length).toBeLessThanOrEqual(30);
  });

  it("has unique case ids", () => {
    const ids = GOLDEN_CASES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has unique row ids across every case", () => {
    const { ledger, credits } = goldenDataset();
    const ledgerIds = ledger.map((l) => l.id);
    const creditIds = credits.map((c) => c.id);
    expect(new Set(ledgerIds).size).toBe(ledgerIds.length);
    expect(new Set(creditIds).size).toBe(creditIds.length);
  });

  it("gives every case a title, a note and a known verdict", () => {
    for (const c of GOLDEN_CASES) {
      expect(c.title.length, c.id).toBeGreaterThan(3);
      expect(c.notes.length, c.id).toBeGreaterThan(20);
      expect(MATCH_OUTCOMES, c.id).toContain(c.expectedOutcome);
      expect(GROUND_TRUTH_DEFECTS, c.id).toContain(c.expectedRootCause);
    }
  });

  it("keeps outcome and root cause consistent", () => {
    for (const c of GOLDEN_CASES) {
      if (c.expectedOutcome === "MATCHED") {
        expect(c.expectedRootCause, c.id).toBe("CLEAN");
      } else {
        expect(c.expectedRootCause, c.id).not.toBe("CLEAN");
      }
    }
  });

  it("references only known deductors", () => {
    const ids = new Set(GOLDEN_DEDUCTORS.map((d) => d.id));
    const { ledger } = goldenDataset();
    for (const row of ledger) {
      expect(ids.has(row.deductorId), row.id).toBe(true);
    }
  });
});

describe("golden fixtures — coverage", () => {
  const outcomes = new Set(GOLDEN_CASES.map((c) => c.expectedOutcome));
  const causes = new Set(GOLDEN_CASES.map((c) => c.expectedRootCause));

  it("covers every match outcome the engine can produce", () => {
    const missing = MATCH_OUTCOMES.filter((o) => !outcomes.has(o));
    expect(missing).toEqual([]);
  });

  it("covers the required edge cases from the Phase 1 brief", () => {
    const required = [
      "MATCHED",
      "PARTIAL_CREDIT",
      "AMOUNT_MISMATCH",
      "PERIOD_MISMATCH",
      "PAN_MISMATCH",
      "TAN_MISMATCH",
      "DUPLICATE_CREDIT",
      "MISSING_CREDIT",
      "UNCLAIMED_CREDIT",
      "CHALLAN_UNMATCHED",
      "UNRESOLVED",
    ] as const;
    for (const outcome of required) {
      expect(outcomes.has(outcome), outcome).toBe(true);
    }
  });

  it("covers the internal-fault root causes the bulk dataset does not stress", () => {
    expect(causes.has("DUPLICATE_LEDGER_ENTRY")).toBe(true);
    expect(causes.has("OUR_LEDGER_ERROR")).toBe(true);
    expect(causes.has("UNKNOWN")).toBe(true);
  });

  it("includes both a one-character and a two-character PAN near-miss", () => {
    const panCases = GOLDEN_CASES.filter((c) => c.expectedOutcome === "PAN_MISMATCH");
    expect(panCases.length).toBeGreaterThanOrEqual(2);

    const diffs = panCases.map((c) => {
      const ledgerPan = c.ledger?.deducteePan ?? "";
      const creditPan = c.credits[0]?.deducteePan ?? "";
      let diff = 0;
      for (let i = 0; i < ledgerPan.length; i += 1) {
        if (ledgerPan[i] !== creditPan[i]) diff += 1;
      }
      return diff;
    });
    expect(diffs).toContain(1);
    expect(diffs).toContain(2);
  });

  it("includes a case with multiple candidates and a case that is genuinely ambiguous", () => {
    const multi = GOLDEN_CASES.filter((c) => c.credits.length > 1);
    expect(multi.length).toBeGreaterThanOrEqual(3);
    expect(GOLDEN_CASES.some((c) => c.expectedOutcome === "UNRESOLVED")).toBe(true);
  });

  it("includes deliberately malformed identifiers", () => {
    const { credits } = goldenDataset();
    expect(credits.some((c) => c.deducteePan === "")).toBe(true);
    expect(credits.some((c) => c.deductorTan === "")).toBe(true);
  });

  it("includes a name that only normalisation can reconcile", () => {
    const { ledger } = goldenDataset();
    const messy = ledger.find((l) => l.deductorNameRaw !== l.deductorNameRaw.trim());
    expect(messy).toBeDefined();
  });
});

describe("golden fixtures — internal consistency", () => {
  const { ledger, credits } = goldenDataset();

  it("computes expected TDS from gross and rate on every ledger row", () => {
    for (const l of ledger) {
      expect(l.tdsExpectedPaise, l.id).toBe(tdsAtBps(l.grossPaise, l.tdsRateBps));
      expect(l.tdsRateBps, l.id).toBe(SECTION_RATE_BPS[l.section]);
    }
  });

  it("keeps ledger money positive, whole-rupee and below gross", () => {
    for (const l of ledger) {
      expect(l.grossPaise > 0n, l.id).toBe(true);
      expect(l.grossPaise % 100n, l.id).toBe(0n);
      expect(l.tdsExpectedPaise < l.grossPaise, l.id).toBe(true);
    }
  });

  it("never credits more TDS than the gross reported", () => {
    for (const c of credits) {
      expect(c.tdsCreditedPaise <= c.grossReportedPaise, c.id).toBe(true);
      expect(c.tdsCreditedPaise >= 0n, c.id).toBe(true);
    }
  });

  it("uses valid identifiers except where a case is explicitly about a bad one", () => {
    for (const l of ledger) {
      expect(isValidPan(l.deducteePan), l.id).toBe(true);
      expect(isValidTan(l.deductorTanRaw), l.id).toBe(true);
    }
    const deliberatelyBlank = new Set(["tcr_g23", "tcr_g24"]);
    for (const c of credits) {
      if (deliberatelyBlank.has(c.id)) continue;
      expect(isValidPan(c.deducteePan), c.id).toBe(true);
      expect(isValidTan(c.deductorTan), c.id).toBe(true);
    }
  });

  it("keeps every date inside the quarter it claims", () => {
    for (const l of ledger) {
      const bounds = quarterBounds(FY, l.quarter);
      expect(l.paymentDate >= bounds.start, l.id).toBe(true);
      expect(l.paymentDate <= bounds.end, l.id).toBe(true);
      expect(l.invoiceDate <= l.paymentDate, l.id).toBe(true);
    }
    for (const c of credits) {
      const bounds = quarterBounds(FY, c.quarter);
      expect(c.creditDate >= bounds.start, c.id).toBe(true);
      expect(c.creditDate <= bounds.end, c.id).toBe(true);
    }
  });

  it("makes each labelled defect actually present in the data", () => {
    for (const c of GOLDEN_CASES) {
      const first = c.credits[0];
      switch (c.expectedOutcome) {
        case "MISSING_CREDIT":
          // Either no credit at all, or none that belongs to this ledger row.
          expect(
            c.credits.filter((x) => x.gtLedgerId === c.ledger?.id),
            c.id,
          ).toHaveLength(0);
          break;
        case "PARTIAL_CREDIT":
          expect(first!.tdsCreditedPaise < c.ledger!.tdsExpectedPaise, c.id).toBe(true);
          break;
        case "AMOUNT_MISMATCH":
          expect(first!.tdsCreditedPaise > c.ledger!.tdsExpectedPaise, c.id).toBe(true);
          break;
        case "PAN_MISMATCH":
          expect(first!.deducteePan, c.id).not.toBe(c.ledger!.deducteePan);
          break;
        case "TAN_MISMATCH":
          expect(first!.deductorTan, c.id).not.toBe(c.ledger!.deductorTanRaw);
          break;
        case "DUPLICATE_CREDIT":
          expect(c.credits, c.id).toHaveLength(2);
          break;
        case "UNCLAIMED_CREDIT":
          expect(c.ledger, c.id).toBeNull();
          expect(c.credits.length, c.id).toBeGreaterThan(0);
          break;
        case "CHALLAN_UNMATCHED":
          expect(["U", "O"], c.id).toContain(first!.filingStatus);
          break;
        case "MATCHED":
          expect(c.credits.length, c.id).toBeGreaterThan(0);
          break;
        default:
          break;
      }
    }
  });

  it("makes the period-mismatch cases differ in quarter or in assessment year", () => {
    const cases = GOLDEN_CASES.filter((c) => c.expectedOutcome === "PERIOD_MISMATCH");
    expect(cases.length).toBeGreaterThanOrEqual(2);
    for (const c of cases) {
      const credit = c.credits[0];
      const shifted =
        credit!.quarter !== c.ledger!.quarter || credit!.ay !== "2025-26";
      expect(shifted, c.id).toBe(true);
      // The money is intact — that is what makes it a timing problem.
      expect(credit!.tdsCreditedPaise, c.id).toBe(c.ledger!.tdsExpectedPaise);
    }
  });

  it("keeps the wrong-rate case reporting the correct gross", () => {
    const c = GOLDEN_CASES.find((x) => x.expectedRootCause === "RATE_APPLIED_INCORRECTLY");
    expect(c).toBeDefined();
    expect(c!.credits[0]?.grossReportedPaise).toBe(c!.ledger?.grossPaise);
    expect(c!.credits[0]?.tdsCreditedPaise).toBeLessThan(c!.ledger!.tdsExpectedPaise);
  });
});
