/**
 * Deterministic recovery scoring.
 *
 * Three questions, answered in order and each explainable on its own:
 *
 *   1. eligibility   which queue, and how much money is actually at stake
 *   2. probability   an ESTIMATE of whether the deductor will fix it
 *   3. priority      a 0-100 score whose factor breakdown sums exactly
 *
 * No model, no AI, no ground truth, no floating-point money. Every number is
 * derived from data already in the project, and the whole computation is a pure
 * function of (case, ledger row, deductor, reference date).
 *
 * The probability is labelled ESTIMATED throughout. It is an informed prior for
 * a prototype, not a measured statistic — see `config.ts`.
 */

import {
  type RecoveryAction,
  type RootCause,
  type DeductorSegment,
} from "@/core/domain";
import { daysBetween, utcDate } from "@/core/calendar";
import type { EngineLedgerRow, Evidence } from "@/core/match";
import type { ReconciledCase, ReconciliationResult } from "@/core/reconcile";
import {
  AGE_URGENCY,
  AGE_URGENCY_FLOOR,
  CORRECTION_WINDOW_CLOSE_DAY,
  CORRECTION_WINDOW_CLOSE_MONTH,
  EFFORT_ADJUSTERS,
  EFFORT_BY_ACTION,
  IMPACT_SCALE,
  PRIORITY_POINTS,
  PROBABILITY_ADJUSTERS,
  PROBABILITY_CLAMP,
  RECOVERY_BASE_RATE,
  WINDOW_CLOSED_URGENCY,
  WINDOW_URGENCY,
  WINDOW_URGENCY_FLOOR,
} from "@/core/score/config";
import {
  classifyEligibility,
  type RecoveryEligibility,
} from "@/core/score/eligibility";

export * from "@/core/score/config";
export * from "@/core/score/eligibility";

// ─── Output shapes ───────────────────────────────────────────────────────────

export interface ScoreFactor {
  name: string;
  /** Multiplier or normalised input, 0..1 unless noted. */
  value: number;
  /** Plain-English reason, safe to show a user verbatim. */
  detail: string;
}

export interface RecoveryProbabilityEstimate {
  /** ESTIMATED probability the deductor corrects this, 0..1. Not a measurement. */
  probability: number;
  /** How much weight to put on the estimate itself, 0..1. */
  confidence: number;
  factors: ScoreFactor[];
  explanation: string;
}

export interface PriorityBreakdown {
  financialImpact: number;
  recoveryProbability: number;
  evidenceConfidence: number;
  urgency: number;
  effort: number;
}

export interface PriorityScore {
  /** 0..100. Always exactly the sum of `factors`. */
  total: number;
  factors: PriorityBreakdown;
  /** One line per factor, in the order they contribute. */
  explanation: string[];
}

export interface CaseScore {
  caseId: string;
  eligibility: RecoveryEligibility;
  probability: RecoveryProbabilityEstimate;
  priority: PriorityScore;
  recommendedAction: RecoveryAction;
  /** Days between the payment and the reference date. */
  ageDays: number;
  /** Days until the practical correction cut-off; negative once it has passed. */
  daysToCorrectionWindow: number;
}

/** The deductor attributes scoring uses. A subset of the Deductor model. */
export interface ScoringDeductor {
  id: string;
  segment: DeductorSegment | string;
  priorCorrectionRate: number;
  avgResponseDays: number;
  contactEmail: string;
}

export interface ScoreContext {
  /**
   * The date the run is evaluated as of. Supplied by the caller so scoring stays
   * a pure function — nothing here reads the clock.
   */
  asOf: Date;
  deductorsById: Map<string, ScoringDeductor>;
  ledgerById: Map<string, EngineLedgerRow>;
  /** Open deductor-recovery cases per deductor, for the batching effort bonus. */
  openCasesByDeductor: Map<string, number>;
}

// ─── Recommended action ─────────────────────────────────────────────────────

/**
 * Root cause to remedy. The closed action set was fixed in Phase 1; this is the
 * mapping Phase 1 deferred to here.
 */
