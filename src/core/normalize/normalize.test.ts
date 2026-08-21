import { describe, expect, it } from "vitest";
import {
  AmountParseError,
  deriveQuarter,
  editDistance,
  nameSimilarity,
  normalizeCompanyName,
  normalizeFinancialYear,
  normalizePan,
  normalizeQuarter,
  normalizeSection,
  normalizeTan,
  parseIsoDate,
  parsePaise,
  parseRateBps,
  tryParsePaise,
} from "@/core/normalize";
import { utcDate } from "@/core/calendar";

describe("identifiers — normalise, never repair", () => {
  it("uppercases and strips whitespace from a PAN", () => {
    expect(normalizePan(" aabcn1234k ")).toEqual({
      value: "AABCN1234K",
      valid: true,
      missing: false,
    });
  });

  it("leaves an invalid PAN visible as evidence", () => {
    const result = normalizePan("AABCN123");
    expect(result.value).toBe("AABCN123");
    expect(result.valid).toBe(false);
    // The point: the bad value is preserved, not silently corrected or blanked.
    expect(result.value).not.toBe("AABCN1234K");
  });

  it("distinguishes a missing identifier from an invalid one", () => {
    expect(normalizePan("").missing).toBe(true);
    expect(normalizePan("").valid).toBe(false);
    expect(normalizePan("NOTAPAN123").missing).toBe(false);
    expect(normalizePan("NOTAPAN123").valid).toBe(false);
  });

  it("normalises a TAN the same way", () => {
    expect(normalizeTan("mum m12345e")).toEqual({
      value: "MUMM12345E",
      valid: true,
      missing: false,
    });
    expect(normalizeTan("MUM12345E").valid).toBe(false);
  });
});

describe("company names — conservative normalisation", () => {
  it("collapses legal-form variants", () => {
    const forms = [
      "Meridian Retail Solutions Pvt Ltd",
      "MERIDIAN RETAIL SOLUTIONS PRIVATE LIMITED",
      "meridian retail solutions pvt. ltd.",
      "  Meridian Retail Solutions Limited ",
    ];
    const keys = new Set(forms.map(normalizeCompanyName));
    expect(keys.size).toBe(1);
  });

  it("is insensitive to token order", () => {
    expect(normalizeCompanyName("Orion Textiles Ltd")).toBe(
      normalizeCompanyName("Textiles Orion Limited"),
    );
  });

  it("does NOT collapse genuinely different companies", () => {
    // The failure mode that matters: over-normalisation making two unrelated
    // deductors look like one.
    const a = normalizeCompanyName("Meridian Retail Solutions Pvt Ltd");
    const b = normalizeCompanyName("Meridian Retail Pvt Ltd");
    const c = normalizeCompanyName("Meridian Logistics Pvt Ltd");
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
    expect(b).not.toBe(c);
  });

  it("scores similarity 1 for pure legal-form differences", () => {
    expect(
      nameSimilarity("Kestrel Consulting Pvt Ltd", "KESTREL CONSULTING PRIVATE LIMITED"),
    ).toBe(1);
  });

  it("scores a different trade word well below the match threshold", () => {
    expect(
      nameSimilarity("Meridian Retail Pvt Ltd", "Meridian Logistics Pvt Ltd"),
    ).toBeLessThan(0.85);
  });

  it("scores unrelated names near zero", () => {
    expect(nameSimilarity("Orion Textiles Ltd", "Quartz Pharma Ltd")).toBeLessThan(0.4);
  });

  it("computes edit distance", () => {
    expect(editDistance("ABC", "ABC")).toBe(0);
    expect(editDistance("ABC", "ABD")).toBe(1);
    expect(editDistance("", "ABC")).toBe(3);
    expect(editDistance("KITTEN", "SITTING")).toBe(3);
  });
});

describe("sections", () => {
  it("accepts the sections we handle", () => {
    expect(normalizeSection("194J")).toBe("194J");
    expect(normalizeSection(" 194c ")).toBe("194C");
    expect(normalizeSection("Section194H")).toBe("194H");
  });

  it("collapses a sub-section to its parent", () => {
    expect(normalizeSection("194JB")).toBe("194J");
    expect(normalizeSection("194JA")).toBe("194J");
  });

  it("returns null rather than guessing at an unknown section", () => {
    expect(normalizeSection("194B")).toBeNull();
    expect(normalizeSection("")).toBeNull();
    expect(normalizeSection("nonsense")).toBeNull();
  });
});

