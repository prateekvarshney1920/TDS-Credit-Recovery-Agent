/**
 * The matching cascade and 1:1 assignment.
 *
 * Levels are not separate algorithms — they are bands on one evidence score, so
 * a pair is evaluated once and lands in the band its evidence earns:
 *
 *   L1_EXACT     every weighted signal exact (score 1.00)
 *   L2_STRONG    >= 0.90 — rounding tolerance, or one weak signal off
 *   L3_TOLERANT  >= 0.70 — one strong signal off (near-miss PAN, wrong rate)
 *   L4_FUZZY     >= MIN_LINK_SCORE — identity rescued by name similarity
 *   below that   discarded; the row is treated as having no viable candidate
 *
 * Assignment is 1:1. A credit row is consumed by at most one ledger claim, with
 * two exceptions that are modelled explicitly rather than ignored: a duplicate
 * (one claim, several identical credit rows) and a contested row (two claims,
 * one credit, which is how a double-booked invoice shows up).
 */

import type { MatchLevel } from "@/core/domain";
import { LEVEL_THRESHOLDS, MIN_LINK_SCORE, MIN_MARGIN } from "@/core/match/config";
import {
  buildCandidateIndex,
  findCandidates,
  type CandidateIndex,
} from "@/core/match/candidates";
import {
  buildEvidence,
  type CandidateFacts,
  scoreCandidate,
} from "@/core/match/evidence";
import type {
  EngineCreditRow,
  EngineLedgerRow,
  Evidence,
  VetoReason,
} from "@/core/match/types";

export * from "@/core/match/config";
export * from "@/core/match/types";
export { buildCandidateIndex, findCandidates } from "@/core/match/candidates";
export {
  buildEvidence,
  evaluateCandidate,
  noCandidateEvidence,
  scoreCandidate,
  unclaimedEvidence,
} from "@/core/match/evidence";
export type { CandidateFacts } from "@/core/match/evidence";

export function levelForScore(score: number): MatchLevel {
  if (score >= LEVEL_THRESHOLDS.L1_EXACT - 1e-9) return "L1_EXACT";
  if (score >= LEVEL_THRESHOLDS.L2_STRONG) return "L2_STRONG";
  if (score >= LEVEL_THRESHOLDS.L3_TOLERANT) return "L3_TOLERANT";
  return "L4_FUZZY";
}

/**
 * True when two credit rows describe the same underlying claim. Used to tell a
 * duplicate ("the deductor filed this twice") apart from an ambiguity ("two
 * different rows and we cannot tell which is ours") — they score identically but
 * mean opposite things, and only one of them is safe to link.
 */
function sameClaim(a: EngineCreditRow, b: EngineCreditRow): boolean {
  return (
    a.tdsCreditedPaise === b.tdsCreditedPaise &&
    a.quarter === b.quarter &&
    a.deductorTan === b.deductorTan &&
    a.deducteePan === b.deducteePan &&
    a.section === b.section &&
    // The transaction date matters: two different invoices to the same deductor
    // in the same quarter can legitimately carry the same amount (a monthly
    // retainer). Without this, an ordinary coincidence reads as a duplicate.
    a.creditDate.getTime() === b.creditDate.getTime()
  );
}

/** A scored pair, without any of the string building. */
interface ScoredCandidate {
  credit: EngineCreditRow;
  facts: CandidateFacts;
}

interface RowWorkspace {
  ledger: EngineLedgerRow;
  /** Every candidate the blocking found, including vetoed ones. */
  scored: ScoredCandidate[];
  /** Linkable candidates, best first. Ties broken by credit id. */
  viable: ScoredCandidate[];
  vetoedReasons: VetoReason[];
}

export interface LedgerLink {
  ledgerId: string;
  chosenCreditId: string | null;
  /** Additional credit rows that report the same claim. */
  duplicateCreditIds: string[];
  score: number;
  margin: number | null;
  level: MatchLevel | null;
  /** The best two candidates were too close to separate safely. */
  ambiguous: boolean;
  /** Rows the blocking surfaced, before any veto. */
  blockedCandidateCount: number;
  /** Rows that qualified: survived every veto and cleared MIN_LINK_SCORE. */
  candidateCount: number;
  /**
   * Evidence for the linked candidate, or for the strongest rejected one when
   * nothing was linked. Null only when the blocking found nothing at all.
   */
  chosenEvidence: Evidence | null;
  vetoedReasons: VetoReason[];
  /** A candidate existed but its identifiers could not be validated. */
  blockedByMalformed: boolean;
}