export function recommendedActionFor(
  rootCause: RootCause,
  evidence: Evidence,
): RecoveryAction {
  switch (rootCause) {
    case "DEDUCTOR_NOT_FILED":
      return "FILE_MISSING_TDS_RETURN";
    case "DEDUCTOR_WRONG_PAN":
      return "FILE_CORRECTION_STATEMENT_PAN";
    case "DEDUCTOR_WRONG_TAN":
      return "FILE_CORRECTION_STATEMENT_TAN";
    case "SHORT_AMOUNT_REPORTED":
    case "RATE_APPLIED_INCORRECTLY":
      return "REQUEST_SHORT_AMOUNT_CORRECTION";
    case "QUARTER_SHIFT_TIMING": {
      // Wrong assessment year needs a correction. Wrong quarter inside the right
      // year resolves itself: confirm it in the next statement.
      const crossYear =
        evidence.signals.find((s) => s.field === "period")?.result === "wrong_year";
      return crossYear ? "FILE_CORRECTION_STATEMENT_PERIOD" : "VERIFY_NEXT_TAX_STATEMENT";
    }
    case "CHALLAN_UNMATCHED_AT_TRACES":
      return "RESOLVE_CHALLAN_AT_TRACES";
    case "DEDUCTOR_DOUBLE_REPORTED":
    case "DUPLICATE_LEDGER_ENTRY":
    case "OUR_LEDGER_ERROR":
      return "INTERNAL_LEDGER_CORRECTION";
    case "UNKNOWN":
    default:
      return "MANUAL_REVIEW";
  }
}

// ─── Periods ────────────────────────────────────────────────────────────────

/** 31 December of the assessment year's first calendar year. See config. */
export function correctionWindowClose(fy: string): Date {
  const assessmentYearStart = Number(fy.slice(0, 4)) + 1;
  return utcDate(
    assessmentYearStart,
    CORRECTION_WINDOW_CLOSE_MONTH,
    CORRECTION_WINDOW_CLOSE_DAY,
  );
}

function band(
  table: ReadonlyArray<readonly [number, number]>,
  value: number,
  floor: number,
  atLeast: boolean,
): number {
  for (const [threshold, score] of table) {
    if (atLeast ? value >= threshold : value <= threshold) return score;
  }
  return floor;
}

// ─── Recovery probability ───────────────────────────────────────────────────

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const round2 = (value: number) => Math.round(value * 100) / 100;

export function estimateRecoveryProbability(input: {
  rootCause: RootCause;
  eligibility: RecoveryEligibility;
  evidenceConfidence: number;
  deductor: ScoringDeductor | null;
  ageDays: number;
  windowClosed: boolean;
}): RecoveryProbabilityEstimate {
  const { rootCause, eligibility, evidenceConfidence, deductor, ageDays, windowClosed } =
    input;

  const base = RECOVERY_BASE_RATE[rootCause];
  const factors: ScoreFactor[] = [
    {
      name: "rootCauseBaseRate",
      value: base,
      detail: `${rootCause} is corrected in an estimated ${Math.round(base * 100)}% of cases`,
    },
  ];
  let probability = base;

  // Nothing to recover from a deductor: report the base rate and stop, rather
  // than dressing up a non-recovery with adjusters.
  if (!eligibility.eligible) {
    const floor = clamp(base, PROBABILITY_CLAMP.min, PROBABILITY_CLAMP.max);
    return {
      probability: round2(floor),
      confidence: round2(clamp(evidenceConfidence, 0, 1)),
      factors,
      explanation: `Not a deductor recovery: ${eligibility.reason}.`,
    };
  }

  if (deductor) {
    const a = PROBABILITY_ADJUSTERS;
    const correction =
      a.priorCorrectionRate.floor + a.priorCorrectionRate.span * clamp(deductor.priorCorrectionRate, 0, 1);
    probability *= correction;
    factors.push({
      name: "deductorCorrectionHistory",
      value: round2(correction),
      detail: `this deductor has corrected ${Math.round(deductor.priorCorrectionRate * 100)}% of past requests`,
    });

    const responsiveness =
      deductor.avgResponseDays <= a.responsivenessDaysFast
        ? a.responsiveness.fast
        : deductor.avgResponseDays <= a.responsivenessDaysNormal
          ? a.responsiveness.normal
          : a.responsiveness.slow;
    probability *= responsiveness;
    factors.push({
      name: "deductorResponsiveness",
      value: responsiveness,
      detail: `typically replies in about ${deductor.avgResponseDays} days`,
    });

    const segment =
      a.segment[deductor.segment as keyof typeof a.segment] ?? a.segment.MID;
    probability *= segment;
    factors.push({
      name: "deductorSegment",
      value: segment,
      detail: `${deductor.segment} deductor`,
    });
  }

  const ageMultiplier = band(
    PROBABILITY_ADJUSTERS.age,
    ageDays,
    PROBABILITY_ADJUSTERS.ageBeyond,
    false,
  );
  probability *= ageMultiplier;
  factors.push({
    name: "caseAge",
    value: ageMultiplier,
    detail: `outstanding for ${ageDays} days`,
  });

  if (windowClosed) {
    probability *= PROBABILITY_ADJUSTERS.windowClosed;
    factors.push({
      name: "correctionWindow",
      value: PROBABILITY_ADJUSTERS.windowClosed,
      detail: "the practical correction deadline for this assessment year has passed",
    });
  }

  const evidenceMultiplier =
    PROBABILITY_ADJUSTERS.evidenceConfidence.floor +
    PROBABILITY_ADJUSTERS.evidenceConfidence.span * clamp(evidenceConfidence, 0, 1);
  probability *= evidenceMultiplier;
  factors.push({
    name: "evidenceStrength",
    value: round2(evidenceMultiplier),
    detail: `deterministic match confidence ${evidenceConfidence.toFixed(2)}`,
  });

  const final = clamp(probability, PROBABILITY_CLAMP.min, PROBABILITY_CLAMP.max);

  return {
    probability: round2(final),
    // The estimate is only as trustworthy as the evidence behind the root cause.
    confidence: round2(clamp(0.5 + 0.5 * evidenceConfidence, 0, 1)),
    factors,
    explanation:
      `Estimated ${Math.round(final * 100)}% chance of recovery: ` +
      `${rootCause} starts at ${Math.round(base * 100)}%, adjusted for this deductor's history, ` +
      `the ${ageDays}-day age of the case${windowClosed ? ", a closed correction window" : ""} ` +
      `and evidence confidence ${evidenceConfidence.toFixed(2)}. Prototype estimate, not a measured rate.`,
  };
}

