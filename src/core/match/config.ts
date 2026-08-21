/**
 * Every threshold the matcher uses, in one place, with the reasoning.
 *
 * These are deliberately visible and tunable. Nothing in the engine hard-codes a
 * number that is not declared here, so a reviewer can audit the whole risk
 * posture of the matcher by reading one file.
 *
 * The bias throughout is precision over coverage: a wrong link is a false
 * financial claim, whereas an unresolved case is just work for a human.
 */

/** Signal weights. Sum to exactly 1.0, so a perfect match scores 1.0. */
export const SIGNAL_WEIGHTS = {
  /** Deductor identity. The strongest single signal in Form 26AS. */
  tan: 0.24,
  /** Deductee identity — is this credit even ours. */
  pan: 0.18,
  /** The TDS amount itself. */
  tds: 0.22,
  /**
   * Transaction date. Carries real weight because it is the only signal that
   * distinguishes *which* invoice a credit belongs to: a deductor files many
   * rows against us in a quarter, and identity plus a roughly similar amount
   * cannot separate them. For a genuine link the statement's transaction date is
   * the date we recorded the payment.
   */
  date: 0.16,
  /** Gross amount. Separates "under-reported the payment" from "wrong rate". */
  gross: 0.08,
  /** Quarter and assessment year together. */
  period: 0.08,
  /** Section. Weak on its own — deductors miscode sections routinely. */
  section: 0.04,
} as const;

/**
 * Rounding tolerance. TDS is deducted in whole rupees, and deductors round
 * differently, so a sub-rupee difference is an artefact and not a shortfall.
 */
export const TDS_TOLERANCE_PAISE = 100n;

/**
 * Minimum score for a link to be considered at all. Below this the candidate is
 * discarded and the ledger row is treated as having no viable match.
 *
 * Calibrated deliberately ABOVE the identity-only ceiling. An exact TAN plus an
 * exact PAN is worth 0.50, and a deductor files many rows against us in a year —
 * so identity tells us *who*, never *which invoice*. If the floor sat at or below
 * 0.50 + one weak signal, a credit could link to the wrong invoice of the right
 * deductor, which is precisely the false financial claim this engine exists to
 * avoid.
 *
 * The weakest legitimate defect shape still clears it comfortably: an
 * under-reported payment scores ~0.72, a wrong applied rate ~0.75, a sister-TAN
 * filing ~0.82.
 */
export const MIN_LINK_SCORE = 0.66;

/**
 * Required gap between the best and second-best candidate. Inside this margin
 * the engine refuses to choose and returns UNRESOLVED.
 *
 * 0.10 on a 0..1 scale means one whole weak signal has to separate the top two.
 * Guessing between two candidates that close is how a reconciliation tool ends
 * up claiming somebody else's Rs 4 lakh.
 */
export const MIN_MARGIN = 0.1;

/**
 * A PAN differing from ours by at most this many character positions is treated
 * as a probable typo by the deductor. Beyond it, the credit belongs to a
 * different taxpayer and the candidate is vetoed outright.
 *
 * Two is the honest ceiling: at three or more differences the "near miss"
 * reading stops being more likely than "this is not our money".
 */
export const MAX_PAN_NEAR_MISS = 2;

/**
 * Name similarity required to accept that two differently-TAN'd rows are the
 * same deductor. Used only to rescue a TAN mismatch — never to override a TAN
 * that already agrees.
 */
export const MIN_NAME_SIMILARITY = 0.85;

/**
 * Largest plausible filing-period displacement, in quarters. TDS returns are
 * quarterly, so a one-quarter lag is an ordinary late filing. Two or more is not
 * a lag, it is a different transaction, and the candidate is vetoed.
 */
export const MAX_QUARTER_DISTANCE = 1;

/** Match-level bands, applied to the final score. */
export const LEVEL_THRESHOLDS = {
  /** Every signal exact. */
  L1_EXACT: 1,
  L2_STRONG: 0.9,
  L3_TOLERANT: 0.7,
  /** Anything from MIN_LINK_SCORE up to L3. */
  L4_FUZZY: MIN_LINK_SCORE,
} as const;

/** Partial credit awarded to a near-miss PAN, by character distance. */
export const PAN_NEAR_MISS_SCORE: Readonly<Record<number, number>> = {
  0: 1,
  1: 0.55,
  2: 0.35,
};

/** Awarded when the TAN disagrees but the deductor name clearly matches. */
export const TAN_VIA_NAME_SCORE = 0.35;

/**
 * Transaction-date scoring by absolute day difference. A deductor booking the
 * same payment reports the same date; a few days' drift is ordinary bookkeeping;
 * a month or more apart is a different transaction.
 */
export const DATE_PROXIMITY_SCORES: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [7, 0.7],
  [31, 0.3],
];

/** Period scoring: exact, one quarter out, or same quarter in the wrong AY. */
export const PERIOD_SCORES = {
  exact: 1,
  adjacentQuarter: 0.5,
  wrongAssessmentYear: 0.4,
} as const;
