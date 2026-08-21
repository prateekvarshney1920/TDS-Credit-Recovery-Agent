/**
 * Outcome and root-cause classification.
 *
 * Both are decided by explicit, ordered rules over the evidence — never by code
 * order, and never by the outcome's name resembling a cause. `PAN_MISMATCH` does
 * not imply `DEDUCTOR_WRONG_PAN` unless the evidence actually supports it.
 */

import { type MatchOutcome, type RootCause, SECTION_RATE_BPS } from "@/core/domain";
import { tdsAtBps } from "@/core/money";
import { TDS_TOLERANCE_PAISE } from "@/core/match/config";
import type {
  EngineCreditRow,
  EngineLedgerRow,
  Evidence,
  EvidenceSignal,
} from "@/core/match/types";

function find(evidence: Evidence, field: EvidenceSignal["field"]): EvidenceSignal | undefined {
  return evidence.signals.find((s) => s.field === field);
}

/**
 * OUTCOME PRECEDENCE — first matching rule wins.
 *
 *  1. DUPLICATE_CREDIT     more than one credit row reports this claim
 *  2. PAN_MISMATCH         the credit is filed against the wrong deductee
 *  3. TAN_MISMATCH         the wrong deductor entity filed it
 *  4. PERIOD_MISMATCH      right money, wrong quarter or assessment year
 *  5. CHALLAN_UNMATCHED    right in every respect but not yet usable
 *  6. PARTIAL_CREDIT       credited < expected, beyond rounding tolerance
 *  7. AMOUNT_MISMATCH      credited > expected, beyond rounding tolerance
 *  8. MATCHED              nothing left to report
 *
 * Identity comes before period, and period before amount, because they block the
 * credit in that order: a credit filed against another PAN is unusable no matter
 * how right the amount is, so that is the fact the finance team must act on.
 */
export function classifyLinkedOutcome(input: {
  evidence: Evidence;
  duplicateCount: number;
  expectedPaise: bigint;
  creditedPaise: bigint;
}): MatchOutcome {
  const { evidence, duplicateCount, expectedPaise, creditedPaise } = input;

  if (duplicateCount > 0) return "DUPLICATE_CREDIT";

  const pan = find(evidence, "pan");
  if (pan && pan.result === "near_miss") return "PAN_MISMATCH";

  const tan = find(evidence, "tan");
  if (tan && tan.result === "different") return "TAN_MISMATCH";

  const period = find(evidence, "period");
  if (period && (period.result === "adjacent" || period.result === "wrong_year")) {
    return "PERIOD_MISMATCH";
  }

  const filing = find(evidence, "filingStatus");
  if (filing && filing.result === "unusable") return "CHALLAN_UNMATCHED";

  const delta = expectedPaise > creditedPaise ? expectedPaise - creditedPaise : creditedPaise - expectedPaise;
  if (delta > TDS_TOLERANCE_PAISE) {
    return creditedPaise < expectedPaise ? "PARTIAL_CREDIT" : "AMOUNT_MISMATCH";
  }

  return "MATCHED";
}

/**
 * ROOT-CAUSE PRECEDENCE — first matching rule wins.
 *
 *  1. duplicate reporting      DEDUCTOR_DOUBLE_REPORTED
 *  2. unclaimed credit         OUR_LEDGER_ERROR
 *  3. filing status unusable   CHALLAN_UNMATCHED_AT_TRACES
 *  4. nothing filed            DUPLICATE_LEDGER_ENTRY if a sibling claim matched,
 *                              otherwise DEDUCTOR_NOT_FILED
 *  5. identity mismatch        DEDUCTOR_WRONG_PAN / DEDUCTOR_WRONG_TAN, but only
 *                              when the amount corroborates it
 *  6. period mismatch          QUARTER_SHIFT_TIMING
 *  7. shortfall                RATE_APPLIED_INCORRECTLY when the gross agrees and
 *                              the credited amount equals another section's rate,
 *                              otherwise SHORT_AMOUNT_REPORTED
 *  8. excess                   OUR_LEDGER_ERROR
 *  9. anything else            UNKNOWN
 */
export interface RootCauseInput {
  outcome: MatchOutcome;
  evidence: Evidence;
  ledger: EngineLedgerRow;
  credit: EngineCreditRow | null;
  duplicateCount: number;
  /** True when another ledger row with the same claim signature did match. */
  hasMatchedSiblingClaim: boolean;
}

