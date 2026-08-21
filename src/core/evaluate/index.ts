/**
 * Evaluation harness.
 *
 * THIS IS THE ONLY MODULE IN THE CODEBASE PERMITTED TO READ `gtDefect` AND
 * `gtLedgerId`. The reconciliation engine receives rows with those fields
 * physically absent (see `toEngineRows`), and `quarantine.test.ts` proves no
 * engine file even mentions them. Without that separation the accuracy number
 * below would be measuring nothing.
 *
 * Scoring runs over the claim universe: every ledger row, plus every credit row
 * that ground truth says has no ledger counterpart. Classes are the
 * GroundTruthDefect vocabulary, so "CLEAN" is a class the engine can get wrong
 * in both directions.
 */

import {
  GROUND_TRUTH_DEFECTS,
  type GroundTruthDefect,
  type LedgerEntry,
  type MatchOutcome,
  type TaxCreditEntry,
  characterDifference,
  isValidPan,
} from "@/core/domain";
import { sumPaise } from "@/core/money";
import { MAX_PAN_NEAR_MISS } from "@/core/match/config";
import type { ReconciliationResult } from "@/core/reconcile";

export interface ClassMetrics {
  label: GroundTruthDefect;
  support: number;
  predicted: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number;
  recall: number;
  f1: number;
}

export interface FalseMatch {
  ledgerId: string;
  creditId: string;
  /** The ledger row the credit actually belonged to, if any. */
  trueLedgerId: string | null;
  amountPaise: bigint;
  outcome: MatchOutcome;
}

export interface EvaluationReport {
  counts: {
    ledgerRows: number;
    creditRows: number;
    scoredClaims: number;
    matched: number;
    mismatched: number;
    unresolved: number;
    unclaimed: number;
    foreignCredits: number;
    cases: number;
  };
  outcomeCounts: Record<MatchOutcome, number>;
  classification: {
    perClass: ClassMetrics[];
    macroPrecision: number;
    macroRecall: number;
    macroF1: number;
    accuracy: number;
    /** confusion[truth][predicted] */
    confusion: Map<GroundTruthDefect, Map<GroundTruthDefect, number>>;
  };
  financial: {
    /** Links where the credit belonged to a different claim, or to none. */
    falseMatchCount: number;
    falseMatchAmountPaise: bigint;
    falseMatches: FalseMatch[];
    /** Correct links, by the credited amount reconciled. */
    correctlyMatchedCount: number;
    reconciledAmountPaise: bigint;
    unresolvedCount: number;
    unresolvedAmountPaise: bigint;
    missingCreditCount: number;
    missingCreditAmountPaise: bigint;
    identifiedGapPaise: bigint;
    unclaimedAmountPaise: bigint;
  };
}

/** MATCHED means "no defect", which in ground-truth terms is CLEAN. */
function predictedClass(
  outcome: MatchOutcome,
  rootCause: string | null,
): GroundTruthDefect {
  if (outcome === "MATCHED") return "CLEAN";
  const value = rootCause ?? "UNKNOWN";
  return (GROUND_TRUTH_DEFECTS as readonly string[]).includes(value)
    ? (value as GroundTruthDefect)
    : "UNKNOWN";
}