describe("dates and periods", () => {
  it("parses an ISO date to UTC midnight", () => {
    const date = parseIsoDate("2025-02-15");
    expect(date?.toISOString()).toBe("2025-02-15T00:00:00.000Z");
  });

  it("rejects an impossible date instead of rolling it over", () => {
    expect(parseIsoDate("2025-02-30")).toBeNull();
    expect(parseIsoDate("2025-13-01")).toBeNull();
    expect(parseIsoDate("15-02-2025")).toBeNull();
    expect(parseIsoDate("")).toBeNull();
  });

  it("normalises financial year notations", () => {
    expect(normalizeFinancialYear("2024-25")).toBe("2024-25");
    expect(normalizeFinancialYear("FY2024-2025")).toBe("2024-25");
    expect(normalizeFinancialYear(" 2024-2025 ")).toBe("2024-25");
  });

  it("rejects a financial year that is not consecutive", () => {
    expect(normalizeFinancialYear("2024-26")).toBeNull();
    expect(normalizeFinancialYear("2024")).toBeNull();
  });

  it("normalises a quarter from several notations", () => {
    expect(normalizeQuarter("Q3")).toBe(3);
    expect(normalizeQuarter(3)).toBe(3);
    expect(normalizeQuarter("3")).toBe(3);
    expect(normalizeQuarter("Q9")).toBeNull();
    expect(normalizeQuarter("")).toBeNull();
  });

  it("derives the quarter from the payment date, not the file", () => {
    const result = deriveQuarter(utcDate(2024, 11, 13), "2024-25", 2);
    expect(result.quarter).toBe(3);
    // The file said Q2; the date says Q3. The date wins and the clash is flagged.
    expect(result.disagreesWithFile).toBe(true);
  });

  it("agrees with the file when the file is right", () => {
    const result = deriveQuarter(utcDate(2024, 11, 13), "2024-25", 3);
    expect(result.quarter).toBe(3);
    expect(result.disagreesWithFile).toBe(false);
  });

  it("reports no quarter when the date is outside the financial year", () => {
    const result = deriveQuarter(utcDate(2026, 1, 1), "2024-25", 4);
    expect(result.quarter).toBeNull();
  });
});

describe("money — string straight to integer paise", () => {
  it("parses whole rupees", () => {
    expect(parsePaise("426000")).toBe(42_600_000n);
  });

  it("parses paise", () => {
    expect(parsePaise("426000.50")).toBe(42_600_050n);
    expect(parsePaise("0.40")).toBe(40n);
    expect(parsePaise("0.04")).toBe(4n);
    expect(parsePaise("0.4")).toBe(40n);
  });

  it("handles Indian thousands grouping and currency noise", () => {
    expect(parsePaise("1,23,456.78")).toBe(12_345_678n);
    expect(parsePaise("Rs 426000.00")).toBe(42_600_000n);
    expect(parsePaise("₹4,26,000")).toBe(42_600_000n);
    expect(parsePaise(" 426000 ")).toBe(42_600_000n);
  });

  it("is exact where a float would drift", () => {
    // 0.1 + 0.2 territory: these must be exact to the paisa.
    expect(parsePaise("1234567890.12")).toBe(123_456_789_012n);
    expect(parsePaise("0.01")).toBe(1n);
    expect(parsePaise("1.005".slice(0, 4))).toBe(100n);
  });

  it("rejects a negative amount", () => {
    expect(() => parsePaise("-100")).toThrow(AmountParseError);
  });

  it("rejects more than two decimal places rather than rounding", () => {
    expect(() => parsePaise("100.005")).toThrow(AmountParseError);
  });

  it("rejects blanks and non-numeric text", () => {
    expect(() => parsePaise("")).toThrow(AmountParseError);
    expect(() => parsePaise("   ")).toThrow(AmountParseError);
    expect(() => parsePaise("N/A")).toThrow(AmountParseError);
    expect(() => parsePaise("1e5")).toThrow(AmountParseError);
    expect(() => parsePaise("100..50")).toThrow(AmountParseError);
  });

  it("rejects an implausible magnitude", () => {
    expect(() => parsePaise("999999999999999999")).toThrow(AmountParseError);
  });

  it("offers a non-throwing variant for row-level ingest", () => {
    expect(tryParsePaise("426000")).toEqual({ ok: true, paise: 42_600_000n });
    const bad = tryParsePaise("oops");
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toContain("Cannot parse amount");
  });

  it("parses a rate to basis points", () => {
    expect(parseRateBps("5.00")).toBe(500);
    expect(parseRateBps("10")).toBe(1000);
    expect(parseRateBps("0.10")).toBe(10);
    expect(parseRateBps("2%")).toBe(200);
    expect(() => parseRateBps("abc")).toThrow(AmountParseError);
  });

  it("always returns a bigint, never a number", () => {
    for (const input of ["1", "1.00", "1.5", "123456.78"]) {
      expect(typeof parsePaise(input)).toBe("bigint");
    }
  });
});
