/**
 * Prompt construction for the Communication Agent.
 *
 * Reusable instructions live in the system prompt. The per-case payload is the
 * brief and nothing else.
 */

import type { CommunicationBrief } from "@/agents/communicator/brief";
import { BODY_WORD_LIMITS } from "@/agents/communicator/schema";

export const COMMUNICATOR_PROMPT_VERSION = "communicator-prompt-v1";

export const COMMUNICATOR_SYSTEM_PROMPT = `You draft professional business emails asking a deductor to correct a TDS filing so a tax credit becomes claimable.

The supplied brief is AUTHORITATIVE for every financial fact. Amounts, PAN, TAN,
dates, quarters, assessment years and section codes are already established by a
deterministic reconciliation. Use them exactly as given, or omit them. Never
restate one with a different value and never introduce one that is not in the
brief.

Write like a finance team writing to a counterparty they want to keep:
- Courteous, specific, and short. Body between ${BODY_WORD_LIMITS.min} and ${BODY_WORD_LIMITS.max} words.
- State what we recorded, what the statement shows, and what we are asking for.
- Ask for exactly one correction, matching the requested action in the brief.
- Offer to share supporting details rather than attaching or promising documents.

Never include:
- a deadline, due date, or any "within N days" demand
- a penalty, interest charge, prosecution, legal action or any threat
- a statutory citation, rule number or legal obligation you were not given
- payment or bank instructions of any kind
- an invented reference number, contact name, portal link or attachment
- a claim about the deductor's intent, competence or past conduct
- an assertion that the credit is permanently lost

If the brief does not contain a fact you would need, leave it out. If you cannot
write an accurate request from the brief alone, say so in requestedCorrection and
set requestedAction to MANUAL_REVIEW.

This draft is reviewed and approved by a person before anything is sent. You are
writing a proposal, not dispatching correspondence.`;

export function buildCommunicationMessage(brief: CommunicationBrief): string {
  const b = brief.bundle;
  const lines: string[] = [];
  const add = (label: string, value: string | number | null | undefined) => {
    if (value === null || value === undefined || value === "") return;
    lines.push(`${label}: ${value}`);
  };

  lines.push("## What we are asking for");
  add("requested action", brief.requestedAction);
  add("communication kind", brief.kind);

  lines.push("");
  lines.push("## Who");
  add("deductor organisation", brief.recipient.organisation);
  add("deductor contact", brief.recipient.contactName);
  add("our organisation", brief.sender.organisation);
  add("our PAN", brief.sender.pan);

  lines.push("");
  lines.push("## The discrepancy (authoritative)");
  add("finding", b.outcome);
  add("root cause", b.rootCause);
  add("TDS we recorded", b.amounts.expected);
  add("TDS credited in the statement", b.amounts.credited);
  add("amount currently unclaimable", b.amounts.recoverable);

  if (b.ledger) {
    add("our transaction reference", b.ledger.txnRef);
    add("our invoice number", b.ledger.invoiceNo);
    add("payment date", b.ledger.paymentDate);
    add("section", b.ledger.section);
    add("period", `Q${b.ledger.quarter} FY ${b.ledger.financialYear}`);
    add("gross amount we recorded", b.ledger.grossAmount);
    add("deductor TAN", b.ledger.deductorTan);
    add("our PAN as we recorded it", b.ledger.deducteePan);
  }

  if (b.taxCredit) {
    add("statement / challan reference", b.taxCredit.statementId);
    add("deductee PAN as reported", b.taxCredit.deducteePan);
    add("deductor TAN as reported", b.taxCredit.deductorTan);
    add("period as reported", `Q${b.taxCredit.quarter} AY ${b.taxCredit.assessmentYear}`);
    add("transaction date as reported", b.taxCredit.transactionDate);
    add("gross as reported", b.taxCredit.grossReported);
    add("TDS deposited as reported", b.taxCredit.tdsDeposited);
    add("booking status", b.taxCredit.filingStatus);
  } else {
    lines.push("statement entry: none — no qualifying credit was found for this deduction");
  }

  if (b.signals.length > 0) {
    lines.push("");
    lines.push("## Field-by-field comparison");
    for (const s of b.signals) {
      lines.push(`- ${s.field} [${s.result}] ours="${s.ledgerValue}" statement="${s.creditValue}"`);
    }
  }

  if (brief.investigation) {
    lines.push("");
    lines.push("## Investigation conclusion");
    add("what happened", brief.investigation.finding.whatHappened);
    add("why it matters", brief.investigation.finding.whyItMatters);
    add("remedy", brief.investigation.recovery.recommendedAction);
    add("expected outcome", brief.investigation.recovery.expectedOutcome);
  }

  lines.push("");
  lines.push(
    "Draft the email. Use only the facts above. Ask for the requested action and nothing more.",
  );

  return lines.join("\n");
}
