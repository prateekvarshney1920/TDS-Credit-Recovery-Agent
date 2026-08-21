/**
 * Recovery eligibility.
 *
 * A mismatch is not automatically something to chase a deductor about. This
 * module answers two separate questions before any priority is computed:
 *
 *   1. which queue does this case belong in?
 *   2. how much money is actually at stake?
 *
 * The second is not the arithmetic gap. For an identity mismatch the credited
 * amount equals the expected amount — the gap is zero — yet the *entire* credit
 * is unusable until the deductor corrects it. Scoring that case on its gap would
 * bury a Rs 4,26,000 problem at the bottom of the queue.
 */

import type { MatchOutcome, RootCause } from "@/core/domain";
import type { Evidence } from "@/core/match";

export const RECOVERY_TRACKS = [
  /** Money we can recover by getting the deductor to file a correction. */
  "DEDUCTOR_RECOVERY",
  /** Our books are wrong. Nothing to chase; fix it internally. */
  "INTERNAL_CORRECTION",
  /** Credit already sitting in 26AS that we never booked. Claim it, don't chase. */
  "CLAIM_OPPORTUNITY",
  /** The engine could not conclude. A person has to look. */
  "REVIEW_ONLY",
] as const;
export type RecoveryTrack = (typeof RECOVERY_TRACKS)[number];

export interface RecoveryEligibility {
  track: RecoveryTrack;
  /** True only for DEDUCTOR_RECOVERY — the deductor-chasing queue. */
  eligible: boolean;
  /**
   * TDS we currently cannot claim because of this case, in paise. Zero when
   * nothing is at stake (excess credit, an internal duplicate, a timing
   * difference inside the same assessment year).
   */
  recoverablePaise: bigint;
  /** One clause explaining the classification, safe to show a user. */
  reason: string;
}

const ZERO = 0n;

function periodResultOf(evidence: Evidence): string | undefined {
  return evidence.signals.find((s) => s.field === "period")?.result;
}

/**
 * Root causes where the deductor is the party who has to act. Matches the
 * approved taxonomy: everything else is our own bookkeeping or needs review.
 */
export const DEDUCTOR_ACTIONABLE_CAUSES: readonly RootCause[] = [
  "DEDUCTOR_NOT_FILED",
  "DEDUCTOR_WRONG_PAN",
  "DEDUCTOR_WRONG_TAN",
  "SHORT_AMOUNT_REPORTED",
  "RATE_APPLIED_INCORRECTLY",
  "QUARTER_SHIFT_TIMING",
  "CHALLAN_UNMATCHED_AT_TRACES",
];

export function classifyEligibility(input: {
  outcome: MatchOutcome;
  rootCause: RootCause;
  expectedPaise: bigint;
  creditedPaise: bigint;
  gapPaise: bigint;
  evidence: Evidence;
}): RecoveryEligibility {
  const { outcome, rootCause, expectedPaise, gapPaise, evidence } = input;

  switch (outcome) {
    // A credit sitting in 26AS that our books never recorded. Real money, but
    // nobody needs chasing — we just have to book and claim it.
    case "UNCLAIMED_CREDIT":
      return {
        track: "CLAIM_OPPORTUNITY",
        eligible: false,
        recoverablePaise: ZERO,
        reason:
          "credit is already reported against our PAN and only needs booking on our side",
      };

    // Excess credit. Claiming it would be the risk, not the recovery.
    case "AMOUNT_MISMATCH":
      return {
        track: "INTERNAL_CORRECTION",
        eligible: false,
        recoverablePaise: ZERO,
        reason:
          "the statement reports more tax than we booked — our entry is understated, and the excess is not ours to claim",
      };

    // One claim reported twice. Nothing extra is owed to us.
    case "DUPLICATE_CREDIT":
      return {
        track: "INTERNAL_CORRECTION",
        eligible: false,
        recoverablePaise: ZERO,
        reason:
          "the same claim appears more than once in the statement — excess credit to be excluded, not recovered",
      };

    case "UNRESOLVED":
      return {
        track: "REVIEW_ONLY",
        eligible: false,
        recoverablePaise: ZERO,
        reason: "no candidate could be linked safely, so the amount at stake is not yet established",
      };

    default:
      break;
  }

  // We booked the same invoice twice; the unmatched copy is our error.
  if (rootCause === "DUPLICATE_LEDGER_ENTRY" || rootCause === "OUR_LEDGER_ERROR") {
    return {
      track: "INTERNAL_CORRECTION",
      eligible: false,
      recoverablePaise: ZERO,
      reason: "the discrepancy originates in our own ledger, so there is nothing to recover from the deductor",
    };
  }

  if (!DEDUCTOR_ACTIONABLE_CAUSES.includes(rootCause)) {
    return {
      track: "REVIEW_ONLY",
      eligible: false,
      recoverablePaise: ZERO,
      reason: "the root cause is not established well enough to put to a deductor",
    };
  }

  // ── Deductor-actionable. How much is actually unusable? ──────────────────
  switch (outcome) {
    case "MISSING_CREDIT":
      return {
        track: "DEDUCTOR_RECOVERY",
        eligible: true,
        recoverablePaise: expectedPaise > ZERO ? expectedPaise : ZERO,
        reason: "no credit exists for this deduction, so the whole amount is unclaimable",
      };

    case "PARTIAL_CREDIT":
      return {
        track: "DEDUCTOR_RECOVERY",
        eligible: true,
        recoverablePaise: gapPaise > ZERO ? gapPaise : ZERO,
        reason: "the shortfall between what was deducted and what was reported",
      };

    // Identity is wrong, so the money is present but not ours to use. The gap is
    // zero and the amount at stake is the entire credit.
    case "PAN_MISMATCH":
      return {
        track: "DEDUCTOR_RECOVERY",
        eligible: true,
        recoverablePaise: expectedPaise,
        reason: "the credit exists but is filed against a different PAN, so none of it is currently claimable by us",
      };

    case "TAN_MISMATCH":
      return {
        track: "DEDUCTOR_RECOVERY",
        eligible: true,
        recoverablePaise: expectedPaise,
        reason: "the credit was filed by a different entity of the deductor group, so it does not reconcile to us",
      };

    case "CHALLAN_UNMATCHED":
      return {
        track: "DEDUCTOR_RECOVERY",
        eligible: true,
        recoverablePaise: expectedPaise,
        reason: "the credit is reported but its challan is unmatched at TRACES, so it cannot yet be claimed",
      };

    case "PERIOD_MISMATCH": {
      // A shift inside the same assessment year is a reconciliation nuisance,
      // not a loss: the credit still counts for the year it belongs to. A shift
      // across assessment years is a real problem.
      const crossYear = periodResultOf(evidence) === "wrong_year";
      return {
        track: "DEDUCTOR_RECOVERY",
        eligible: true,
        recoverablePaise: crossYear ? expectedPaise : ZERO,
        reason: crossYear
          ? "the credit was filed against the wrong assessment year and cannot be claimed for this one"
          : "the credit was filed one quarter out but still falls in the correct assessment year, so no amount is at risk",
      };
    }

    default:
      return {
        track: "REVIEW_ONLY",
        eligible: false,
        recoverablePaise: ZERO,
        reason: "outcome does not map to a recovery track",
      };
  }
}
