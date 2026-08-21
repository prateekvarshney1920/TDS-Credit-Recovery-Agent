/**
 * Deterministic guardrails applied AFTER the model returns.
 *
 * The schema already constrains shape and enums. These checks defend the things
 * a schema cannot: that the narrative does not contain a financial fact the
 * evidence never stated, that the model has not quietly overruled the engine's
 * classification, and that an internal bookkeeping case cannot turn into a
 * deductor conversation.
 *
 * A failure here is never patched up and never silently accepted. It returns
 * REVIEW_REQUIRED with a deterministic reason.
 */

import { PAN_PATTERN, TAN_PATTERN } from "@/core/domain";
import type { EvidenceBundle } from "@/agents/investigator/bundle";
import {
  DEDUCTOR_FACING_ACTIONS,
  type InvestigationResult,
} from "@/agents/investigator/schema";

export const VALIDATION_CODES = [
  "OK",
  "FABRICATED_AMOUNT",
  "FABRICATED_IDENTIFIER",
  "FABRICATED_DATE",
  "ROOT_CAUSE_CONTRADICTION",
  "ACTION_NOT_PERMITTED_FOR_TRACK",
  "CONTACT_RECOMMENDATION_INCONSISTENT",
  "EVIDENCE_FIELD_NOT_PRESENT",
  "UNCERTAINTY_WITHOUT_REASON",
] as const;
export type ValidationCode = (typeof VALIDATION_CODES)[number];

export interface GuardrailVerdict {
  passed: boolean;
  code: ValidationCode;
  /** Human-readable, safe to store and display. */
  reason: string;
  /** Non-blocking observations worth recording. */
  notes: string[];
}

/** Every narrative string the model produced. */
function narrativeStrings(result: InvestigationResult): string[] {
  return [
    result.finding.whatHappened,
    result.finding.whyItMatters,
    ...result.evidence.map((e) => e.observation),
    result.recovery.reason,
    result.recovery.expectedOutcome,
    result.communication.reason,
    result.uncertainty.reason,
  ].filter((s) => s.length > 0);
}

/** Digits only, with separators and a trailing ".00" removed. */
function numericKey(token: string): string {
  const cleaned = token.replace(/,/g, "").replace(/\.00$/, "");
  return cleaned.replace(/^0+(?=\d)/, "");
}

/**
 * Numbers, PANs, TANs and dates that the evidence actually contains. Anything
 * outside this set appearing in the narrative is a fabrication.
 */