export function evaluate(input: {
  result: ReconciliationResult;
  /** Ground-truth-bearing rows. Only this function may look at them. */
  ledger: readonly LedgerEntry[];
  credits: readonly TaxCreditEntry[];
}): EvaluationReport {
  const { result, ledger, credits } = input;

  const ledgerById = new Map(ledger.map((l) => [l.id, l]));
  const creditById = new Map(credits.map((c) => [c.id, c]));
  const ourPan = ledger[0]?.deducteePan ?? "";

  // ── Build (truth, prediction) pairs ──────────────────────────────────────
  const pairs: Array<{ truth: GroundTruthDefect; predicted: GroundTruthDefect }> = [];

  for (const outcome of result.ledgerOutcomes) {
    const row = ledgerById.get(outcome.ledgerId);
    if (!row) continue;
    pairs.push({
      truth: row.gtDefect,
      predicted: predictedClass(outcome.outcome, outcome.rootCause),
    });
  }

  // Credit rows that ground truth says nobody should have claimed.
  const reportedUnclaimed = new Set(result.unclaimedOutcomes.map((o) => o.creditId));
  const linkedCreditIds = new Set(
    result.ledgerOutcomes.flatMap((o) =>
      [o.matchedCreditId, ...o.duplicateCreditIds].filter((id): id is string => id !== null),
    ),
  );

  let foreignCredits = 0;
  for (const credit of credits) {
    if (credit.version !== 1) continue;
    if (credit.gtLedgerId !== null) continue;

    // Credits belonging to a different taxpayer are out of scope for us, and the
    // engine is right to ignore them rather than "claim" them.
    const isOurs =
      isValidPan(credit.deducteePan) &&
      characterDifference(ourPan, credit.deducteePan) <= MAX_PAN_NEAR_MISS;
    if (!isOurs) {
      foreignCredits += 1;
      continue;
    }

    const predicted: GroundTruthDefect = reportedUnclaimed.has(credit.id)
      ? "OUR_LEDGER_ERROR"
      : linkedCreditIds.has(credit.id)
        ? // The engine attached it to a claim, i.e. it saw no problem.
          "CLEAN"
        : "UNKNOWN";

    pairs.push({ truth: credit.gtDefect, predicted });
  }

  // ── Confusion matrix and per-class metrics ───────────────────────────────
  const confusion = new Map<GroundTruthDefect, Map<GroundTruthDefect, number>>();
  for (const truth of GROUND_TRUTH_DEFECTS) {
    confusion.set(truth, new Map(GROUND_TRUTH_DEFECTS.map((p) => [p, 0])));
  }
  for (const pair of pairs) {
    const row = confusion.get(pair.truth);
    if (row) row.set(pair.predicted, (row.get(pair.predicted) ?? 0) + 1);
  }

  const perClass: ClassMetrics[] = [];
  for (const label of GROUND_TRUTH_DEFECTS) {
    const support = pairs.filter((p) => p.truth === label).length;
    const predicted = pairs.filter((p) => p.predicted === label).length;
    if (support === 0 && predicted === 0) continue;

    const truePositives = pairs.filter(
      (p) => p.truth === label && p.predicted === label,
    ).length;
    const falsePositives = predicted - truePositives;
    const falseNegatives = support - truePositives;
    const precision = predicted === 0 ? 0 : truePositives / predicted;
    const recall = support === 0 ? 0 : truePositives / support;
    const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

    perClass.push({
      label,
      support,
      predicted,
      truePositives,
      falsePositives,
      falseNegatives,
      precision,
      recall,
      f1,
    });
  }

  // Macro averages over classes that actually occur in the truth.
  const scored = perClass.filter((c) => c.support > 0);
  const mean = (values: number[]) =>
    values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;

  const correct = pairs.filter((p) => p.truth === p.predicted).length;

  // ── Financial safety ─────────────────────────────────────────────────────
  const falseMatches: FalseMatch[] = [];
  let correctlyMatchedCount = 0;
  const reconciledAmounts: bigint[] = [];

  for (const outcome of result.ledgerOutcomes) {
    const linked = [outcome.matchedCreditId, ...outcome.duplicateCreditIds].filter(
      (id): id is string => id !== null,
    );
    for (const creditId of linked) {
      const credit = creditById.get(creditId);
      if (!credit) continue;
      if (credit.gtLedgerId === outcome.ledgerId) {
        correctlyMatchedCount += 1;
        if (outcome.outcome === "MATCHED") reconciledAmounts.push(credit.tdsCreditedPaise);
      } else {
        falseMatches.push({
          ledgerId: outcome.ledgerId,
          creditId,
          trueLedgerId: credit.gtLedgerId,
          amountPaise: credit.tdsCreditedPaise,
          outcome: outcome.outcome,
        });
      }
    }
  }

  const unresolved = result.ledgerOutcomes.filter((o) => o.outcome === "UNRESOLVED");
  const missing = result.ledgerOutcomes.filter((o) => o.outcome === "MISSING_CREDIT");

  return {
    counts: {
      ledgerRows: result.run.ledgerCount,
      creditRows: result.run.creditCount,
      scoredClaims: pairs.length,
      matched: result.run.matchedCount,
      mismatched: result.run.mismatchedCount,
      unresolved: result.run.unresolvedCount,
      unclaimed: result.run.unclaimedCount,
      foreignCredits,
      cases: result.run.caseCount,
    },
    outcomeCounts: result.outcomeCounts,
    classification: {
      perClass,
      macroPrecision: mean(scored.map((c) => c.precision)),
      macroRecall: mean(scored.map((c) => c.recall)),
      macroF1: mean(scored.map((c) => c.f1)),
      accuracy: pairs.length === 0 ? 0 : correct / pairs.length,
      confusion,
    },
    financial: {
      falseMatchCount: falseMatches.length,
      falseMatchAmountPaise: sumPaise(falseMatches.map((f) => f.amountPaise)),
      falseMatches,
      correctlyMatchedCount,
      reconciledAmountPaise: sumPaise(reconciledAmounts),
      unresolvedCount: unresolved.length,
      unresolvedAmountPaise: sumPaise(unresolved.map((o) => o.expectedPaise)),
      missingCreditCount: missing.length,
      missingCreditAmountPaise: sumPaise(missing.map((o) => o.expectedPaise)),
      identifiedGapPaise: result.run.totalGapPaise,
      unclaimedAmountPaise: sumPaise(
        result.unclaimedOutcomes.map((o) => o.creditedPaise),
      ),
    },
  };
}
