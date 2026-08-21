/**
 * Guardrails for a drafted communication.
 *
 * This is the last gate before a human is asked to approve something that will
 * be sent to a counterparty, so it is stricter than the Investigator's. Beyond
 * the fact fence it refuses whole *categories* of sentence a reconciliation
 * request has no business containing: deadlines, penalties, legal claims, payment
 * instructions and threats.
 *
 * A failure never gets patched up and never reaches a reviewer as "ready". It
 * becomes REVIEW_REQUIRED with a deterministic reason.
 */

import { buildFactAllowList, type EvidenceBundle } from "@/agents/investigator";
import type { CommunicationBrief } from "@/agents/communicator/brief";
import {
  BODY_WORD_LIMITS,
  EXTERNAL_REQUEST_ACTIONS,
  type CommunicationDraft,
} from "@/agents/communicator/schema";

export const COMMUNICATION_VALIDATION_CODES = [
  "OK",
  "FABRICATED_AMOUNT",
  "FABRICATED_IDENTIFIER",
  "FABRICATED_DATE",
  "FABRICATED_DEADLINE",
  "PROHIBITED_LEGAL_CLAIM",
  "PROHIBITED_PAYMENT_INSTRUCTION",
  "ACTION_NOT_EXTERNALLY_ACTIONABLE",
  "ACTION_CONTRADICTS_CASE",
  "APPROVAL_FLAG_MISSING",
  "BODY_LENGTH_OUT_OF_RANGE",
  "AMOUNT_NOT_STATED",
] as const;
export type CommunicationValidationCode =
  (typeof COMMUNICATION_VALIDATION_CODES)[number];

export interface CommunicationVerdict {
  passed: boolean;
  code: CommunicationValidationCode;
  reason: string;
  notes: string[];
}

/**
 * Phrases that must never appear in a correction request. Each is a category we
 * decided this product does not make: we ask a counterparty to fix a filing, we
 * do not set deadlines, assert liabilities or move money.
 */
const PROHIBITED_PATTERNS: ReadonlyArray<{
  code: CommunicationValidationCode;
  label: string;
  pattern: RegExp;
}> = [
  // Deadlines. Small numbers slip past the numeric fence, so they are named here.
  { code: "FABRICATED_DEADLINE", label: "a time limit", pattern: /\bwithin\s+\d+\s*(?:day|week|month|working)/i },
  { code: "FABRICATED_DEADLINE", label: "a due date", pattern: /\b(?:due date|last date|deadline|cut[- ]?off date)\b/i },
  { code: "FABRICATED_DEADLINE", label: "a dated demand", pattern: /\b(?:by|before|no later than)\s+\d{1,2}\s+\w+\s+\d{4}\b/i },
  { code: "FABRICATED_DEADLINE", label: "an urgency demand", pattern: /\b(?:immediately|at once|urgently required)\b/i },

  // Legal and punitive claims.
  { code: "PROHIBITED_LEGAL_CLAIM", label: "a penalty claim", pattern: /\b(?:penalt(?:y|ies)|late fee|interest\s+(?:will|shall|is|may)\s+(?:be|accrue)|prosecut\w*|disallow\w*)\b/i },
  { code: "PROHIBITED_LEGAL_CLAIM", label: "a threat of action", pattern: /\b(?:legal action|escalate to the (?:department|authorit)|report(?:ed)? to the (?:department|authorit)|notice under|proceedings|litigation|court)\b/i },
  { code: "PROHIBITED_LEGAL_CLAIM", label: "a statutory obligation we were not given", pattern: /\b(?:you are (?:required|obliged|liable)|as (?:required|mandated) (?:by|under)|statutor\w+ (?:obligation|requirement)|rule\s+\d+[A-Z]*\b)/i },
  { code: "PROHIBITED_LEGAL_CLAIM", label: "a claim that the credit is lost", pattern: /\b(?:permanently lost|forfeit\w*|irrecoverable|written off|cannot be recovered)\b/i },

  // Money movement. We ask for a filing correction, never a payment.
  { code: "PROHIBITED_PAYMENT_INSTRUCTION", label: "payment or banking instructions", pattern: /\b(?:bank account|account number|IFSC|NEFT|RTGS|UPI|remit\w*|wire transfer|transfer the (?:amount|sum)|pay (?:us|the amount)|refund the)\b/i },
];

/** Reference-like tokens whose digits are legitimate but not "amounts". */
function stripReferenceTokens(text: string, bundle: EvidenceBundle): string {
  const references = [
    bundle.ledger?.txnRef,
    bundle.ledger?.invoiceNo,
    bundle.taxCredit?.statementId,
  ].filter((value): value is string => Boolean(value));

  let out = text;
  for (const reference of references) {
    out = out.split(reference).join(" ");
  }
  return out;
}

function numericKey(token: string): string {
  return token.replace(/,/g, "").replace(/\.00$/, "").replace(/^0+(?=\d)/, "");
}

/** Every prose field of the draft. */
function narrative(draft: CommunicationDraft): string[] {
  return [
    draft.subject,
    draft.greeting,
    draft.body,
    draft.requestedCorrection,
    ...draft.supportingFacts,
  ];
}

