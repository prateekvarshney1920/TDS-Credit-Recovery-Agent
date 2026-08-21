import { describe, expect, it } from "vitest";
import { GROUND_TRUTH_DEFECTS, isValidPan, isValidTan } from "@/core/domain";
import { quarterOf } from "@/core/calendar";
import { LEDGER_DEFECT_MIX, UNCLAIMED_SHARE_PERCENT, allocateCounts } from "@/data/defects";
import {
  DEFAULT_SEED,
  TARGET_DEDUCTORS,
  TARGET_LEDGER_ROWS,
  generateDataset,
  summarise,
  validateDataset,
} from "@/data/generator";
import { HERO_CASES } from "@/data/hero-cases";
import { tdsAtBps } from "@/core/money";

/** Generated once and shared — building it is ~200ms and it is immutable. */
const dataset = generateDataset(DEFAULT_SEED);

/**
 * A structural digest of the dataset. Comparing digests is how we assert
 * "byte-identical" without holding two 6,000-row datasets in an assertion.
 */
function digest(input: ReturnType<typeof generateDataset>): string {
  const parts: string[] = [];
  for (const d of input.deductors) {
    parts.push(`D|${d.id}|${d.name}|${d.tan}|${d.sisterTan}|${d.segment}|${d.priorCorrectionRate}`);
  }
  for (const l of input.ledger) {
    parts.push(
      `L|${l.id}|${l.txnRef}|${l.deductorId}|${l.section}|${l.quarter}|${l.grossPaise}|${l.tdsExpectedPaise}|${l.paymentDate.toISOString()}|${l.gtDefect}`,
    );
  }
  for (const c of input.credits) {
    parts.push(
      `C|${c.id}|${c.statementId}|${c.deductorTan}|${c.deducteePan}|${c.quarter}|${c.tdsCreditedPaise}|${c.filingStatus}|${c.gtDefect}|${c.gtLedgerId}`,
    );
  }
  for (const c of input.revisedQ3Credits) {
    parts.push(`R|${c.id}|${c.deducteePan}|${c.tdsCreditedPaise}|${c.filingStatus}|${c.gtDefect}`);
  }
  return parts.join("\n");
}

describe("reproducibility", () => {
  it("produces an identical dataset for the same seed", () => {
    const a = generateDataset(123);
    const b = generateDataset(123);
    expect(digest(a)).toBe(digest(b));
  });

  it("produces identical IDs and ordering for the same seed", () => {
    const a = generateDataset(123);
    const b = generateDataset(123);
    expect(a.ledger.map((l) => l.id)).toEqual(b.ledger.map((l) => l.id));
    expect(a.credits.map((c) => c.id)).toEqual(b.credits.map((c) => c.id));
    expect(a.deductors.map((d) => d.id)).toEqual(b.deductors.map((d) => d.id));
  });

  it("produces identical defect labels for the same seed", () => {
    const a = generateDataset(123);
    const b = generateDataset(123);
    expect(a.ledger.map((l) => l.gtDefect)).toEqual(b.ledger.map((l) => l.gtDefect));
    expect(a.defectCounts).toEqual(b.defectCounts);
  });

  it("produces identical aggregate metrics for the same seed", () => {
    const a = summarise(generateDataset(123));
    const b = summarise(generateDataset(123));
    expect(a.money).toEqual(b.money);
    expect(a.counts).toEqual(b.counts);
    expect(a.groundTruth).toEqual(b.groundTruth);
  });

  it("produces a meaningfully different dataset for a different seed", () => {
    const a = generateDataset(123);
    const b = generateDataset(456);
    expect(digest(a)).not.toBe(digest(b));

    // Different in substance, not just in a row or two.
    const sameAmounts = a.ledger.filter(
      (row, i) => row.grossPaise === b.ledger[i]?.grossPaise,
    ).length;
    expect(sameAmounts / a.ledger.length).toBeLessThan(0.05);

    expect(summarise(a).money.grossPaise).not.toBe(summarise(b).money.grossPaise);
  });

  it("keeps hero rows byte-identical across seeds", () => {
    // Hero IDs and amounts are pinned so the demo script never goes stale.
    const a = generateDataset(123);
    const b = generateDataset(456);
    for (const hero of HERO_CASES) {
      const rowA = a.ledger.find((l) => l.id === hero.ledgerId);
      const rowB = b.ledger.find((l) => l.id === hero.ledgerId);
      expect(rowA?.grossPaise).toBe(rowB?.grossPaise);
      expect(rowA?.gtDefect).toBe(rowB?.gtDefect);
      expect(rowA?.quarter).toBe(hero.quarter);
    }
  });

  it("generates within the 15 second budget", () => {
    const startedAt = performance.now();
    const generated = generateDataset(777);
    const elapsedMs = performance.now() - startedAt;
    expect(generated.ledger).toHaveLength(TARGET_LEDGER_ROWS);
    expect(elapsedMs).toBeLessThan(15_000);
  });
});

