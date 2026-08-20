import { describe, expect, it } from "vitest";
import {
  adjacentQuarter,
  assessmentYearFor,
  ddmmyyyy,
  isoDate,
  quarterBounds,
  quarterOf,
  utcDate,
} from "@/data/calendar";
import {
  bpsToRateString,
  paiseToRupeeString,
  percentOf,
  roundToRupee,
  rupeesToPaise,
  sumPaise,
  tdsAtBps,
} from "@/data/money";
import { Prng } from "@/data/prng";

describe("integer money", () => {
  it("converts whole rupees to paise", () => {
    expect(rupeesToPaise(426_000)).toBe(42_600_000n);
    expect(rupeesToPaise(0)).toBe(0n);
  });

  it("refuses fractional rupees rather than silently rounding", () => {
    expect(() => rupeesToPaise(1234.56)).toThrow(RangeError);
  });

  it("rounds paise to whole rupees, half away from zero", () => {
    expect(roundToRupee(10_050n)).toBe(10_100n);
    expect(roundToRupee(10_049n)).toBe(10_000n);
    expect(roundToRupee(-10_050n)).toBe(-10_100n);
  });

  it("computes TDS at a basis-point rate in whole rupees", () => {
    // Rs 85,20,000 at 5% = Rs 4,26,000 — the hero case arithmetic.
    expect(tdsAtBps(rupeesToPaise(85_20_000), 500)).toBe(rupeesToPaise(4_26_000));
    // Rs 38,00,000 at 10% = Rs 3,80,000; at 2% = Rs 76,000.
    expect(tdsAtBps(rupeesToPaise(38_00_000), 1000)).toBe(rupeesToPaise(3_80_000));
    expect(tdsAtBps(rupeesToPaise(38_00_000), 200)).toBe(rupeesToPaise(76_000));
    // Rs 1,45,00,000 at 2% = Rs 2,90,000.
    expect(tdsAtBps(rupeesToPaise(1_45_00_000), 200)).toBe(rupeesToPaise(2_90_000));
  });

  it("always returns a whole number of rupees from tdsAtBps", () => {
    const prng = new Prng(7);
    for (let i = 0; i < 500; i += 1) {
      const gross = rupeesToPaise(prng.int(1_000, 5_00_00_000));
      for (const bps of [10, 100, 200, 500, 1000]) {
        expect(tdsAtBps(gross, bps) % 100n).toBe(0n);
      }
    }
  });

  it("never lets TDS exceed the gross it is computed from", () => {
    const prng = new Prng(11);
    for (let i = 0; i < 500; i += 1) {
      const gross = rupeesToPaise(prng.int(1_000, 5_00_00_000));
      expect(tdsAtBps(gross, 1000) < gross).toBe(true);
    }
  });

  it("rejects a negative rate", () => {
    expect(() => tdsAtBps(100_000n, -1)).toThrow(RangeError);
  });

  it("applies integer percentages", () => {
    expect(percentOf(rupeesToPaise(1_00_000), 30)).toBe(rupeesToPaise(30_000));
    expect(() => percentOf(100n, 12.5)).toThrow(RangeError);
  });

  it("serialises paise to a rupee string without touching a float", () => {
    expect(paiseToRupeeString(42_600_000n)).toBe("426000.00");
    expect(paiseToRupeeString(100_050n)).toBe("1000.50");
    expect(paiseToRupeeString(7n)).toBe("0.07");
    expect(paiseToRupeeString(-100n)).toBe("-1.00");
  });

  it("serialises basis points to a rate string", () => {
    expect(bpsToRateString(500)).toBe("5.00");
    expect(bpsToRateString(10)).toBe("0.10");
    expect(bpsToRateString(1000)).toBe("10.00");
  });

  it("sums exactly at scale, where a float would drift", () => {
    const values = Array.from({ length: 10_000 }, () => 1n);
    expect(sumPaise(values)).toBe(10_000n);
  });
});

