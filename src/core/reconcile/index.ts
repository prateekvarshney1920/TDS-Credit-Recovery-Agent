/**
 * Reconciliation orchestrator.
 *
 * Takes normalised ledger and tax-credit rows, runs the cascade, classifies every
 * outcome, and emits the deterministic case objects the Phase 3 persistence layer
 * will store.
 *
 * This module never reads ground truth, never calls a model, and never marks
 * anything recovered. Every case it produces starts at DETECTED.
 */

import {
  type MatchOutcome,
  type MatchLevel,
  type MismatchType,
  type RootCause,
} from "@/core/domain";
import { INITIAL_CASE_STATUS, type CaseStatus } from "@/core/state-machine";
import { characterDifference, isValidPan } from "@/core/domain";
import { sumPaise } from "@/core/money";
import {
  classifyLinkedOutcome,
  classifyRootCause,
  deterministicConfidence,
} from "@/core/classify";
import { MAX_PAN_NEAR_MISS } from "@/core/match/config";
import {
  type EngineCreditRow,
  type EngineLedgerRow,
  type Evidence,
  matchLedger,
  noCandidateEvidence,
  unclaimedEvidence,
} from "@/core/match";

// ─── Output shapes ───────────────────────────────────────────────────────────

export interface LedgerOutcome {
  ledgerId: string;
  outcome: MatchOutcome;
  matchedCreditId: string | null;
  duplicateCreditIds: string[];
  matchLevel: MatchLevel | null;
  confidence: number;
  evidence: Evidence;
  /** Rows that qualified as linkable candidates. Zero means nothing to link. */
  candidateCount: number;
  /** Rows the blocking surfaced before any veto — how hard the engine looked. */
  blockedCandidateCount: number;
  margin: number | null;
  expectedPaise: bigint;
  creditedPaise: bigint;
  /** expected - credited. Positive is a shortfall, negative an excess. */
  mismatchAmountPaise: bigint;
  rootCause: RootCause | null;
}

export interface UnclaimedOutcome {
  creditId: string;
  outcome: "UNCLAIMED_CREDIT";
  confidence: number;
  evidence: Evidence;
  creditedPaise: bigint;
  rootCause: RootCause;
}

/**
 * A deterministic mismatch case, complete enough that the Phase 4 Investigator
 * can read it without querying anything else.
 */
export interface ReconciledCase {
  id: string;
  runId: string;
  ledgerId: string | null;
  creditId: string | null;
  duplicateCreditIds: string[];
  deductorId: string | null;
  mismatchType: MismatchType;
  expectedPaise: bigint;
  creditedPaise: bigint;
  gapPaise: bigint;
  matchLevel: MatchLevel | null;
  matchConfidence: number;
  rootCause: RootCause;
  rootCauseSource: "RULE";
  evidence: Evidence;
  candidateCount: number;
  status: CaseStatus;
}

export interface ReconciliationRun {
  id: string;
  ledgerCount: number;
  creditCount: number;
  matchedCount: number;
  mismatchedCount: number;
  unresolvedCount: number;
  unclaimedCount: number;
  /** Credit rows that belong to a different taxpayer. Reported, never claimed. */
  foreignCreditCount: number;
  caseCount: number;
  totalGapPaise: bigint;
  reconciledPaise: bigint;
  unresolvedPaise: bigint;
  missingCreditPaise: bigint;
  candidatePairsEvaluated: number;
  maxCandidatesForOneRow: number;
}

export interface ReconciliationResult {
  run: ReconciliationRun;
  ledgerOutcomes: LedgerOutcome[];
  unclaimedOutcomes: UnclaimedOutcome[];
  cases: ReconciledCase[];
  outcomeCounts: Record<MatchOutcome, number>;
}

export interface ReconcileOptions {
  /** Stable id for the run. Callers supply it; the engine invents no clocks. */
  runId?: string;
}

// ─── Orchestration ───────────────────────────────────────────────────────────

/** Signature identifying "the same underlying claim" across ledger rows. */
function claimSignature(row: EngineLedgerRow): string {
  return [row.deductorTanRaw, row.quarter, row.section, row.tdsExpectedPaise].join("|");
}

