import { describe, expect, it } from "vitest";
import {
  formatDate,
  formatInr,
  formatInrCompact,
  formatPercent,
  formatPeriod,
  maskPan,
  paiseToRupees,
  rupeesToPaise,
} from "@/lib/format";

describe("formatInr — Indian digit grouping", () => {
  it("groups lakhs the Indian way, not the Western way", () => {
    expect(formatInr(42_600_000n)).toBe("₹4,26,000");
  });

  it("groups crores", () => {
    // 24,000,000,000 paise = 24,00,00,000 rupees = 24 crore
    expect(formatInr(24_000_000_000n)).toBe("₹24,00,00,000");
  });

  it("hides paise when the amount is whole rupees", () => {
    expect(formatInr(100_000n)).toBe("₹1,000");
  });

  it("shows paise when they are non-zero", () => {
    expect(formatInr(100_050n)).toBe("₹1,000.50");
  });

  it("can be forced to show paise", () => {
    expect(formatInr(100_000n, { forcePaise: true })).toBe("₹1,000.00");
  });

  it("handles negative gaps", () => {
    expect(formatInr(-42_600_000n)).toBe("-₹4,26,000");
  });

  it("accepts an integer number of paise", () => {
    expect(formatInr(42_600_000)).toBe("₹4,26,000");
  });

  it("rejects a fractional number of paise", () => {
    expect(() => formatInr(1234.5)).toThrow(RangeError);
  });
});

describe("formatInrCompact", () => {
  it("renders crores", () => {
    // 2,400,000,000 paise = 2,40,00,000 rupees = 2.40 crore
    expect(formatInrCompact(2_400_000_000n)).toBe("₹2.40 Cr");
  });

  it("renders lakhs", () => {
    expect(formatInrCompact(194_000_000n)).toBe("₹19.40 L");
  });

  it("leaves sub-lakh amounts fully grouped", () => {
    expect(formatInrCompact(4_260_000n)).toBe("₹42,600");
  });
});

describe("paise <-> rupees", () => {
  it("round-trips exactly", () => {
    expect(rupeesToPaise(paiseToRupees(42_600_000n))).toBe(42_600_000n);
  });

  it("rounds half-up rather than truncating", () => {
    expect(rupeesToPaise(1.005)).toBe(101n);
    expect(rupeesToPaise(0.994)).toBe(99n);
  });

  it("never produces a floating point amount", () => {
    expect(typeof rupeesToPaise(1234.56)).toBe("bigint");
  });
});

describe("maskPan", () => {
  it("masks the numeric block of a PAN", () => {
    expect(maskPan("AABCN1234K")).toBe("AABCN****K");
  });

  it("fully masks anything that is not PAN-shaped", () => {
    expect(maskPan("BAD")).toBe("***");
  });
});

describe("misc formatting", () => {
  it("formats an unambiguous date", () => {
    expect(formatDate("2025-02-15T00:00:00.000Z")).toBe("15 Feb 2025");
  });

  it("degrades gracefully on an invalid date", () => {
    expect(formatDate("not-a-date")).toBe("—");
  });

  it("formats a probability as a percentage", () => {
    expect(formatPercent(0.784)).toBe("78%");
  });

  it("formats a reporting period", () => {
    expect(formatPeriod("2024-25", 3)).toBe("FY 2024-25 · Q3");
  });
});