export interface MatchAssignment {
  links: LedgerLink[];
  /** Credit ids consumed by a link, including duplicates. */
  consumedCreditIds: Set<string>;
  /**
   * Credit ids implicated in an unresolved claim. They are not unclaimed — they
   * probably do belong to that claim, we just cannot prove which one does.
   */
  contestedCreditIds: Set<string>;
  index: CandidateIndex;
  stats: {
    candidatePairsEvaluated: number;
    maxCandidatesForOneRow: number;
  };
}

export function matchLedger(
  ledgerRows: readonly EngineLedgerRow[],
  creditRows: readonly EngineCreditRow[],
): MatchAssignment {
  const index = buildCandidateIndex(creditRows);
  const creditById = new Map(creditRows.map((c) => [c.id, c]));

  // ── Score every blocked pair once ────────────────────────────────────────
  const workspaces: RowWorkspace[] = [];
  let candidatePairsEvaluated = 0;
  let maxCandidatesForOneRow = 0;

  for (const ledger of ledgerRows) {
    const candidateRows = findCandidates(ledger, index);
    candidatePairsEvaluated += candidateRows.length;
    maxCandidatesForOneRow = Math.max(maxCandidatesForOneRow, candidateRows.length);

    // Cheap scoring pass: no evidence strings are built here. Materialising the
    // human-readable signal list for every blocked pair would mean hundreds of
    // thousands of template strings and BigInt formats for results nobody keeps.
    const scored: ScoredCandidate[] = candidateRows.map((credit) => ({
      credit,
      facts: scoreCandidate(ledger, credit),
    }));
    const vetoedReasons = [
      ...new Set(scored.flatMap((c) => (c.facts.veto ? [c.facts.veto] : []))),
    ];
    const viable = scored
      .filter((c) => !c.facts.veto && c.facts.score >= MIN_LINK_SCORE)
      .sort((a, b) =>
        b.facts.score !== a.facts.score
          ? b.facts.score - a.facts.score
          : a.credit.id < b.credit.id
            ? -1
            : 1,
      );

    workspaces.push({ ledger, scored, viable, vetoedReasons });
  }

  // ── Global greedy assignment ─────────────────────────────────────────────
  // Proposals are walked best-first. The ordering is total — score, then ledger
  // id, then credit id — so the outcome never depends on input order or on Map
  // iteration. A row that loses its first choice reaches its later choices
  // naturally, because all of its proposals are in the same list.
  interface Proposal {
    ledgerId: string;
    creditId: string;
    score: number;
  }
  const proposals: Proposal[] = [];
  for (const workspace of workspaces) {
    for (const candidate of workspace.viable) {
      proposals.push({
        ledgerId: workspace.ledger.id,
        creditId: candidate.credit.id,
        score: candidate.facts.score,
      });
    }
  }
  proposals.sort((a, b) =>
    b.score !== a.score
      ? b.score - a.score
      : a.ledgerId !== b.ledgerId
        ? a.ledgerId < b.ledgerId
          ? -1
          : 1
        : a.creditId < b.creditId
          ? -1
          : 1,
  );

  const workspaceById = new Map(workspaces.map((w) => [w.ledger.id, w]));
  const chosenByLedger = new Map<string, { creditId: string; score: number }>();
  const takenCredits = new Map<string, string>();
  const ambiguousLedgers = new Set<string>();
  const duplicatesByLedger = new Map<string, string[]>();

  for (const proposal of proposals) {
    if (chosenByLedger.has(proposal.ledgerId)) continue;
    if (ambiguousLedgers.has(proposal.ledgerId)) continue;
    if (takenCredits.has(proposal.creditId)) continue;

    const workspace = workspaceById.get(proposal.ledgerId);
    if (!workspace) continue;
    const chosenRow = creditById.get(proposal.creditId);
    if (!chosenRow) continue;

    // The best still-available alternative for this row, ignoring rows that
    // report the same claim (those are duplicates, not competing answers).
    const alternative = workspace.viable.find(
      (c) =>
        c.credit.id !== proposal.creditId &&
        !takenCredits.has(c.credit.id) &&
        !sameClaim(chosenRow, c.credit),
    );

    if (alternative) {
      const margin = proposal.score - alternative.facts.score;
      if (margin < MIN_MARGIN) {
        // Refuse to choose. Both rows stay unconsumed and the claim is flagged.
        ambiguousLedgers.add(proposal.ledgerId);
        continue;
      }
    }

    chosenByLedger.set(proposal.ledgerId, {
      creditId: proposal.creditId,
      score: proposal.score,
    });
    takenCredits.set(proposal.creditId, proposal.ledgerId);

    // Consume any further rows reporting the identical claim as duplicates.
    const duplicates: string[] = [];
    for (const candidate of workspace.viable) {
      if (candidate.credit.id === proposal.creditId) continue;
      if (takenCredits.has(candidate.credit.id)) continue;
      if (sameClaim(chosenRow, candidate.credit)) {
        duplicates.push(candidate.credit.id);
        takenCredits.set(candidate.credit.id, proposal.ledgerId);
      }
    }
    if (duplicates.length > 0) duplicatesByLedger.set(proposal.ledgerId, duplicates);
  }

  // ── Assemble ─────────────────────────────────────────────────────────────
  const consumedCreditIds = new Set(takenCredits.keys());
  const contestedCreditIds = new Set<string>();
  const links: LedgerLink[] = [];

  for (const workspace of workspaces) {
    const ledgerId = workspace.ledger.id;
    const chosen = chosenByLedger.get(ledgerId);
    const ambiguous = ambiguousLedgers.has(ledgerId);
    const duplicateCreditIds = duplicatesByLedger.get(ledgerId) ?? [];

    if (ambiguous || (!chosen && workspace.viable.length > 0)) {
      // Candidates existed but none was safely usable: they belong to this
      // claim's story, not to the unclaimed pile.
      for (const candidate of workspace.viable) {
        if (!consumedCreditIds.has(candidate.credit.id)) {
          contestedCreditIds.add(candidate.credit.id);
        }
      }
    }

    const best = chosen
      ? workspace.viable.find((c) => c.credit.id === chosen.creditId)
      : undefined;
    const runnerUp = chosen
      ? workspace.viable.find(
          (c) =>
            c.credit.id !== chosen.creditId &&
            !duplicateCreditIds.includes(c.credit.id),
        )
      : workspace.viable[1];

    const score = best?.facts.score ?? workspace.viable[0]?.facts.score ?? 0;
    const margin =
      runnerUp && (best || workspace.viable[0])
        ? Math.round((score - runnerUp.facts.score) * 10_000) / 10_000
        : null;

    // Evidence is materialised here and only here: for the chosen candidate, or
    // for the strongest rejected one so an unlinked claim can still explain
    // itself. Everything else was scored and discarded without a string built.
    const explain = best ?? workspace.scored[0];
    const chosenEvidence: Evidence | null = explain
      ? buildEvidence(workspace.ledger, explain.credit, explain.facts)
      : null;

    links.push({
      ledgerId,
      chosenCreditId: chosen?.creditId ?? null,
      duplicateCreditIds,
      score,
      margin,
      level: chosen ? levelForScore(score) : null,
      ambiguous,
      blockedCandidateCount: workspace.scored.length,
      candidateCount: workspace.viable.length,
      chosenEvidence,
      vetoedReasons: workspace.vetoedReasons,
      blockedByMalformed: workspace.vetoedReasons.includes(
        "MALFORMED_CREDIT_IDENTIFIER",
      ),
    });
  }

  return {
    links,
    consumedCreditIds,
    contestedCreditIds,
    index,
    stats: { candidatePairsEvaluated, maxCandidatesForOneRow },
  };
}