describe("volumes", () => {
  it("generates the target number of deductors", () => {
    expect(dataset.deductors).toHaveLength(TARGET_DEDUCTORS);
  });

  it("generates the target number of ledger rows", () => {
    expect(dataset.ledger).toHaveLength(TARGET_LEDGER_ROWS);
  });

  it("generates roughly 5,500 tax-credit rows", () => {
    const version1 = dataset.credits.filter((c) => c.version === 1);
    expect(version1.length).toBeGreaterThan(5_200);
    expect(version1.length).toBeLessThan(5_900);
  });

  it("includes every hero case, each with a stable id", () => {
    for (const hero of HERO_CASES) {
      expect(dataset.ledger.some((l) => l.id === hero.ledgerId)).toBe(true);
      expect(dataset.deductors.some((d) => d.id === hero.deductorId)).toBe(true);
    }
  });

  it("pins the hero case values the demo script quotes verbatim", () => {
    // If any of these drift, the demo narrative becomes a lie. That is why they
    // are asserted exactly rather than by tolerance.
    const byId = new Map(dataset.ledger.map((l) => [l.id, l]));
    const creditsFor = (id: string) =>
      dataset.credits.filter((c) => c.gtLedgerId === id);

    // H1 — wrong PAN: the money is present in full under a near-identical PAN.
    const h1 = byId.get("led_hero_01");
    expect(h1?.tdsExpectedPaise).toBe(42_600_000n); // Rs 4,26,000
    const h1Credit = creditsFor("led_hero_01")[0];
    expect(h1Credit?.deducteePan).toBe("AABCN1234R");
    expect(h1Credit?.tdsCreditedPaise).toBe(42_600_000n);

    // H2 — never filed: Rs 2,90,000 and no credit row anywhere.
    expect(byId.get("led_hero_02")?.tdsExpectedPaise).toBe(29_000_000n);
    expect(creditsFor("led_hero_02")).toHaveLength(0);

    // H3 — wrong rate: Rs 3,80,000 due at 10%, Rs 76,000 credited at 2%.
    expect(byId.get("led_hero_03")?.tdsExpectedPaise).toBe(38_000_000n);
    expect(creditsFor("led_hero_03")[0]?.tdsCreditedPaise).toBe(7_600_000n);

    // H4 — quarter shift: Rs 1,92,000 intact, but filed in Q4 not Q3.
    expect(byId.get("led_hero_04")?.tdsExpectedPaise).toBe(19_200_000n);
    expect(creditsFor("led_hero_04")[0]?.tdsCreditedPaise).toBe(19_200_000n);
    expect(creditsFor("led_hero_04")[0]?.quarter).toBe(4);

    // H5 — duplicate: Rs 68,400 reported on two different challans.
    expect(byId.get("led_hero_05")?.tdsExpectedPaise).toBe(6_840_000n);
    const h5 = creditsFor("led_hero_05");
    expect(h5).toHaveLength(2);
    expect(h5[0]?.statementId).not.toBe(h5[1]?.statementId);
  });

  it("keeps hero rows stable when a pinned case is edited", () => {
    // Heroes draw from their own PRNG stream, so hero values do not depend on
    // the procedural mix and vice versa.
    const a = generateDataset(DEFAULT_SEED);
    const b = generateDataset(DEFAULT_SEED + 1);
    for (const hero of HERO_CASES) {
      const rowA = a.ledger.find((l) => l.id === hero.ledgerId);
      const rowB = b.ledger.find((l) => l.id === hero.ledgerId);
      expect(rowA?.paymentDate.toISOString(), hero.key).toBe(
        rowB?.paymentDate.toISOString(),
      );
    }
  });

  it("gives hero deductors other clean rows to be judged against", () => {
    // The Phase 4 Investigator needs cross-quarter evidence to reason from.
    for (const hero of HERO_CASES) {
      const rows = dataset.ledger.filter((l) => l.deductorId === hero.deductorId);
      expect(rows.length, hero.key).toBeGreaterThan(1);
    }
  });
});