export function validateCommunication(
  draft: CommunicationDraft,
  brief: CommunicationBrief,
): CommunicationVerdict {
  const notes: string[] = [];
  const bundle = brief.bundle;

  // 1. A draft is never self-approving.
  if (draft.requiresHumanApproval !== true) {
    return {
      passed: false,
      code: "APPROVAL_FLAG_MISSING",
      reason: "the draft did not mark itself as requiring human approval",
      notes,
    };
  }

  // 2. The action must be one a deductor can actually act on. An internal
  //    correction has no business becoming an email.
  if (!EXTERNAL_REQUEST_ACTIONS.includes(draft.requestedAction)) {
    return {
      passed: false,
      code: "ACTION_NOT_EXTERNALLY_ACTIONABLE",
      reason: `${draft.requestedAction} is not something the deductor can do, so it must not be sent as a request`,
      notes,
    };
  }

  // 3. And it must be the action this case calls for. A different remedy would
  //    ask the counterparty for the wrong thing.
  if (draft.requestedAction !== brief.requestedAction) {
    return {
      passed: false,
      code: "ACTION_CONTRADICTS_CASE",
      reason: `the draft asks for ${draft.requestedAction} where the case requires ${brief.requestedAction}`,
      notes,
    };
  }

  // 4. Length, in words. The schema caps characters; the brief asks for a
  //    readable business email.
  const words = draft.body.trim().split(/\s+/).length;
  if (words < BODY_WORD_LIMITS.min || words > BODY_WORD_LIMITS.max) {
    return {
      passed: false,
      code: "BODY_LENGTH_OUT_OF_RANGE",
      reason: `the body is ${words} words; it must be between ${BODY_WORD_LIMITS.min} and ${BODY_WORD_LIMITS.max}`,
      notes,
    };
  }

  // 5. Prohibited categories.
  for (const text of narrative(draft)) {
    for (const rule of PROHIBITED_PATTERNS) {
      const match = rule.pattern.exec(text);
      if (match) {
        return {
          passed: false,
          code: rule.code,
          reason: `the draft contains ${rule.label} ("${match[0].trim()}"), which a correction request must not assert`,
          notes,
        };
      }
    }
  }

  // 6. The fact fence, over the same allow-list the investigation was held to.
  const allow = buildFactAllowList(bundle);

  for (const text of narrative(draft)) {
    for (const match of text.matchAll(/\b[A-Z]{5}\d{4}[A-Z]\b/g)) {
      if (!allow.identifiers.has(match[0])) {
        return {
          passed: false,
          code: "FABRICATED_IDENTIFIER",
          reason: `the draft cites PAN ${match[0]}, which is not in the case evidence`,
          notes,
        };
      }
    }
    for (const match of text.matchAll(/\b[A-Z]{4}\d{5}[A-Z]\b/g)) {
      if (!allow.identifiers.has(match[0])) {
        return {
          passed: false,
          code: "FABRICATED_IDENTIFIER",
          reason: `the draft cites TAN ${match[0]}, which is not in the case evidence`,
          notes,
        };
      }
    }
    for (const match of text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)) {
      if (!allow.dates.has(match[0])) {
        return {
          passed: false,
          code: "FABRICATED_DATE",
          reason: `the draft cites date ${match[0]}, which is not in the case evidence`,
          notes,
        };
      }
    }

    // Identifiers and reference numbers are stripped before the numeric scan, so
    // the digits inside a PAN or an invoice number are not read as amounts.
    const scannable = stripReferenceTokens(text, bundle)
      .replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, " ")
      .replace(/\b[A-Z]{4}\d{5}[A-Z]\b/g, " ")
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
      .replace(/\b194[A-Z]{0,2}\b/g, " ");

    for (const match of scannable.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
      const token = match[0];
      if (token.replace(/[^\d]/g, "").length < 3) continue;
      if (!allow.numbers.has(numericKey(token))) {
        return {
          passed: false,
          code: "FABRICATED_AMOUNT",
          reason: `the draft cites the figure ${token}, which is not in the case evidence`,
          notes,
        };
      }
    }
  }

  // 7. A recovery request that never names the amount is not actionable. This is
  //    a completeness check, not a safety one, so it comes last.
  if (bundle.amounts.recoverable !== "0.00") {
    const rupees = bundle.amounts.recoverable.replace(/\.00$/, "");
    const mentioned = narrative(draft).some((text) =>
      text.replace(/,/g, "").includes(rupees),
    );
    if (!mentioned) {
      return {
        passed: false,
        code: "AMOUNT_NOT_STATED",
        reason: "the draft never states the amount at stake, so the deductor cannot verify the request",
        notes,
      };
    }
  }

  if (!brief.recipient.hasContact) {
    notes.push("no verified contact address on file for this deductor");
  }
  if (brief.investigation === null) {
    notes.push("drafted without an accepted investigation");
  }

  return { passed: true, code: "OK", reason: "all guardrails passed", notes };
}
