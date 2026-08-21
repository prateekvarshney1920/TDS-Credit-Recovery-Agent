/**
 * Engine-facing row types and the ground-truth quarantine.
 *
 * The reconciliation engine must never see `gtDefect` or `gtLedgerId`. Enforcing
 * that by convention alone is not enough, so `toEngineRows` constructs fresh
 * objects that simply do not carry those fields — the engine cannot read what is
 * not there at runtime, regardless of what the type system would permit.
 *
 * `src/core/match/quarantine.test.ts` additionally scans the engine sources to
 * prove no file so much as mentions the field names.
 */

import type {
  FilingStatus,
  LedgerEntry,
  MatchLevel,
  MatchOutcome,
  Quarter,
  RootCause,
  Section,
  TaxCreditEntry,
} from "@/core/domain";

// ─── Engine input ────────────────────────────────────────────────────────────

export interface EngineLedgerRow {
  id: string;
  txnRef: string;
  invoiceNo: string;
  deductorId: string;
  deductorNameRaw: string;
  deductorTanRaw: string;
  deducteePan: string;
  invoiceDate: Date;
  paymentDate: Date;
  grossPaise: bigint;
  tdsRateBps: number;
  tdsExpectedPaise: bigint;
  section: Section;
  fy: string;
  quarter: Quarter;
  bookStatus: string;
}

export interface EngineCreditRow {
  id: string;
  statementId: string;
  deductorNameReported: string;
  deductorTan: string;
  deducteePan: string;
  creditDate: Date;
  grossReportedPaise: bigint;
  tdsCreditedPaise: bigint;
  section: Section;
  ay: string;
  quarter: Quarter;
  filingStatus: FilingStatus;
  version: number;
}

/**
 * Strips ground truth by construction. This is the only supported way to get
 * rows into the engine.
 */
export function toEngineRows(input: {
  ledger: readonly LedgerEntry[];
  credits: readonly TaxCreditEntry[];
}): { ledger: EngineLedgerRow[]; credits: EngineCreditRow[] } {
  return {
    ledger: input.ledger.map((l) => ({
      id: l.id,
      txnRef: l.txnRef,
      invoiceNo: l.invoiceNo,
      deductorId: l.deductorId,
      deductorNameRaw: l.deductorNameRaw,
      deductorTanRaw: l.deductorTanRaw,
      deducteePan: l.deducteePan,
      invoiceDate: l.invoiceDate,
      paymentDate: l.paymentDate,
      grossPaise: l.grossPaise,
      tdsRateBps: l.tdsRateBps,
      tdsExpectedPaise: l.tdsExpectedPaise,
      section: l.section,
      fy: l.fy,
      quarter: l.quarter,
      bookStatus: l.bookStatus,
    })),
    credits: input.credits.map((c) => ({
      id: c.id,
      statementId: c.statementId,
      deductorNameReported: c.deductorNameReported,
      deductorTan: c.deductorTan,
      deducteePan: c.deducteePan,
      creditDate: c.creditDate,
      grossReportedPaise: c.grossReportedPaise,
      tdsCreditedPaise: c.tdsCreditedPaise,
      section: c.section,
      ay: c.ay,
      quarter: c.quarter,
      filingStatus: c.filingStatus,
      version: c.version,
    })),
  };
}

// ─── Evidence ────────────────────────────────────────────────────────────────

export const SIGNAL_FIELDS = [
  "tan",
  "pan",
  "tds",
  "date",
  "gross",
  "period",
  "section",
  "name",
  "filingStatus",
] as const;
export type SignalField = (typeof SIGNAL_FIELDS)[number];

export const SIGNAL_RESULTS = [
  "exact",
  "within_tolerance",
  "near_miss",
  "short",
  "excess",
  "adjacent",
  "wrong_year",
  "different",
  "missing",
  "malformed",
  "unusable",
] as const;
export type SignalResult = (typeof SIGNAL_RESULTS)[number];

/**
 * One comparison between a ledger row and a candidate credit row.
 *
 * Typed rather than free-form so the Phase 4 Investigator can be handed evidence
 * it cannot misread, and so the UI can render a reason without parsing prose.
 */
export interface EvidenceSignal {
  field: SignalField;
  result: SignalResult;
  /** Contribution weight in the score. 0 for signals that only inform. */
  weight: number;
  /** Fraction of `weight` earned, 0..1. */
  score: number;
  /** The ledger-side value, as displayed. */
  ledgerValue: string;
  /** The credit-side value, as displayed. */
  creditValue: string;
  /** One short clause, safe to show a user verbatim. */
  detail: string;
}

export interface Evidence {
  signals: EvidenceSignal[];
  /** Weighted total, 0..1. */
  score: number;
}

/** Why a candidate was rejected before scoring. */
export const VETO_REASONS = [
  "PAN_BELONGS_TO_ANOTHER_TAXPAYER",
  "DEDUCTOR_IDENTITY_UNRELATED",
  "PERIOD_TOO_DISTANT",
  "MALFORMED_CREDIT_IDENTIFIER",
  "TRANSACTION_EVIDENCE_ABSENT",
  "AMOUNT_AND_DATE_BOTH_DISAGREE",
  "EXCESS_CREDIT_INCOHERENT",
] as const;
export type VetoReason = (typeof VETO_REASONS)[number];

export interface Candidate {
  creditId: string;
  evidence: Evidence;
  /** Present when the candidate was vetoed; it is then never linkable. */
  veto?: VetoReason;
}

// ─── Engine output ───────────────────────────────────────────────────────────

export interface LedgerMatchResult {
  ledgerId: string;
  outcome: MatchOutcome;
  matchedCreditId: string | null;
  /** Extra credit rows implicated in the same claim (duplicates). */
  duplicateCreditIds: string[];
  matchLevel: MatchLevel | null;
  /** Deterministic, derived from evidence. 0..1. */
  confidence: number;
  evidence: Evidence;
  /**
   * Candidates that actually qualified — survived every veto and cleared the
   * minimum score. Zero means there was nothing the engine could have linked.
   */
  candidateCount: number;
  /** Rows the blocking surfaced for consideration, before any veto. */
  blockedCandidateCount: number;
  /** Gap between best and runner-up. Null when there was no runner-up. */
  margin: number | null;
  /** expected - credited. Positive means a shortfall. */
  mismatchAmountPaise: bigint;
  expectedPaise: bigint;
  creditedPaise: bigint;
  rootCause: RootCause | null;
  /** Present when a candidate existed but could not be used. */
  vetoedReasons: VetoReason[];
}

export interface CreditMatchResult {
  creditId: string;
  outcome: Extract<MatchOutcome, "UNCLAIMED_CREDIT">;
  confidence: number;
  evidence: Evidence;
  creditedPaise: bigint;
  rootCause: RootCause;
}
