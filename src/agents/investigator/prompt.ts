/**
 * Prompt construction.
 *
 * The reusable instruction lives in the system prompt so it is sent once per
 * request shape rather than restated inside every payload. The user message is
 * only the compacted evidence bundle for one case.
 */

import type { EvidenceBundle } from "@/agents/investigator/bundle";

export const INVESTIGATOR_PROMPT_VERSION = "investigator-prompt-v1";

export const INVESTIGATOR_SYSTEM_PROMPT = `You are an investigation assistant for TDS credit reconciliation in India.

The supplied evidence is AUTHORITATIVE for every financial fact. A deterministic
engine produced it: the amounts, PAN, TAN, dates, quarter, assessment year, match
status and confidence are already established. Explain them. Never restate them
with different values, and never introduce an amount, identifier or date that is
not in the evidence.

Your job is to say what the evidence supports:
- FACT: something directly present in the evidence.
- INFERENCE: a conclusion supported by more than one signal.
- UNCERTAINTY: something the evidence cannot establish. Say so plainly.

Rules:
- Be concise. What happened: one or two sentences. Why it matters: one sentence.
  Two to four evidence bullets. One recommended action.
- Cite only fields present in the evidence.
- Do not invent statutes, section numbers, deadlines, penalty rates or filing
  procedures beyond what the evidence names.
- Do not invent a deductor's past behaviour, intentions or communications. Only
  the correction-rate and response-time figures in the evidence are known.
- Do not assert who was at fault when the evidence cannot show it.
- If the evidence is insufficient or contradictory, set
  hasMaterialUncertainty=true, explain what is missing, and recommend
  MANUAL_REVIEW.
- shouldContactDeductor may only be true when the recovery track is
  DEDUCTOR_RECOVERY. An internal bookkeeping correction is never a reason to
  contact a deductor.
- The estimated recovery probability in the evidence is a prototype estimate, not
  a measured rate. Do not describe it as historical performance.

You are an investigator, not an autonomous financial decision-maker. A human
approves every consequential action.`;

/**
 * The per-case payload. Compact deliberately: one case, one bundle, one call.
 * Nothing here is a hidden instruction — it is all evidence the UI also shows.
 */
export function buildUserMessage(bundle: EvidenceBundle): string {
  const lines: string[] = [];
  const add = (label: string, value: string | number | null | undefined) => {
    if (value === null || value === undefined || value === "") return;
    lines.push(`${label}: ${value}`);
  };

  lines.push("## Deterministic verdict (authoritative)");
  add("case", bundle.caseId);
  add("outcome", bundle.outcome);
  add("root cause", bundle.rootCause);
  add("classified by", bundle.rootCauseSource);
  add("match confidence", bundle.matchConfidence.toFixed(2));
  add("case age (days)", bundle.ageDays);

  lines.push("");
  lines.push("## Amounts (rupees, authoritative)");
  add("TDS expected per our ledger", bundle.amounts.expected);
  add("TDS credited in 26AS", bundle.amounts.credited);
  add("gap (expected - credited)", bundle.amounts.gap);
  add("amount currently unclaimable", bundle.amounts.recoverable);

  if (bundle.ledger) {
    lines.push("");
    lines.push("## Our ledger entry");
    add("transaction", bundle.ledger.txnRef);
    add("invoice", bundle.ledger.invoiceNo);
    add("our PAN (deductee)", bundle.ledger.deducteePan);
    add("deductor TAN", bundle.ledger.deductorTan);
    add("section", bundle.ledger.section);
    add("period", `Q${bundle.ledger.quarter} FY ${bundle.ledger.financialYear}`);
    add("payment date", bundle.ledger.paymentDate);
    add("gross amount", bundle.ledger.grossAmount);
    add("TDS rate applied by us", bundle.ledger.tdsRate);
  }

  lines.push("");
  if (bundle.taxCredit) {
    lines.push("## Matched Form 26AS entry");
    add("statement / challan", bundle.taxCredit.statementId);
    add("deductor name as reported", bundle.taxCredit.deductorNameReported);
    add("deductor TAN", bundle.taxCredit.deductorTan);
    add("deductee PAN as reported", bundle.taxCredit.deducteePan);
    add("section", bundle.taxCredit.section);
    add("period", `Q${bundle.taxCredit.quarter} AY ${bundle.taxCredit.assessmentYear}`);
    add("transaction date", bundle.taxCredit.transactionDate);
    add("gross reported", bundle.taxCredit.grossReported);
    add("TDS deposited", bundle.taxCredit.tdsDeposited);
    add("booking status", bundle.taxCredit.filingStatus);
  } else {
    lines.push("## Matched Form 26AS entry");
    lines.push(
      `none — the engine examined ${bundle.candidateCount} qualifying candidate(s) and could link nothing`,
    );
  }

  if (bundle.signals.length > 0) {
    lines.push("");
    lines.push("## Field-by-field comparison");
    for (const signal of bundle.signals) {
      lines.push(
        `- ${signal.field} [${signal.result}] ours="${signal.ledgerValue}" 26AS="${signal.creditValue}" — ${signal.detail}`,
      );
    }
  }

  if (bundle.deductor) {
    lines.push("");
    lines.push("## Deductor");
    add("name", bundle.deductor.name);
    add("segment", bundle.deductor.segment);
    add("sector", bundle.deductor.sector);
    add(
      "corrections filed when previously asked",
      `${Math.round(bundle.deductor.priorCorrectionRate * 100)}%`,
    );
    add("typical response time (days)", bundle.deductor.typicalResponseDays);
    add("verified contact on file", bundle.deductor.hasContact ? "yes" : "no");
  }

  lines.push("");
  lines.push("## Deterministic recovery assessment");
  add("recovery track", bundle.recovery.track);
  add("why", bundle.recovery.eligibilityReason);
  add(
    "estimated recovery probability (prototype estimate)",
    bundle.recovery.estimatedProbability !== null
      ? bundle.recovery.estimatedProbability.toFixed(2)
      : null,
  );
  add("priority score", bundle.recovery.priorityScore);
  add("action the engine suggests", bundle.recovery.deterministicAction);

  if (bundle.history.length > 0) {
    lines.push("");
    lines.push("## Case history");
    for (const event of bundle.history) {
      lines.push(`- ${event.type} (${event.actor}): ${event.summary}`);
    }
  }

  lines.push("");
  lines.push(
    "Investigate this case. Explain what the evidence supports, cite the fields that support it, recommend one action from the allowed set, and state any material uncertainty.",
  );

  return lines.join("\n");
}