export function buildFactAllowList(bundle: EvidenceBundle): {
  numbers: Set<string>;
  identifiers: Set<string>;
  dates: Set<string>;
} {
  const numbers = new Set<string>();
  const identifiers = new Set<string>();
  const dates = new Set<string>();

  const addNumber = (value: string | number | null | undefined) => {
    if (value === null || value === undefined) return;
    const text = String(value);
    numbers.add(numericKey(text));
    // A rupee amount is commonly written without its paise.
    numbers.add(numericKey(text.replace(/\.\d+$/, "")));
  };
  const addId = (value: string | null | undefined) => {
    if (value) identifiers.add(value.toUpperCase());
  };
  const addDate = (value: string | null | undefined) => {
    if (value) dates.add(value);
  };

  for (const amount of Object.values(bundle.amounts)) addNumber(amount);
  addNumber(bundle.ageDays);
  addNumber(bundle.candidateCount);
  addNumber(bundle.recovery.priorityScore);
  for (const points of Object.values(bundle.recovery.priorityBreakdown ?? {})) {
    addNumber(points);
  }

  if (bundle.ledger) {
    addId(bundle.ledger.deducteePan);
    addId(bundle.ledger.deductorTan);
    addId(bundle.ledger.txnRef);
    addId(bundle.ledger.invoiceNo);
    addId(bundle.ledger.section);
    addNumber(bundle.ledger.grossAmount);
    addNumber(bundle.ledger.quarter);
    addNumber(bundle.ledger.tdsRate.replace("%", ""));
    addDate(bundle.ledger.paymentDate);
    for (const part of bundle.ledger.financialYear.split("-")) addNumber(part);
    addNumber(bundle.ledger.financialYear.replace("-", ""));
  }

  if (bundle.taxCredit) {
    addId(bundle.taxCredit.deducteePan);
    addId(bundle.taxCredit.deductorTan);
    addId(bundle.taxCredit.statementId);
    addId(bundle.taxCredit.section);
    addNumber(bundle.taxCredit.grossReported);
    addNumber(bundle.taxCredit.tdsDeposited);
    addNumber(bundle.taxCredit.quarter);
    addDate(bundle.taxCredit.transactionDate);
    for (const part of bundle.taxCredit.assessmentYear.split("-")) addNumber(part);
    addNumber(bundle.taxCredit.assessmentYear.replace("-", ""));
    // Statement ids embed a date and a serial; both are legitimately citable.
    for (const chunk of bundle.taxCredit.statementId.split("-")) addNumber(chunk);
  }

  if (bundle.deductor) {
    addNumber(Math.round(bundle.deductor.priorCorrectionRate * 100));
    addNumber(bundle.deductor.typicalResponseDays);
  }

  // Values already shown in the field-by-field comparison.
  for (const signal of bundle.signals) {
    addId(signal.ledgerValue);
    addId(signal.creditValue);
    addNumber(signal.ledgerValue);
    addNumber(signal.creditValue);
    for (const match of signal.detail.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
      addNumber(match[0]);
    }
  }

  return { numbers, identifiers, dates };
}

/**
 * The fact fence. Any identifier, date or multi-digit number in the narrative
 * must appear in the evidence. Short numbers (one or two digits) are left alone:
 * "one character", "two quarters" and similar prose are not financial claims.
 */
function checkFactFence(
  result: InvestigationResult,
  bundle: EvidenceBundle,
): GuardrailVerdict | null {
  const allow = buildFactAllowList(bundle);

  for (const text of narrativeStrings(result)) {
    for (const match of text.matchAll(/\b[A-Z]{5}\d{4}[A-Z]\b/g)) {
      if (!allow.identifiers.has(match[0])) {
        return {
          passed: false,
          code: "FABRICATED_IDENTIFIER",
          reason: `the narrative cites PAN ${match[0]}, which is not in the evidence`,
          notes: [],
        };
      }
    }
    for (const match of text.matchAll(/\b[A-Z]{4}\d{5}[A-Z]\b/g)) {
      if (!allow.identifiers.has(match[0])) {
        return {
          passed: false,
          code: "FABRICATED_IDENTIFIER",
          reason: `the narrative cites TAN ${match[0]}, which is not in the evidence`,
          notes: [],
        };
      }
    }
    for (const match of text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)) {
      if (!allow.dates.has(match[0])) {
        return {
          passed: false,
          code: "FABRICATED_DATE",
          reason: `the narrative cites date ${match[0]}, which is not in the evidence`,
          notes: [],
        };
      }
    }

    // Strip identifiers before scanning numbers, so the digits inside a PAN are
    // not mistaken for an amount.
    const withoutIds = text
      .replace(new RegExp(PAN_PATTERN.source.replace(/[$^]/g, ""), "g"), " ")
      .replace(new RegExp(TAN_PATTERN.source.replace(/[$^]/g, ""), "g"), " ")
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
      .replace(/\b194[A-Z]{1,2}\b/g, " ");

    for (const match of withoutIds.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
      const token = match[0];
      const digits = token.replace(/[^\d]/g, "");
      if (digits.length < 3) continue; // prose, not a financial claim
      if (!allow.numbers.has(numericKey(token))) {
        return {
          passed: false,
          code: "FABRICATED_AMOUNT",
          reason: `the narrative cites the figure ${token}, which is not in the evidence`,
          notes: [],
        };
      }
    }
  }

  return null;
}

