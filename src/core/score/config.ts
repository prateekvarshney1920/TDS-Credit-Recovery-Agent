/**
 * Every constant the recovery scorer uses, in one auditable place — the same
 * convention as `src/core/match/config.ts`.
 *
 * IMPORTANT: the base rates below are *informed priors for a prototype*, not
 * measured statistics. They are not derived from Razorpay data, from any real
 * company's recovery history, or from any published study. They exist so the
 * queue ranks sensibly and so the ordering is explainable; the honest production
 * path is to fit them on actual closed cases, which is exactly what this
 * system's own audit trail would eventually provide.
 */

import type { RootCause } from "@/core/domain";

// ─── Recovery probability ────────────────────────────────────────────────────

/**
 * Prior likelihood that a deductor fixes this class of problem when asked.
 *
 * Ordered by how little the deductor has to do: a timing difference usually
 * resolves itself in the next statement, a one-character PAN correction is a
 * single row in a correction statement, and filing a return that was never
 * filed at all is the heaviest ask. Challan problems sit lowest because they
 * involve TRACES rather than just the deductor's own filing.
 */
export const RECOVERY_BASE_RATE: Readonly<Record<RootCause, number>> = {
  QUARTER_SHIFT_TIMING: 0.9,
  DEDUCTOR_WRONG_PAN: 0.78,
  SHORT_AMOUNT_REPORTED: 0.72,
  DEDUCTOR_WRONG_TAN: 0.7,
  RATE_APPLIED_INCORRECTLY: 0.68,
  DEDUCTOR_NOT_FILED: 0.62,
  CHALLAN_UNMATCHED_AT_TRACES: 0.55,
  // Nothing to recover from a deductor: the fix is in our own books.
  DEDUCTOR_DOUBLE_REPORTED: 0.03,
  DUPLICATE_LEDGER_ENTRY: 0.03,
  OUR_LEDGER_ERROR: 0.03,
  UNKNOWN: 0.35,
};

/** Multiplicative adjusters. Applied in this order, then clamped. */
export const PROBABILITY_ADJUSTERS = {
  /** A deductor who has corrected before is likelier to correct again. */
  priorCorrectionRate: { floor: 0.7, span: 0.6 },
  /** How promptly they reply at all. */
  responsiveness: { fast: 1.08, normal: 1.0, slow: 0.88 },
  responsivenessDaysFast: 7,
  responsivenessDaysNormal: 21,
  /** Larger organisations have a compliance function to escalate into. */
  segment: { ENTERPRISE: 1.08, MID: 1.0, SMB: 0.92 },
  /** Stale cases go cold: people move on and records get archived. */
  age: [
    [90, 1.05],
    [365, 0.92],
    [540, 0.8],
  ] as ReadonlyArray<readonly [number, number]>,
  ageBeyond: 0.65,
  /** Past the practical deadline there is far less reason for anyone to act. */
  windowClosed: 0.4,
  /** Weak deterministic evidence means a weaker case to put to the deductor. */
  evidenceConfidence: { floor: 0.75, span: 0.25 },
} as const;

export const PROBABILITY_CLAMP = { min: 0.02, max: 0.95 } as const;

// ─── Priority score ─────────────────────────────────────────────────────────

/**
 * Integer point budgets, summing to 100. The breakdown is the product: each
 * factor's points are rounded independently and the total is their sum, so a
 * displayed breakdown always adds up to the displayed score exactly.
 *
 * Weighting rationale — money first, then whether we can actually get it:
 *  35  financial impact     the only factor a finance team is measured on
 *  25  recovery probability a large amount we will never recover is not work
 *  15  evidence confidence  a weak case wastes a deductor conversation
 *  15  urgency              ageing and the correction deadline
 *  10  effort               tie-breaker; never lets easy-but-trivial win
 */
export const PRIORITY_POINTS = {
  financialImpact: 35,
  recoveryProbability: 25,
  evidenceConfidence: 15,
  urgency: 15,
  effort: 10,
} as const;

/** Log-scale bounds for financial impact, in paise. */
export const IMPACT_SCALE = {
  minPaise: 1_00_000n, // Rs 1,000 — below this the amount barely matters
  maxPaise: 500_00_000n, // Rs 5,00,000 — at or above this, full marks
} as const;

/**
 * Ageing urgency by days since the payment. Older is more urgent: the credit has
 * been unusable for longer and the trail is going cold.
 */
export const AGE_URGENCY = [
  [270, 1],
  [180, 0.8],
  [90, 0.55],
  [30, 0.3],
] as ReadonlyArray<readonly [number, number]>;
export const AGE_URGENCY_FLOOR = 0.15;

/** Deadline urgency by days remaining before the practical correction cut-off. */
export const WINDOW_URGENCY = [
  [45, 1],
  [90, 0.8],
  [180, 0.55],
  [365, 0.3],
] as ReadonlyArray<readonly [number, number]>;
export const WINDOW_URGENCY_FLOOR = 0.15;
/** Already past the cut-off: still worth doing, but no longer time-critical. */
export const WINDOW_CLOSED_URGENCY = 0.1;

/**
 * Effort, expressed as ease (1 = trivial). Keyed by the remedy we would ask for,
 * because that is what determines the work.
 */
export const EFFORT_BY_ACTION: Readonly<Record<string, number>> = {
  VERIFY_NEXT_TAX_STATEMENT: 1,
  INTERNAL_LEDGER_CORRECTION: 0.95,
  FILE_CORRECTION_STATEMENT_PAN: 0.9,
  FILE_CORRECTION_STATEMENT_TAN: 0.85,
  FILE_CORRECTION_STATEMENT_PERIOD: 0.85,
  REQUEST_SHORT_AMOUNT_CORRECTION: 0.8,
  RESOLVE_CHALLAN_AT_TRACES: 0.6,
  FILE_MISSING_TDS_RETURN: 0.5,
  MANUAL_REVIEW: 0.3,
  NO_ACTION: 1,
};

export const EFFORT_ADJUSTERS = {
  /** Several open cases with one deductor share a single conversation. */
  batchableFrom: 3,
  batchableBonus: 1.05,
  /** No usable contact means someone has to go and find one. */
  noContactPenalty: 0.9,
  clamp: { min: 0.1, max: 1 },
} as const;

/**
 * The practical deadline for getting a credit reflected against an assessment
 * year, modelled as 31 December of the AY's first calendar year — the belated
 * and revised return cut-off. A correction filed after that cannot be used for
 * the year the credit belongs to.
 *
 * This is a simplification of a genuinely complicated statutory position, chosen
 * so urgency is deterministic and explainable. It is not tax advice.
 */
export const CORRECTION_WINDOW_CLOSE_MONTH = 12;
export const CORRECTION_WINDOW_CLOSE_DAY = 31;