export function reconcile(
  ledgerRows: readonly EngineLedgerRow[],
  creditRows: readonly EngineCreditRow[],
  options: ReconcileOptions = {},
): ReconciliationResult {
  const runId = options.runId ?? "run_local";
  const ledgerById = new Map(ledgerRows.map((l) => [l.id, l]));
  const creditById = new Map(creditRows.map((c) => [c.id, c]));

  const assignment = matchLedger(ledgerRows, creditRows);

  // Which claim signatures did successfully match — needed to tell a duplicate
  // ledger row apart from a deductor who never filed.
  const matchedSignatures = new Set<string>();
  for (const link of assignment.links) {
    if (!link.chosenCreditId) continue;
    const row = ledgerById.get(link.ledgerId);
    if (row) matchedSignatures.add(claimSignature(row));
  }

  const ledgerOutcomes: LedgerOutcome[] = [];

  for (const link of assignment.links) {
    const ledger = ledgerById.get(link.ledgerId);
    if (!ledger) continue;

    const credit = link.chosenCreditId ? creditById.get(link.chosenCreditId) ?? null : null;

    let outcome: MatchOutcome;
    let evidence: Evidence;

    if (credit && link.chosenEvidence) {
      evidence = link.chosenEvidence;
      outcome = classifyLinkedOutcome({
        evidence,
        duplicateCount: link.duplicateCreditIds.length,
        expectedPaise: ledger.tdsExpectedPaise,
        creditedPaise: credit.tdsCreditedPaise,
      });
    } else if (link.ambiguous || link.blockedByMalformed) {
      // A plausible counterpart exists but cannot be used safely. That is a
      // different situation from "nothing was filed", and it must not be
      // reported as a missing credit.
      outcome = "UNRESOLVED";
      evidence =
        link.chosenEvidence ?? noCandidateEvidence(ledger, link.blockedCandidateCount);
    } else {
      outcome = "MISSING_CREDIT";
      evidence = noCandidateEvidence(ledger, link.blockedCandidateCount);
    }

    const creditedPaise = credit ? credit.tdsCreditedPaise : 0n;
    // A duplicate is excess credit, not extra recovery: the gap is nil and the
    // excess is reported separately so nobody books it as money owed to us.
    const duplicateExcess = sumPaise(
      link.duplicateCreditIds.map((id) => creditById.get(id)?.tdsCreditedPaise ?? 0n),
    );

    const rootCause = classifyRootCause({
      outcome,
      evidence,
      ledger,
      credit,
      duplicateCount: link.duplicateCreditIds.length,
      hasMatchedSiblingClaim:
        outcome === "MISSING_CREDIT" && matchedSignatures.has(claimSignature(ledger)),
    });

    ledgerOutcomes.push({
      ledgerId: ledger.id,
      outcome,
      matchedCreditId: credit?.id ?? null,
      duplicateCreditIds: link.duplicateCreditIds,
      matchLevel: link.level,
      confidence: deterministicConfidence({
        outcome,
        score: link.score,
        margin: link.margin,
      }),
      evidence,
      candidateCount: link.candidateCount,
      blockedCandidateCount: link.blockedCandidateCount,
      margin: link.margin,
      expectedPaise: ledger.tdsExpectedPaise,
      creditedPaise,
      mismatchAmountPaise:
        outcome === "DUPLICATE_CREDIT"
          ? -duplicateExcess
          : ledger.tdsExpectedPaise - creditedPaise,
      rootCause: outcome === "MATCHED" ? null : rootCause,
    });
  }

  // ── Credit rows nobody claimed ───────────────────────────────────────────
  const unclaimedOutcomes: UnclaimedOutcome[] = [];
  let foreignCreditCount = 0;

  for (const credit of creditRows) {
    if (assignment.consumedCreditIds.has(credit.id)) continue;
    // Implicated in an unresolved claim — reporting it as unclaimed as well
    // would double-count the same money.
    if (assignment.contestedCreditIds.has(credit.id)) continue;

    // Only credits filed against our PAN can be ours to claim.
    const ourPan = ledgerRows[0]?.deducteePan ?? "";
    const panDistance = characterDifference(ourPan, credit.deducteePan);
    const isOurs =
      isValidPan(credit.deducteePan) && panDistance <= MAX_PAN_NEAR_MISS;

    if (!isOurs) {
      foreignCreditCount += 1;
      continue;
    }

    unclaimedOutcomes.push({
      creditId: credit.id,
      outcome: "UNCLAIMED_CREDIT",
      confidence: deterministicConfidence({
        outcome: "UNCLAIMED_CREDIT",
        score: 1,
        margin: null,
      }),
      evidence: unclaimedEvidence(credit),
      creditedPaise: credit.tdsCreditedPaise,
      rootCause: "OUR_LEDGER_ERROR",
    });
  }

  // ── Cases ────────────────────────────────────────────────────────────────
  const cases: ReconciledCase[] = [];
  let sequence = 0;
  // Case ids are scoped to their run. Without the run prefix, two runs in the
  // same database both produce case_000001 and the second write collides on the
  // primary key — MismatchCase.id is globally unique, not unique per run.
  const runScope = runId.replace(/^run_/, "") || "local";
  const nextCaseId = () => {
    sequence += 1;
    return `case_${runScope}_${String(sequence).padStart(6, "0")}`;
  };

  for (const outcome of ledgerOutcomes) {
    if (outcome.outcome === "MATCHED") continue;
    const ledger = ledgerById.get(outcome.ledgerId);
    cases.push({
      id: nextCaseId(),
      runId,
      ledgerId: outcome.ledgerId,
      creditId: outcome.matchedCreditId,
      duplicateCreditIds: outcome.duplicateCreditIds,
      deductorId: ledger?.deductorId ?? null,
      mismatchType: outcome.outcome as MismatchType,
      expectedPaise: outcome.expectedPaise,
      creditedPaise: outcome.creditedPaise,
      gapPaise: outcome.mismatchAmountPaise,
      matchLevel: outcome.matchLevel,
      matchConfidence: outcome.confidence,
      rootCause: outcome.rootCause ?? "UNKNOWN",
      rootCauseSource: "RULE",
      evidence: outcome.evidence,
      candidateCount: outcome.candidateCount,
      status: INITIAL_CASE_STATUS,
    });
  }

  for (const unclaimed of unclaimedOutcomes) {
    cases.push({
      id: nextCaseId(),
      runId,
      ledgerId: null,
      creditId: unclaimed.creditId,
      duplicateCreditIds: [],
      deductorId: null,
      mismatchType: "UNCLAIMED_CREDIT",
      expectedPaise: 0n,
      creditedPaise: unclaimed.creditedPaise,
      // Credit we are owed and never booked: the gap is in our favour, so it is
      // recorded as a negative gap to keep the sign convention consistent.
      gapPaise: -unclaimed.creditedPaise,
      matchLevel: null,
      matchConfidence: unclaimed.confidence,
      rootCause: unclaimed.rootCause,
      rootCauseSource: "RULE",
      evidence: unclaimed.evidence,
      candidateCount: 0,
      status: INITIAL_CASE_STATUS,
    });
  }

  // ── Run totals ───────────────────────────────────────────────────────────
  const outcomeCounts = Object.fromEntries(
    ["MATCHED", "PARTIAL_CREDIT", "AMOUNT_MISMATCH", "PERIOD_MISMATCH", "PAN_MISMATCH", "TAN_MISMATCH", "DUPLICATE_CREDIT", "MISSING_CREDIT", "UNCLAIMED_CREDIT", "CHALLAN_UNMATCHED", "UNRESOLVED"].map((k) => [k, 0]),
  ) as Record<MatchOutcome, number>;
  for (const outcome of ledgerOutcomes) outcomeCounts[outcome.outcome] += 1;
  outcomeCounts.UNCLAIMED_CREDIT += unclaimedOutcomes.length;

  const matchedCount = outcomeCounts.MATCHED;
  const unresolvedCount = outcomeCounts.UNRESOLVED;

  const positiveGaps = ledgerOutcomes
    .filter((o) => o.outcome !== "MATCHED" && o.mismatchAmountPaise > 0n)
    .map((o) => o.mismatchAmountPaise);

  return {
    run: {
      id: runId,
      ledgerCount: ledgerRows.length,
      creditCount: creditRows.length,
      matchedCount,
      mismatchedCount: ledgerOutcomes.length - matchedCount - unresolvedCount,
      unresolvedCount,
      unclaimedCount: unclaimedOutcomes.length,
      foreignCreditCount,
      caseCount: cases.length,
      totalGapPaise: sumPaise(positiveGaps),
      reconciledPaise: sumPaise(
        ledgerOutcomes.filter((o) => o.outcome === "MATCHED").map((o) => o.creditedPaise),
      ),
      unresolvedPaise: sumPaise(
        ledgerOutcomes.filter((o) => o.outcome === "UNRESOLVED").map((o) => o.expectedPaise),
      ),
      missingCreditPaise: sumPaise(
        ledgerOutcomes
          .filter((o) => o.outcome === "MISSING_CREDIT")
          .map((o) => o.expectedPaise),
      ),
      candidatePairsEvaluated: assignment.stats.candidatePairsEvaluated,
      maxCandidatesForOneRow: assignment.stats.maxCandidatesForOneRow,
    },
    ledgerOutcomes,
    unclaimedOutcomes,
    cases,
    outcomeCounts,
  };
}