export function validateInvestigation(
  result: InvestigationResult,
  bundle: EvidenceBundle,
): GuardrailVerdict {
  const notes: string[] = [];

  // 1. The engine owns classification. The agent may agree, or admit it cannot
  //    tell — it may not assert a different specific cause.
  if (
    bundle.rootCause &&
    result.finding.rootCause !== bundle.rootCause &&
    result.finding.rootCause !== "UNKNOWN"
  ) {
    return {
      passed: false,
      code: "ROOT_CAUSE_CONTRADICTION",
      reason: `the agent concluded ${result.finding.rootCause} where the deterministic engine established ${bundle.rootCause}`,
      notes,
    };
  }
  if (result.finding.rootCause === "UNKNOWN" && bundle.rootCause) {
    notes.push("the agent declined to confirm the deterministic root cause");
  }

  // 2. An internal correction must never become a deductor conversation.
  const isDeductorTrack = bundle.recovery.track === "DEDUCTOR_RECOVERY";
  if (result.communication.shouldContactDeductor && !isDeductorTrack) {
    return {
      passed: false,
      code: "CONTACT_RECOMMENDATION_INCONSISTENT",
      reason: `the agent recommended contacting the deductor on a ${bundle.recovery.track ?? "non-recovery"} case`,
      notes,
    };
  }
  if (
    DEDUCTOR_FACING_ACTIONS.includes(result.recovery.recommendedAction) &&
    !isDeductorTrack
  ) {
    return {
      passed: false,
      code: "ACTION_NOT_PERMITTED_FOR_TRACK",
      reason: `${result.recovery.recommendedAction} asks the deductor to act, but this case is on the ${bundle.recovery.track ?? "non-recovery"} track`,
      notes,
    };
  }
  if (
    isDeductorTrack &&
    !result.communication.shouldContactDeductor &&
    DEDUCTOR_FACING_ACTIONS.includes(result.recovery.recommendedAction)
  ) {
    return {
      passed: false,
      code: "CONTACT_RECOMMENDATION_INCONSISTENT",
      reason: `${result.recovery.recommendedAction} requires the deductor to act, but the agent advised against contacting them`,
      notes,
    };
  }

  // 3. Citations must point at signals the engine actually produced.
  const availableFields = new Set<string>([
    ...bundle.signals.map((s) => s.field),
    "candidateCount",
    ...(bundle.deductor ? ["deductorHistory"] : []),
  ]);
  for (const item of result.evidence) {
    if (!availableFields.has(item.field)) {
      return {
        passed: false,
        code: "EVIDENCE_FIELD_NOT_PRESENT",
        reason: `the agent cited "${item.field}", which this case has no evidence for`,
        notes,
      };
    }
  }

  // 4. Declaring uncertainty without saying what is uncertain is not useful.
  if (
    result.uncertainty.hasMaterialUncertainty &&
    result.uncertainty.reason.trim().length < 10
  ) {
    return {
      passed: false,
      code: "UNCERTAINTY_WITHOUT_REASON",
      reason: "the agent flagged material uncertainty without explaining it",
      notes,
    };
  }

  // 5. The fact fence.
  const fabricated = checkFactFence(result, bundle);
  if (fabricated) return { ...fabricated, notes };

  // Non-blocking: a different action from the engine's is allowed on the same
  // track, but it is recorded so a reviewer can see the divergence.
  if (
    bundle.recovery.deterministicAction &&
    result.recovery.recommendedAction !== bundle.recovery.deterministicAction
  ) {
    notes.push(
      `agent recommended ${result.recovery.recommendedAction}; the engine suggested ${bundle.recovery.deterministicAction}`,
    );
  }
  if (result.uncertainty.hasMaterialUncertainty) {
    notes.push("material uncertainty flagged by the agent");
  }

  return { passed: true, code: "OK", reason: "all guardrails passed", notes };
}
