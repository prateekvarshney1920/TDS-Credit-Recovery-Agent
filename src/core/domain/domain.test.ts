import { describe, expect, it } from "vitest";
import {
  CASE_STATUSES,
  FILING_STATUSES,
  GROUND_TRUTH_DEFECTS,
  MATCH_LEVELS,
  MATCH_OUTCOMES,
  MISMATCH_TYPES,
  RECOVERY_ACTIONS,
  ROOT_CAUSES,
  SECTIONS,
  SECTION_RATE_BPS,
  characterDifference,
  isMatchOutcome,
  isQuarter,
  isRootCause,
  isSection,
  isValidPan,
  isValidTan,
  panHolderCode,
} from "@/core/domain";

const ALL_SETS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["SECTIONS", SECTIONS],
  ["MATCH_OUTCOMES", MATCH_OUTCOMES],
  ["MATCH_LEVELS", MATCH_LEVELS],
  ["ROOT_CAUSES", ROOT_CAUSES],
  ["RECOVERY_ACTIONS", RECOVERY_ACTIONS],
  ["GROUND_TRUTH_DEFECTS", GROUND_TRUTH_DEFECTS],
  ["FILING_STATUSES", FILING_STATUSES],
  ["CASE_STATUSES", CASE_STATUSES],
];

describe("closed value sets", () => {
  it("contain no duplicates", () => {
    for (const [name, values] of ALL_SETS) {
      expect(new Set(values).size, name).toBe(values.length);
    }
  });

  it("are all non-empty and SCREAMING_SNAKE or section-coded", () => {
    for (const [name, values] of ALL_SETS) {
      expect(values.length, name).toBeGreaterThan(0);
      for (const value of values) {
        expect(value, `${name}:${value}`).toMatch(/^[A-Z0-9_]+$/);
      }
    }
  });

  it("derive MISMATCH_TYPES as MATCH_OUTCOMES minus MATCHED", () => {
    expect(MISMATCH_TYPES).toHaveLength(MATCH_OUTCOMES.length - 1);
    expect(MISMATCH_TYPES).not.toContain("MATCHED");
    for (const type of MISMATCH_TYPES) {
      expect(MATCH_OUTCOMES).toContain(type);
    }
  });

  it("derive GROUND_TRUTH_DEFECTS as CLEAN plus every root cause", () => {
    expect(GROUND_TRUTH_DEFECTS[0]).toBe("CLEAN");
    expect(GROUND_TRUTH_DEFECTS).toHaveLength(ROOT_CAUSES.length + 1);
    for (const cause of ROOT_CAUSES) {
      expect(GROUND_TRUTH_DEFECTS).toContain(cause);
    }
  });

  it("give every section a positive statutory rate", () => {
    for (const section of SECTIONS) {
      expect(SECTION_RATE_BPS[section], section).toBeGreaterThan(0);
      expect(SECTION_RATE_BPS[section], section).toBeLessThanOrEqual(3000);
    }
  });

  it("provide a remedy for the two largest defect buckets", () => {
    // The brief's action list had nothing for "never filed" or "wrong period".
    expect(RECOVERY_ACTIONS).toContain("FILE_MISSING_TDS_RETURN");
    expect(RECOVERY_ACTIONS).toContain("FILE_CORRECTION_STATEMENT_PERIOD");
    expect(RECOVERY_ACTIONS).toContain("MANUAL_REVIEW");
    expect(RECOVERY_ACTIONS).toContain("NO_ACTION");
  });

  it("include a root cause for a deductor double-reporting", () => {
    // The approved mix requires it; the original ten had no cause for it.
    expect(ROOT_CAUSES).toContain("DEDUCTOR_DOUBLE_REPORTED");
    expect(ROOT_CAUSES).toContain("DUPLICATE_LEDGER_ENTRY");
  });
});

describe("type guards", () => {
  it("narrow known values and reject unknown ones", () => {
    expect(isSection("194J")).toBe(true);
    expect(isSection("194B")).toBe(false);
    expect(isRootCause("DEDUCTOR_WRONG_PAN")).toBe(true);
    expect(isRootCause("deductor_wrong_pan")).toBe(false);
    expect(isMatchOutcome("MATCHED")).toBe(true);
    expect(isMatchOutcome("")).toBe(false);
  });

  it("accepts only quarters 1 to 4", () => {
    expect([1, 2, 3, 4].every(isQuarter)).toBe(true);
    expect(isQuarter(0)).toBe(false);
    expect(isQuarter(5)).toBe(false);
    expect(isQuarter(1.5)).toBe(false);
  });
});

describe("identifier rules", () => {
  it("validates PAN structure", () => {
    expect(isValidPan("AABCN1234K")).toBe(true);
    expect(isValidPan("AABCN1234")).toBe(false); // too short
    expect(isValidPan("AABC1N234K")).toBe(false); // digit in the letter block
    expect(isValidPan("aabcn1234k")).toBe(false); // lower case
    expect(isValidPan("")).toBe(false);
  });

  it("validates TAN structure", () => {
    expect(isValidTan("MUMM12345E")).toBe(true);
    expect(isValidTan("MUM12345E")).toBe(false);
    expect(isValidTan("MUMM1234E")).toBe(false);
    expect(isValidTan("")).toBe(false);
  });

  it("reads the holder type from the fourth PAN character", () => {
    expect(panHolderCode("AABCN1234K")).toBe("C");
    expect(panHolderCode("AABPN1234K")).toBe("P");
    expect(panHolderCode("nonsense")).toBeUndefined();
  });

  it("counts character differences positionally", () => {
    expect(characterDifference("AABCN1234K", "AABCN1234K")).toBe(0);
    expect(characterDifference("AABCN1234K", "AABCN1234R")).toBe(1);
    expect(characterDifference("AABCN1234K", "AABCN7234R")).toBe(2);
    expect(characterDifference("AABCN1234K", "SHORT")).toBe(10);
  });
});
