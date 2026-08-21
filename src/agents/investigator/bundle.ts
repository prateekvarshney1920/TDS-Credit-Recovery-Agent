/**
 * The EvidenceBundle — the only thing the investigator ever sees.
 *
 * Built by explicit construction, never by spreading a database row. That is
 * what keeps ground truth out: `gtDefect` and `gtLedgerId` come back from Prisma
 * on every ledger and credit row, and a bundle assembled field by field simply
 * cannot carry them. The same discipline as `toEngineRows` in Phase 2.
 *
 * It also carries no secrets, no fixture names, no hero-case identifiers and no
 * rows belonging to other cases.
 */

import type {
  Deductor,
  LedgerEntry,
  MismatchCase,
  TaxCreditEntry,
} from "@prisma/client";
import type { Evidence, EvidenceSignal } from "@/core/match";
import { paiseToRupeeString } from "@/core/money";
import { isoDate } from "@/core/calendar";

export interface BundleSignal {
  field: EvidenceSignal["field"];
  result: EvidenceSignal["result"];
  ledgerValue: string;
  creditValue: string;
  detail: string;
}

export interface EvidenceBundle {
  caseId: string;
  /** Deterministic verdict. Authoritative. */
  outcome: string;
  rootCause: string | null;
  rootCauseSource: string | null;
  matchLevel: string | null;
  matchConfidence: number;
  candidateCount: number;
  blockedCandidateCount: number | null;

  /** Amounts as exact rupee strings, derived from integer paise. */
  amounts: {
    expected: string;
    credited: string;
    gap: string;
    recoverable: string;
  };

  ledger: {
    txnRef: string;
    invoiceNo: string;
    deducteePan: string;
    deductorTan: string;
    section: string;
    financialYear: string;
    quarter: number;
    paymentDate: string;
    grossAmount: string;
    tdsRate: string;
  } | null;

  taxCredit: {
    statementId: string;
    deductorNameReported: string;
    deductorTan: string;
    deducteePan: string;
    section: string;
    assessmentYear: string;
    quarter: number;
    transactionDate: string;
    grossReported: string;
    tdsDeposited: string;
    filingStatus: string;
  } | null;

  deductor: {
    name: string;
    segment: string;
    sector: string;
    /** 0..1, from this deductor's own history in our books. */
    priorCorrectionRate: number;
    typicalResponseDays: number;
    hasContact: boolean;
  } | null;

  recovery: {
    track: string | null;
    eligibilityReason: string | null;
    /** ESTIMATED, not measured. Labelled as such in the prompt. */
    estimatedProbability: number | null;
    priorityScore: number | null;
    priorityBreakdown: Record<string, number> | null;
    deterministicAction: string | null;
  };

  signals: BundleSignal[];

  /** Case timeline so far. Bounded, and summaries only. */
  history: Array<{ type: string; actor: string; summary: string }>;

  ageDays: number;
}

type CaseWithRelations = MismatchCase & {
  ledger: LedgerEntry | null;
  credit: TaxCreditEntry | null;
  deductor: Deductor;
  events: Array<{ type: string; actor: string; summary: string }>;
};

function parseEvidence(json: string | null): BundleSignal[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json) as Evidence;
    return (parsed.signals ?? []).map((s) => ({
      field: s.field,
      result: s.result,
      ledgerValue: s.ledgerValue,
      creditValue: s.creditValue,
      detail: s.detail,
    }));
  } catch {
    return [];
  }
}

function parseBreakdown(json: string | null): Record<string, number> | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as { factors?: Record<string, number> };
    return parsed.factors ?? null;
  } catch {
    return null;
  }
}

/** Rate in basis points to a display string: 1000 -> "10.00%". */
function rateString(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const fraction = Math.abs(bps % 100);
  return `${whole}.${String(fraction).padStart(2, "0")}%`;
}

export function buildEvidenceBundle(row: CaseWithRelations): EvidenceBundle {
  return {
    caseId: row.id,
    outcome: row.mismatchType,
    rootCause: row.rootCause,
    rootCauseSource: row.rootCauseSource,
    matchLevel: null,
    matchConfidence: row.matchConfidence,
    candidateCount: 0,
    blockedCandidateCount: null,

    amounts: {
      expected: paiseToRupeeString(row.expectedPaise),
      credited: paiseToRupeeString(row.creditedPaise),
      gap: paiseToRupeeString(row.gapPaise),
      recoverable: paiseToRupeeString(row.recoverablePaise),
    },

    ledger: row.ledger
      ? {
          txnRef: row.ledger.txnRef,
          invoiceNo: row.ledger.invoiceNo,
          deducteePan: row.ledger.deducteePan,
          deductorTan: row.ledger.deductorTanRaw,
          section: row.ledger.section,
          financialYear: row.ledger.fy,
          quarter: row.ledger.quarter,
          paymentDate: isoDate(row.ledger.paymentDate),
          grossAmount: paiseToRupeeString(row.ledger.grossPaise),
          tdsRate: rateString(row.ledger.tdsRateBps),
        }
      : null,

    taxCredit: row.credit
      ? {
          statementId: row.credit.statementId,
          deductorNameReported: row.credit.deductorNameReported,
          deductorTan: row.credit.deductorTan,
          deducteePan: row.credit.deducteePan,
          section: row.credit.section,
          assessmentYear: row.credit.ay,
          quarter: row.credit.quarter,
          transactionDate: isoDate(row.credit.creditDate),
          grossReported: paiseToRupeeString(row.credit.grossReportedPaise),
          tdsDeposited: paiseToRupeeString(row.credit.tdsCreditedPaise),
          filingStatus: row.credit.filingStatus,
        }
      : null,

    deductor: {
      name: row.deductor.name,
      segment: row.deductor.segment,
      sector: row.deductor.sector,
      priorCorrectionRate: row.deductor.priorCorrectionRate,
      typicalResponseDays: row.deductor.avgResponseDays,
      hasContact: row.deductor.contactEmail.length > 0,
    },

    recovery: {
      track: row.recoveryTrack,
      eligibilityReason: row.eligibilityReason,
      estimatedProbability: row.recoveryProbability,
      priorityScore: row.priorityScore,
      priorityBreakdown: parseBreakdown(row.priorityBreakdownJson),
      deterministicAction: row.recommendedAction,
    },

    signals: parseEvidence(row.evidenceJson),
    history: row.events.slice(0, 10).map((e) => ({
      type: e.type,
      actor: e.actor,
      summary: e.summary,
    })),
    ageDays: row.ageDays,
  };
}

/** What Prisma must include for `buildEvidenceBundle` to work. */
export const CASE_INCLUDE = {
  ledger: true,
  credit: true,
  deductor: true,
  events: { orderBy: { ts: "asc" }, take: 10 },
} as const;