describe("financial calendar", () => {
  it("derives the assessment year from the financial year", () => {
    expect(assessmentYearFor("2024-25")).toBe("2025-26");
    expect(assessmentYearFor("2019-20")).toBe("2020-21");
  });

  it("places quarter boundaries on the Indian financial year", () => {
    expect(isoDate(quarterBounds("2024-25", 1).start)).toBe("2024-04-01");
    expect(isoDate(quarterBounds("2024-25", 1).end)).toBe("2024-06-30");
    expect(isoDate(quarterBounds("2024-25", 3).start)).toBe("2024-10-01");
    expect(isoDate(quarterBounds("2024-25", 3).end)).toBe("2024-12-31");
    expect(isoDate(quarterBounds("2024-25", 4).start)).toBe("2025-01-01");
    expect(isoDate(quarterBounds("2024-25", 4).end)).toBe("2025-03-31");
  });

  it("resolves the quarter from a payment date, including at the boundaries", () => {
    expect(quarterOf(utcDate(2024, 4, 1), "2024-25")).toBe(1);
    expect(quarterOf(utcDate(2024, 6, 30), "2024-25")).toBe(1);
    expect(quarterOf(utcDate(2024, 7, 1), "2024-25")).toBe(2);
    expect(quarterOf(utcDate(2024, 12, 31), "2024-25")).toBe(3);
    expect(quarterOf(utcDate(2025, 1, 1), "2024-25")).toBe(4);
    expect(quarterOf(utcDate(2025, 3, 31), "2024-25")).toBe(4);
  });

  it("rejects a date outside the financial year rather than guessing", () => {
    expect(() => quarterOf(utcDate(2024, 3, 31), "2024-25")).toThrow(RangeError);
    expect(() => quarterOf(utcDate(2025, 4, 1), "2024-25")).toThrow(RangeError);
  });

  it("shifts to an adjacent quarter inside the same year", () => {
    expect(adjacentQuarter(1)).toBe(2);
    expect(adjacentQuarter(2)).toBe(3);
    expect(adjacentQuarter(3)).toBe(4);
    expect(adjacentQuarter(4)).toBe(3);
  });

  it("formats a challan date", () => {
    expect(ddmmyyyy(utcDate(2025, 1, 15))).toBe("15012025");
    expect(ddmmyyyy(utcDate(2024, 10, 5))).toBe("05102024");
  });
});

describe("Prng", () => {
  it("is deterministic for a given seed", () => {
    const a = new Prng(42);
    const b = new Prng(42);
    const draw = (p: Prng) => Array.from({ length: 50 }, () => p.next());
    expect(draw(a)).toEqual(draw(b));
  });

  it("diverges for different seeds", () => {
    expect(new Prng(1).next()).not.toBe(new Prng(2).next());
  });

  it("stays inside the requested integer range", () => {
    const prng = new Prng(9);
    for (let i = 0; i < 2000; i += 1) {
      const value = prng.int(5, 9);
      expect(value).toBeGreaterThanOrEqual(5);
      expect(value).toBeLessThanOrEqual(9);
      expect(Number.isInteger(value)).toBe(true);
    }
  });

  it("handles a single-value range", () => {
    expect(new Prng(3).int(7, 7)).toBe(7);
  });

  it("rejects an empty range or an empty pool", () => {
    const prng = new Prng(3);
    expect(() => prng.int(9, 5)).toThrow(RangeError);
    expect(() => prng.pick([])).toThrow(RangeError);
    expect(() => prng.weighted([])).toThrow(RangeError);
    expect(() => prng.weighted([["a", 0]])).toThrow(RangeError);
  });

  it("honours weights over a large sample", () => {
    const prng = new Prng(5);
    let heads = 0;
    for (let i = 0; i < 10_000; i += 1) {
      if (prng.weighted([["h", 80], ["t", 20]]) === "h") heads += 1;
    }
    expect(heads / 10_000).toBeCloseTo(0.8, 1);
  });

  it("forks reproducible, independent sub-streams", () => {
    const a = new Prng(100).fork("ledger");
    const b = new Prng(100).fork("ledger");
    const c = new Prng(100).fork("credits");
    expect(a.next()).toBe(b.next());
    expect(new Prng(100).fork("ledger").next()).not.toBe(c.next());
  });

  it("shuffles deterministically without losing elements", () => {
    const input = Array.from({ length: 100 }, (_, i) => i);
    const a = new Prng(8).shuffle([...input]);
    const b = new Prng(8).shuffle([...input]);
    expect(a).toEqual(b);
    expect([...a].sort((x, y) => x - y)).toEqual(input);
  });
});