export function classifyRootCause(input: RootCauseInput): RootCause {
  const { outcome, evidence, ledger, credit, hasMatchedSiblingClaim } = input;

  switch (outcome) {
    case "DUPLICATE_CREDIT":
      return "DEDUCTOR_DOUBLE_REPORTED";

    case "UNCLAIMED_CREDIT":
      return "OUR_LEDGER_ERROR";

    case "CHALLAN_UNMATCHED":
      return "CHALLAN_UNMATCHED_AT_TRACES";

    case "MISSING_CREDIT":
      // We booked the same invoice twice: one copy matched, this one has nothing
      // left to match. Nothing is recoverable from the deductor here.
      return hasMatchedSiblingClaim ? "DUPLICATE_LEDGER_ENTRY" : "DEDUCTOR_NOT_FILED";

    case "PAN_MISMATCH": {
      // A wrong PAN is only a deductor filing error if the money it carries is
      // the money we expected. If the amount also disagrees, the story is not
      // established and we say so instead of guessing.
      const tds = find(evidence, "tds");
      const amountCorroborates =
        tds?.result === "exact" || tds?.result === "within_tolerance";
      return amountCorroborates ? "DEDUCTOR_WRONG_PAN" : "UNKNOWN";
    }

    case "TAN_MISMATCH": {
      const name = find(evidence, "name");
      const nameCorroborates = name != null && name.score >= 0.85;
      return nameCorroborates ? "DEDUCTOR_WRONG_TAN" : "UNKNOWN";
    }

    case "PERIOD_MISMATCH":
      return "QUARTER_SHIFT_TIMING";

    case "PARTIAL_CREDIT": {
      if (credit && isAnotherSectionsRate(ledger, credit)) {
        return "RATE_APPLIED_INCORRECTLY";
      }
      return "SHORT_AMOUNT_REPORTED";
    }

    case "AMOUNT_MISMATCH":
      // The statement reports more than we booked, so our book is the thing
      // that is wrong. Claiming the excess is a risk, not a recovery.
      return "OUR_LEDGER_ERROR";

    case "MATCHED":
    case "UNRESOLVED":
    default:
      return "UNKNOWN";
  }
}

/**
 * True when the credited amount is exactly what a *different* section's rate
 * would have produced on the same gross.
 *
 * This is the evidence that separates "the deductor applied the wrong rate" from
 * "the deductor under-reported the payment": in the first case the gross agrees
 * exactly and only the rate is wrong.
 */
export function isAnotherSectionsRate(
  ledger: EngineLedgerRow,
  credit: EngineCreditRow,
): boolean {
  if (ledger.grossPaise !== credit.grossReportedPaise) return false;

  for (const bps of Object.values(SECTION_RATE_BPS)) {
    if (bps === ledger.tdsRateBps) continue;
    if (tdsAtBps(ledger.grossPaise, bps) === credit.tdsCreditedPaise) return true;
  }
  return false;
}

/**
 * Deterministic confidence for a result. Derived from evidence only — there is
 * no model here and no tuned constant beyond the level bands.
 *
 *  - a link is as confident as its evidence score, reduced when the runner-up
 *    was close (a thin margin is genuine uncertainty even when we accepted it)
 *  - MISSING_CREDIT is fully confident. By construction it is only reached when
 *    no candidate qualified, and every disqualification is a hard domain rule
 *    (wrong taxpayer, too distant, no transaction evidence) rather than a guess.
 *    The evidence still records how many rows were examined and rejected.
 *  - UNRESOLVED is zero by definition
 */
export function deterministicConfidence(input: {
  outcome: MatchOutcome;
  score: number;
  margin: number | null;
}): number {
  const { outcome, score, margin } = input;

  if (outcome === "UNRESOLVED") return 0;
  if (outcome === "MISSING_CREDIT") return 1;
  if (outcome === "UNCLAIMED_CREDIT") return 1;

  // A margin at the threshold costs a little confidence; a comfortable margin
  // costs nothing.
  const marginPenalty =
    margin === null || margin >= 0.25 ? 0 : (0.25 - margin) * 0.2;
  return Math.max(0, Math.round((score - marginPenalty) * 100) / 100);
}