describe("defect distribution", () => {
  const summary = summarise(dataset);

  it("matches the approved mix within one percentage point", () => {
    // The approved percentages are shares of the CLAIM UNIVERSE, not of the
    // ledger: the 2% unclaimed bucket has no ledger row by definition, so the
    // denominator is ledger rows plus credit-only rows.
    const universe = TARGET_LEDGER_ROWS + summary.counts.unclaimedCredits;
    const share = (count: number) => (count / universe) * 100;

    // CLEAN absorbs the CLEAN_ROUNDING sub-split, so it is checked as one bucket.
    expect(share(summary.groundTruth.CLEAN)).toBeCloseTo(68, 0);
    expect(share(summary.groundTruth.DEDUCTOR_NOT_FILED)).toBeCloseTo(9, 0);
    expect(share(summary.groundTruth.QUARTER_SHIFT_TIMING)).toBeCloseTo(5, 0);
    expect(share(summary.groundTruth.DEDUCTOR_WRONG_PAN)).toBeCloseTo(4, 0);
    expect(share(summary.groundTruth.DEDUCTOR_WRONG_TAN)).toBeCloseTo(3, 0);
    expect(share(summary.groundTruth.DEDUCTOR_DOUBLE_REPORTED)).toBeCloseTo(2, 0);
    expect(share(summary.groundTruth.CHALLAN_UNMATCHED_AT_TRACES)).toBeCloseTo(1, 0);
  });

  it("splits the 6% short-reported bucket into amount and rate causes", () => {
    const universe = TARGET_LEDGER_ROWS + summary.counts.unclaimedCredits;
    const short = summary.groundTruth.SHORT_AMOUNT_REPORTED;
    const rate = summary.groundTruth.RATE_APPLIED_INCORRECTLY;
    expect(((short + rate) / universe) * 100).toBeCloseTo(6, 0);
    expect(rate).toBeGreaterThan(0);
    expect(short).toBeGreaterThan(rate);
  });

  it("emits the unclaimed share as credit-only rows", () => {
    const expected = Math.round((TARGET_LEDGER_ROWS * UNCLAIMED_SHARE_PERCENT) / 100);
    expect(summary.counts.unclaimedCredits).toBe(expected);
    const universe = TARGET_LEDGER_ROWS + summary.counts.unclaimedCredits;
    expect((summary.counts.unclaimedCredits / universe) * 100).toBeCloseTo(2, 0);
  });

  it("uses every defect kind at least once", () => {
    for (const [kind] of LEDGER_DEFECT_MIX) {
      expect(dataset.defectCounts[kind], kind).toBeGreaterThan(0);
    }
    expect(dataset.defectCounts.CLEAN_ROUNDING).toBeGreaterThan(0);
    expect(dataset.defectCounts.WRONG_RATE).toBeGreaterThan(0);
    expect(dataset.defectCounts.UNCLAIMED).toBeGreaterThan(0);
  });

  it("only ever labels rows with known ground-truth values", () => {
    for (const row of dataset.ledger) {
      expect(GROUND_TRUTH_DEFECTS).toContain(row.gtDefect);
    }
  });
});

describe("allocateCounts", () => {
  it("always sums exactly to the requested total", () => {
    for (const total of [1, 7, 100, 999, 5995, 6000]) {
      const counts = allocateCounts(total, LEDGER_DEFECT_MIX);
      const sum = [...counts.values()].reduce((a, b) => a + b, 0);
      expect(sum, `total=${total}`).toBe(total);
    }
  });

  it("is deterministic", () => {
    expect([...allocateCounts(5995, LEDGER_DEFECT_MIX)]).toEqual([
      ...allocateCounts(5995, LEDGER_DEFECT_MIX),
    ]);
  });
});

describe("data integrity", () => {
  it("passes full validation with no issues", () => {
    expect(validateDataset(dataset)).toEqual([]);
  });

  it("uses structurally valid identifiers everywhere", () => {
    for (const d of dataset.deductors) {
      expect(isValidTan(d.tan), d.id).toBe(true);
      expect(isValidTan(d.sisterTan), d.id).toBe(true);
      if (d.pan) expect(isValidPan(d.pan), d.id).toBe(true);
    }
    for (const c of dataset.credits) {
      expect(isValidPan(c.deducteePan), c.id).toBe(true);
      expect(isValidTan(c.deductorTan), c.id).toBe(true);
    }
  });

  it("keeps every amount a whole number of rupees on the ledger side", () => {
    for (const l of dataset.ledger) {
      expect(l.grossPaise % 100n, l.id).toBe(0n);
      expect(l.tdsExpectedPaise % 100n, l.id).toBe(0n);
    }
  });

  it("derives expected TDS from gross and rate, never from a float", () => {
    for (const l of dataset.ledger) {
      expect(l.tdsExpectedPaise, l.id).toBe(tdsAtBps(l.grossPaise, l.tdsRateBps));
    }
  });

  it("never reports more TDS than the gross it sits on", () => {
    for (const c of dataset.credits) {
      expect(c.tdsCreditedPaise <= c.grossReportedPaise, c.id).toBe(true);
    }
  });

  it("derives every ledger quarter from its payment date", () => {
    for (const l of dataset.ledger) {
      expect(quarterOf(l.paymentDate, l.fy), l.id).toBe(l.quarter);
    }
  });

  it("keeps ground-truth links pointing at rows that exist", () => {
    const ledgerIds = new Set(dataset.ledger.map((l) => l.id));
    for (const c of dataset.credits) {
      if (c.gtLedgerId) expect(ledgerIds.has(c.gtLedgerId), c.id).toBe(true);
    }
  });
});