// ─── Priority ───────────────────────────────────────────────────────────────

/**
 * Log-scaled financial impact in 0..1. Log rather than linear because the step
 * from Rs 1,000 to Rs 10,000 matters far more to a work queue than the step from
 * Rs 40 lakh to Rs 50 lakh.
 */
export function financialImpactScore(recoverablePaise: bigint): number {
  if (recoverablePaise <= IMPACT_SCALE.minPaise) return 0;
  if (recoverablePaise >= IMPACT_SCALE.maxPaise) return 1;
  const min = Math.log10(Number(IMPACT_SCALE.minPaise));
  const max = Math.log10(Number(IMPACT_SCALE.maxPaise));
  return (Math.log10(Number(recoverablePaise)) - min) / (max - min);
}

export function urgencyScore(input: {
  ageDays: number;
  daysToWindow: number;
}): { value: number; detail: string } {
  const ageUrgency = band(AGE_URGENCY, input.ageDays, AGE_URGENCY_FLOOR, true);
  const windowUrgency =
    input.daysToWindow < 0
      ? WINDOW_CLOSED_URGENCY
      : band(WINDOW_URGENCY, input.daysToWindow, WINDOW_URGENCY_FLOOR, false);

  const value = Math.max(ageUrgency, windowUrgency);
  const detail =
    input.daysToWindow < 0
      ? `outstanding ${input.ageDays} days; the correction window closed ${-input.daysToWindow} days ago`
      : windowUrgency > ageUrgency
        ? `the correction window closes in ${input.daysToWindow} days`
        : `outstanding for ${input.ageDays} days`;

  return { value, detail };
}

export function effortScore(input: {
  action: RecoveryAction;
  openCasesForDeductor: number;
  hasContact: boolean;
}): { value: number; detail: string } {
  const base = EFFORT_BY_ACTION[input.action] ?? 0.5;
  let value = base;
  const notes: string[] = [];

  if (input.openCasesForDeductor >= EFFORT_ADJUSTERS.batchableFrom) {
    value *= EFFORT_ADJUSTERS.batchableBonus;
    notes.push(`${input.openCasesForDeductor} open cases with this deductor can be raised together`);
  }
  if (!input.hasContact) {
    value *= EFFORT_ADJUSTERS.noContactPenalty;
    notes.push("no verified contact on file");
  }

  return {
    value: clamp(value, EFFORT_ADJUSTERS.clamp.min, EFFORT_ADJUSTERS.clamp.max),
    detail: [input.action.toLowerCase().replace(/_/g, " "), ...notes].join("; "),
  };
}

/**
 * The 0-100 priority. Each factor's points are rounded independently and the
 * total is their sum, so a displayed breakdown always adds up to the displayed
 * score — there is no separately-computed total to disagree with it.
 */
