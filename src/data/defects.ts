/**
 * Defect kinds the generator can inject, and the approved mix.
 *
 * A defect kind describes what is *done to the data*. `gtDefect` records the
 * root cause that follows from it. The two are related but not identical: both
 * CLEAN and CLEAN_ROUNDING are ground-truth CLEAN, because a sub-rupee rounding
 * difference is not a defect.
 */

import type { GroundTruthDefect } from "@/core/domain";

export const DEFECT_KINDS = [
  "CLEAN",
  "CLEAN_ROUNDING",
  "NOT_FILED",
  "SHORT_REPORTED",
  "WRONG_RATE",
  "QUARTER_SHIFT",
  "WRONG_PAN",
  "SISTER_TAN",
  "DUPLICATE",
  "CHALLAN_UNMATCHED",
  /** Credit-only: a 26AS row we never booked. Has no ledger row by definition. */
  "UNCLAIMED",
] as const;

export type DefectKind = (typeof DEFECT_KINDS)[number];

export const GROUND_TRUTH_FOR_DEFECT: Readonly<
  Record<DefectKind, GroundTruthDefect>
> = {
  CLEAN: "CLEAN",
  CLEAN_ROUNDING: "CLEAN",
  NOT_FILED: "DEDUCTOR_NOT_FILED",
  SHORT_REPORTED: "SHORT_AMOUNT_REPORTED",
  WRONG_RATE: "RATE_APPLIED_INCORRECTLY",
  QUARTER_SHIFT: "QUARTER_SHIFT_TIMING",
  WRONG_PAN: "DEDUCTOR_WRONG_PAN",
  SISTER_TAN: "DEDUCTOR_WRONG_TAN",
  DUPLICATE: "DEDUCTOR_DOUBLE_REPORTED",
  CHALLAN_UNMATCHED: "CHALLAN_UNMATCHED_AT_TRACES",
  UNCLAIMED: "OUR_LEDGER_ERROR",
};

/**
 * The approved defect mix, as percentages of the claim universe.
 *
 * These eight are ledger-side: each produces one ledger row. They sum to 98.
 * The remaining 2% is UNCLAIMED, which by definition has no ledger row, so it is
 * emitted as an equivalent count of extra credit-only rows rather than as a
 * share of the ledger.
 */
export const LEDGER_DEFECT_MIX: ReadonlyArray<readonly [DefectKind, number]> = [
  ["CLEAN", 68],
  ["NOT_FILED", 9],
  ["SHORT_REPORTED", 6],
  ["QUARTER_SHIFT", 5],
  ["WRONG_PAN", 4],
  ["SISTER_TAN", 3],
  ["DUPLICATE", 2],
  ["CHALLAN_UNMATCHED", 1],
];

/** UNCLAIMED share, expressed against the ledger row count. */
export const UNCLAIMED_SHARE_PERCENT = 2;

/**
 * Sub-splits applied after allocation, so the top-level mix above stays intact:
 *  - a slice of CLEAN rows differ by under a rupee (exercises L2 tolerance)
 *  - a slice of SHORT_REPORTED rows are short *because* a lower section rate was
 *    applied, which is a different root cause and a different remedy
 */
export const CLEAN_ROUNDING_SHARE = 0.04;
export const WRONG_RATE_SHARE_OF_SHORT = 0.4;

/** Defects a deductor can fix by filing a correction statement for the quarter. */
export const DEDUCTOR_CORRECTABLE: readonly DefectKind[] = [
  "NOT_FILED",
  "SHORT_REPORTED",
  "WRONG_RATE",
  "WRONG_PAN",
  "SISTER_TAN",
  "CHALLAN_UNMATCHED",
  "DUPLICATE",
];

/**
 * Largest-remainder allocation. Deterministic: ties break by declaration order,
 * and the counts always sum exactly to `total`.
 */
export function allocateCounts(
  total: number,
  weights: ReadonlyArray<readonly [DefectKind, number]>,
): Map<DefectKind, number> {
  const weightTotal = weights.reduce((sum, [, w]) => sum + w, 0);
  const counts = new Map<DefectKind, number>();
  const remainders: Array<{ kind: DefectKind; remainder: number; order: number }> = [];

  let assigned = 0;
  weights.forEach(([kind, weight], order) => {
    const exact = (total * weight) / weightTotal;
    const floor = Math.floor(exact);
    counts.set(kind, floor);
    assigned += floor;
    remainders.push({ kind, remainder: exact - floor, order });
  });

  remainders.sort((a, b) =>
    b.remainder === a.remainder ? a.order - b.order : b.remainder - a.remainder,
  );

  let leftover = total - assigned;
  for (const entry of remainders) {
    if (leftover <= 0) break;
    counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
    leftover -= 1;
  }

  return counts;
}