describe("injected defects are real, not just labelled", () => {
  const creditsByLedger = new Map<string, typeof dataset.credits>();
  for (const c of dataset.credits) {
    if (!c.gtLedgerId) continue;
    const list = creditsByLedger.get(c.gtLedgerId) ?? [];
    list.push(c);
    creditsByLedger.set(c.gtLedgerId, list);
  }
  const rowsWith = (gt: string) => dataset.ledger.filter((l) => l.gtDefect === gt);

  it("DEDUCTOR_NOT_FILED rows have no credit row at all", () => {
    for (const row of rowsWith("DEDUCTOR_NOT_FILED")) {
      expect(creditsByLedger.get(row.id) ?? [], row.id).toHaveLength(0);
    }
  });

  it("DEDUCTOR_WRONG_PAN rows really carry a different PAN", () => {
    const rows = rowsWith("DEDUCTOR_WRONG_PAN");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const credit = creditsByLedger.get(row.id)?.[0];
      expect(credit?.deducteePan, row.id).not.toBe(row.deducteePan);
      // Still a structurally valid PAN — the defect is a wrong owner, not junk.
      expect(isValidPan(credit?.deducteePan ?? ""), row.id).toBe(true);
      // And the money is present in full, which is what makes it recoverable.
      expect(credit?.tdsCreditedPaise, row.id).toBe(row.tdsExpectedPaise);
    }
  });

  it("DEDUCTOR_WRONG_TAN rows really carry a different TAN", () => {
    for (const row of rowsWith("DEDUCTOR_WRONG_TAN")) {
      const credit = creditsByLedger.get(row.id)?.[0];
      expect(credit?.deductorTan, row.id).not.toBe(row.deductorTanRaw);
    }
  });

  it("short-reported rows really credit less than expected", () => {
    for (const gt of ["SHORT_AMOUNT_REPORTED", "RATE_APPLIED_INCORRECTLY"]) {
      const rows = rowsWith(gt);
      expect(rows.length, gt).toBeGreaterThan(0);
      for (const row of rows) {
        const credit = creditsByLedger.get(row.id)?.[0];
        expect(credit, row.id).toBeDefined();
        expect(credit!.tdsCreditedPaise < row.tdsExpectedPaise, row.id).toBe(true);
      }
    }
  });

  it("RATE_APPLIED_INCORRECTLY rows report the correct gross", () => {
    // That is the signal that separates a wrong rate from an under-reported payment.
    for (const row of rowsWith("RATE_APPLIED_INCORRECTLY")) {
      const credit = creditsByLedger.get(row.id)?.[0];
      expect(credit?.grossReportedPaise, row.id).toBe(row.grossPaise);
    }
  });

  it("QUARTER_SHIFT_TIMING rows really sit in an adjacent quarter", () => {
    for (const row of rowsWith("QUARTER_SHIFT_TIMING")) {
      const credit = creditsByLedger.get(row.id)?.[0];
      expect(credit?.quarter, row.id).not.toBe(row.quarter);
      expect(Math.abs((credit?.quarter ?? 0) - row.quarter), row.id).toBe(1);
      // Amount is intact: a timing difference is not a lost credit.
      expect(credit?.tdsCreditedPaise, row.id).toBe(row.tdsExpectedPaise);
    }
  });

  it("DEDUCTOR_DOUBLE_REPORTED rows really have two credit rows", () => {
    for (const row of rowsWith("DEDUCTOR_DOUBLE_REPORTED")) {
      const rows = creditsByLedger.get(row.id) ?? [];
      expect(rows, row.id).toHaveLength(2);
      expect(rows[0]?.statementId).not.toBe(rows[1]?.statementId);
    }
  });

  it("CHALLAN_UNMATCHED_AT_TRACES rows really carry an unusable status", () => {
    for (const row of rowsWith("CHALLAN_UNMATCHED_AT_TRACES")) {
      const credit = creditsByLedger.get(row.id)?.[0];
      expect(["U", "O"], row.id).toContain(credit?.filingStatus);
    }
  });

  it("unclaimed credits really have no ledger counterpart", () => {
    const unclaimed = dataset.credits.filter((c) => c.gtLedgerId === null);
    expect(unclaimed.length).toBeGreaterThan(0);
    for (const credit of unclaimed) {
      expect(credit.gtDefect, credit.id).toBe("OUR_LEDGER_ERROR");
    }
  });

  it("CLEAN rows match to within a rupee on every dimension", () => {
    for (const row of rowsWith("CLEAN")) {
      const credit = creditsByLedger.get(row.id)?.[0];
      expect(credit, row.id).toBeDefined();
      expect(credit!.deducteePan, row.id).toBe(row.deducteePan);
      expect(credit!.deductorTan, row.id).toBe(row.deductorTanRaw);
      expect(credit!.quarter, row.id).toBe(row.quarter);
      const delta =
        credit!.tdsCreditedPaise > row.tdsExpectedPaise
          ? credit!.tdsCreditedPaise - row.tdsExpectedPaise
          : row.tdsExpectedPaise - credit!.tdsCreditedPaise;
      expect(delta <= 100n, row.id).toBe(true);
    }
  });
});