export function computePriority(input: {
  recoverablePaise: bigint;
  probability: number;
  evidenceConfidence: number;
  urgency: { value: number; detail: string };
  effort: { value: number; detail: string };
}): PriorityScore {
  const impact = financialImpactScore(input.recoverablePaise);

  const factors: PriorityBreakdown = {
    financialImpact: Math.round(PRIORITY_POINTS.financialImpact * impact),
    recoveryProbability: Math.round(
      PRIORITY_POINTS.recoveryProbability * clamp(input.probability, 0, 1),
    ),
    evidenceConfidence: Math.round(
      PRIORITY_POINTS.evidenceConfidence * clamp(input.evidenceConfidence, 0, 1),
    ),
    urgency: Math.round(PRIORITY_POINTS.urgency * clamp(input.urgency.value, 0, 1)),
    effort: Math.round(PRIORITY_POINTS.effort * clamp(input.effort.value, 0, 1)),
  };

  const total =
    factors.financialImpact +
    factors.recoveryProbability +
    factors.evidenceConfidence +
    factors.urgency +
    factors.effort;

  return {
    total,
    factors,
    explanation: [
      `+${factors.financialImpact} recoverable amount`,
      `+${factors.recoveryProbability} estimated ${Math.round(input.probability * 100)}% recovery probability`,
      `+${factors.evidenceConfidence} evidence confidence ${input.evidenceConfidence.toFixed(2)}`,
      `+${factors.urgency} ${input.urgency.detail}`,
      `+${factors.effort} ${input.effort.detail}`,
    ],
  };
}

// ─── Entry points ───────────────────────────────────────────────────────────

export function scoreCase(reconciled: ReconciledCase, context: ScoreContext): CaseScore {
  const ledger = reconciled.ledgerId ? context.ledgerById.get(reconciled.ledgerId) : undefined;
  const deductor = reconciled.deductorId
    ? context.deductorsById.get(reconciled.deductorId) ?? null
    : null;

  const rootCause = reconciled.rootCause;
  const eligibility = classifyEligibility({
    outcome: reconciled.mismatchType,
    rootCause,
    expectedPaise: reconciled.expectedPaise,
    creditedPaise: reconciled.creditedPaise,
    gapPaise: reconciled.gapPaise,
    evidence: reconciled.evidence,
  });

  const ageDays = ledger ? Math.max(0, daysBetween(ledger.paymentDate, context.asOf)) : 0;
  const windowClose = ledger ? correctionWindowClose(ledger.fy) : null;
  const daysToCorrectionWindow = windowClose
    ? daysBetween(context.asOf, windowClose)
    : 0;

  const probability = estimateRecoveryProbability({
    rootCause,
    eligibility,
    evidenceConfidence: reconciled.matchConfidence,
    deductor,
    ageDays,
    windowClosed: daysToCorrectionWindow < 0,
  });

  const recommendedAction = recommendedActionFor(rootCause, reconciled.evidence);

  const priority = computePriority({
    recoverablePaise: eligibility.recoverablePaise,
    probability: probability.probability,
    evidenceConfidence: reconciled.matchConfidence,
    urgency: urgencyScore({ ageDays, daysToWindow: daysToCorrectionWindow }),
    effort: effortScore({
      action: recommendedAction,
      openCasesForDeductor: reconciled.deductorId
        ? context.openCasesByDeductor.get(reconciled.deductorId) ?? 1
        : 1,
      hasContact: Boolean(deductor?.contactEmail),
    }),
  });

  return {
    caseId: reconciled.id,
    eligibility,
    probability,
    priority,
    recommendedAction,
    ageDays,
    daysToCorrectionWindow,
  };
}

/**
 * Scores every case in a reconciliation. Two passes, because the effort factor
 * needs to know how many cases a deductor already has open.
 */
export function scoreCases(
  result: ReconciliationResult,
  input: {
    asOf: Date;
    deductors: readonly ScoringDeductor[];
    ledger: readonly EngineLedgerRow[];
  },
): Map<string, CaseScore> {
  const openCasesByDeductor = new Map<string, number>();
  for (const c of result.cases) {
    if (!c.deductorId) continue;
    openCasesByDeductor.set(
      c.deductorId,
      (openCasesByDeductor.get(c.deductorId) ?? 0) + 1,
    );
  }

  const context: ScoreContext = {
    asOf: input.asOf,
    deductorsById: new Map(input.deductors.map((d) => [d.id, d])),
    ledgerById: new Map(input.ledger.map((l) => [l.id, l])),
    openCasesByDeductor,
  };

  const scores = new Map<string, CaseScore>();
  for (const c of result.cases) scores.set(c.id, scoreCase(c, context));
  return scores;
}
