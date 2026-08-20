/**
 * In-memory domain shapes.
 *
 * These mirror the Prisma models but are deliberately independent of the Prisma
 * client: `src/core` must stay pure and importable by tests, the generator and
 * (later) the reconciliation engine without touching a database.
 *
 * Money is ALWAYS `bigint` paise. There is no float anywhere in this file.
 */

import type {
  BookStatus,
  CaseStatus,
  DeductorSegment,
  FilingStatus,
  GroundTruthDefect,
  MatchLevel,
  Quarter,
  RootCause,
  RootCauseSource,
  Section,
} from "@/core/domain";

export interface Deductor {
  id: string;
  name: string;
  normalizedName: string;
  pan: string | null;
  tan: string;
  /** A sibling group entity's TAN, used to inject DEDUCTOR_WRONG_TAN defects. */
  sisterTan: string;
  contactName: string;
  contactEmail: string;
  segment: DeductorSegment;
  sector: string;
  /** 0..1 — how often this deductor has filed a correction when asked before. */
  priorCorrectionRate: number;
  avgResponseDays: number;
}

export interface LedgerEntry {
  id: string;
  txnRef: string;
  invoiceNo: string;
  deductorId: string;
  /** As typed into our books — intentionally inconsistent with `Deductor.name`. */
  deductorNameRaw: string;
  deductorTanRaw: string;
  /** Our own PAN. */
  deducteePan: string;
  invoiceDate: Date;
  /** Date of payment/credit — the date that fixes the TDS quarter. */
  paymentDate: Date;
  grossPaise: bigint;
  tdsRateBps: number;
  /** Computed by us from gross x rate. Never taken from an external file. */
  tdsExpectedPaise: bigint;
  section: Section;
  fy: string;
  quarter: Quarter;
  bookStatus: BookStatus;
  /** GROUND TRUTH — evaluation harness only. Never read by the engine or an AI. */
  gtDefect: GroundTruthDefect;
}

export interface TaxCreditEntry {
  id: string;
  /** Challan identification number as it appears in the 26AS statement. */
  statementId: string;
  /**
   * Form 26AS identifies the deductor by TAN only — there is no deductor PAN and
   * no internal deductor id in the statement. Resolving the TAN to one of our
   * deductors is the reconciliation engine's job, not a property of the data.
   */
  deductorNameReported: string;
  deductorTan: string;
  /** Should be our PAN. When it is not, that is the defect. */
  deducteePan: string;
  creditDate: Date;
  grossReportedPaise: bigint;
  tdsCreditedPaise: bigint;
  section: Section;
  ay: string;
  quarter: Quarter;
  filingStatus: FilingStatus;
  /** 1 = original statement, 2 = revised statement after corrections. */
  version: number;
  /** GROUND TRUTH — evaluation harness only. */
  gtDefect: GroundTruthDefect;
  /** GROUND TRUTH — the ledger row this credit really belongs to, if any. */
  gtLedgerId: string | null;
}

/** A match the engine will later assert between one ledger row and one credit row. */
export interface MatchCandidateLink {
  ledgerId: string;
  creditId: string;
  level: MatchLevel;
  score: number;
  rationale: string;
}

/** Shape of a case once Phase 2/3 create them. Declared here for reference. */
export interface CaseFactsSummary {
  caseId: string;
  status: CaseStatus;
  expectedPaise: bigint;
  creditedPaise: bigint;
  gapPaise: bigint;
  rootCause: RootCause | null;
  rootCauseSource: RootCauseSource | null;
}