describe("revised Q3 statement", () => {
  it("is a version-2 restatement of quarter 3 only", () => {
    expect(dataset.revisedQ3Credits.length).toBeGreaterThan(0);
    for (const credit of dataset.revisedQ3Credits) {
      expect(credit.version, credit.id).toBe(2);
      expect(credit.quarter, credit.id).toBe(3);
    }
  });

  it("has ids that cannot collide with the original statement", () => {
    const originals = new Set(dataset.credits.map((c) => c.id));
    for (const credit of dataset.revisedQ3Credits) {
      expect(originals.has(credit.id), credit.id).toBe(false);
    }
  });

  it("corrects the hero cases that are meant to be corrected", () => {
    for (const hero of HERO_CASES) {
      if (!hero.correctedInRevisedQ3) continue;
      const row = dataset.ledger.find((l) => l.id === hero.ledgerId);
      const revised = dataset.revisedQ3Credits.filter(
        (c) => c.gtLedgerId === hero.ledgerId,
      );
      expect(revised.length, hero.key).toBe(1);
      expect(revised[0]?.deducteePan, hero.key).toBe(dataset.ourPan);
      expect(revised[0]?.tdsCreditedPaise, hero.key).toBe(row?.tdsExpectedPaise);
      expect(revised[0]?.filingStatus, hero.key).toBe("F");
    }
  });

  it("leaves the quarter-shift hero case uncorrected", () => {
    const hero = HERO_CASES.find((h) => !h.correctedInRevisedQ3);
    expect(hero).toBeDefined();
    const revised = dataset.revisedQ3Credits.filter(
      (c) => c.gtLedgerId === hero?.ledgerId,
    );
    // Its credit is in Q4, so a Q3 restatement cannot contain it.
    expect(revised).toHaveLength(0);
  });

  it("adds a credit row for previously unfiled Q3 claims", () => {
    const notFiledQ3 = dataset.ledger.filter(
      (l) => l.quarter === 3 && l.gtDefect === "DEDUCTOR_NOT_FILED",
    );
    const nowPresent = notFiledQ3.filter((l) =>
      dataset.revisedQ3Credits.some((c) => c.gtLedgerId === l.id),
    );
    expect(nowPresent.length).toBeGreaterThan(0);
    // Only a share of deductors act in round one — a full fix would be fiction.
    expect(nowPresent.length).toBeLessThan(notFiledQ3.length);
  });

  it("withdraws one row of each corrected duplicate", () => {
    const duplicatesQ3 = dataset.ledger.filter(
      (l) => l.quarter === 3 && l.gtDefect === "DEDUCTOR_DOUBLE_REPORTED",
    );
    const corrected = duplicatesQ3.filter(
      (l) => dataset.revisedQ3Credits.filter((c) => c.gtLedgerId === l.id).length === 1,
    );
    expect(corrected.length).toBeGreaterThan(0);
  });

  it("does not pre-mark anything as recovered", () => {
    // Recovery is derived in Phase 7 by re-reconciling, never seeded.
    const serialised = JSON.stringify(
      dataset.revisedQ3Credits.map((c) => ({ ...c, tdsCreditedPaise: String(c.tdsCreditedPaise), grossReportedPaise: String(c.grossReportedPaise) })),
    );
    expect(serialised).not.toContain("RECOVERED");
  });
});
