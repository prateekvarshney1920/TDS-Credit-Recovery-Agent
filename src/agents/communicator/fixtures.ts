/**
 * Deterministic communication drafts for the demo and the test suite.
 *
 * Phase 5 runs entirely without a live model, so these stand in for it. They are
 * not templates in the product sense — the production path still calls the
 * gateway — they are the fixed responses a Fake/Cached gateway replays, so the
 * whole approval workflow can be exercised for free and identically every time.
 *
 * Each is composed from the brief's own facts, which is why they survive the
 * fact fence: every amount, PAN, TAN, date and reference is taken from the case.
 */

import type { CommunicationBrief } from "@/agents/communicator/brief";
import type { CommunicationDraft } from "@/agents/communicator/schema";

/** Amounts read better in prose without the trailing paise when they are nil. */
function rupees(value: string): string {
  const [whole, fraction] = value.split(".");
  const grouped = Number.parseInt(whole ?? "0", 10).toLocaleString("en-IN");
  return fraction && fraction !== "00" ? `Rs ${grouped}.${fraction}` : `Rs ${grouped}`;
}

/**
 * Builds a draft for whichever remedy the case calls for. One shape per action,
 * so a new action cannot silently fall through to a generic letter.
 */
export function deterministicDraft(brief: CommunicationBrief): CommunicationDraft | null {
  const b = brief.bundle;
  const ledger = b.ledger;
  if (!ledger) return null;

  const period = `Q${ledger.quarter} of FY ${ledger.financialYear}`;
  const amount = rupees(b.amounts.recoverable);
  const expected = rupees(b.amounts.expected);
  const credited = rupees(b.amounts.credited);
  const greeting = `Dear ${brief.recipient.contactName},`;
  const signOff = `\n\nWe would be glad to share our invoice and payment details if that helps. Thank you for your assistance.\n\nRegards,\n${brief.sender.organisation}`;

  switch (brief.requestedAction) {
    case "FILE_CORRECTION_STATEMENT_PAN":
      return {
        subject: `TDS credit reported against an incorrect PAN — ${period}, ${ledger.section}`,
        greeting,
        body:
          `We are reconciling our TDS receivable for ${period} against our Form 26AS and have found an entry that we believe relates to us but is reported against a different PAN.\n\n` +
          `Against our invoice ${ledger.invoiceNo}, we recorded TDS of ${expected} deducted under section ${ledger.section} on ${ledger.paymentDate}. Your statement shows tax of ${credited} deposited under TAN ${ledger.deductorTan} for the same payment, reported against PAN ${b.taxCredit?.deducteePan ?? ""}. Our PAN is ${ledger.deducteePan}.\n\n` +
          `Because the deductee PAN differs, ${amount} of credit does not appear against our account and we are unable to claim it. Could you please file a correction statement for this entry so the credit is reported against ${ledger.deducteePan}?` +
          signOff,
        requestedAction: "FILE_CORRECTION_STATEMENT_PAN",
        requestedCorrection: `File a correction statement changing the deductee PAN on this entry to ${ledger.deducteePan}.`,
        supportingFacts: [
          `Our invoice ${ledger.invoiceNo}, payment dated ${ledger.paymentDate}, section ${ledger.section}.`,
          `TDS we recorded: ${expected}. Tax deposited per your statement: ${credited}.`,
          `PAN reported: ${b.taxCredit?.deducteePan ?? ""}. Our PAN: ${ledger.deducteePan}.`,
          `Amount not currently claimable by us: ${amount}.`,
        ],
        tone: "PROFESSIONAL",
        requiresHumanApproval: true,
      };

    case "FILE_MISSING_TDS_RETURN":
      return {
        subject: `TDS deducted but not yet reflected in Form 26AS — ${period}, ${ledger.section}`,
        greeting,
        body:
          `We are reconciling our TDS receivable for ${period} and cannot locate a corresponding entry in our Form 26AS for one of your payments.\n\n` +
          `Against our invoice ${ledger.invoiceNo}, tax of ${expected} was deducted under section ${ledger.section} on ${ledger.paymentDate}, on a gross amount of ${rupees(ledger.grossAmount)}. We have checked the statement for this period and the adjacent one and find no entry under TAN ${ledger.deductorTan} for this payment.\n\n` +
          `As a result ${amount} of credit is not available to us. Could you confirm whether the quarterly statement covering this payment has been filed, and arrange for it to be reported against PAN ${ledger.deducteePan}?` +
          signOff,
        requestedAction: "FILE_MISSING_TDS_RETURN",
        requestedCorrection: `Confirm the filing status for ${period} and report this deduction against PAN ${ledger.deducteePan}.`,
        supportingFacts: [
          `Our invoice ${ledger.invoiceNo}, payment dated ${ledger.paymentDate}.`,
          `TDS deducted per our records: ${expected} under section ${ledger.section}.`,
          `No entry found under TAN ${ledger.deductorTan} for this payment.`,
          `Amount not currently claimable by us: ${amount}.`,
        ],
        tone: "PROFESSIONAL",
        requiresHumanApproval: true,
      };

    case "REQUEST_SHORT_AMOUNT_CORRECTION":
      return {
        subject: `TDS reported lower than deducted — ${period}, ${ledger.section}`,
        greeting,
        body:
          `We are reconciling our TDS receivable for ${period} and have found a difference between the tax we recorded and the amount reflected in our Form 26AS.\n\n` +
          `Against our invoice ${ledger.invoiceNo}, we recorded TDS of ${expected} on a gross amount of ${rupees(ledger.grossAmount)} under section ${ledger.section}, dated ${ledger.paymentDate}. Your statement shows ${credited} deposited under TAN ${ledger.deductorTan} for the same payment, on the same gross amount.\n\n` +
          `That leaves ${amount} that we are unable to claim. Could you review the amount reported for this entry and file a correction statement if it needs revising?` +
          signOff,
        requestedAction: "REQUEST_SHORT_AMOUNT_CORRECTION",
        requestedCorrection:
          "Review the tax amount reported for this entry and file a correction statement if it requires revision.",
        supportingFacts: [
          `Our invoice ${ledger.invoiceNo}, gross ${rupees(ledger.grossAmount)}, section ${ledger.section}.`,
          `TDS we recorded: ${expected}. Reported in the statement: ${credited}.`,
          `Difference not currently claimable by us: ${amount}.`,
        ],
        tone: "PROFESSIONAL",
        requiresHumanApproval: true,
      };

    case "FILE_CORRECTION_STATEMENT_TAN":
      return {
        subject: `TDS credit reported under a different TAN — ${period}, ${ledger.section}`,
        greeting,
        body:
          `We are reconciling our TDS receivable for ${period} and have found an entry that appears to relate to our payment but is reported under a different TAN from the one we have on record.\n\n` +
          `Against our invoice ${ledger.invoiceNo}, we recorded TDS of ${expected} under section ${ledger.section} on ${ledger.paymentDate}, against TAN ${ledger.deductorTan}. Your statement shows tax of ${credited} for the same payment reported under TAN ${b.taxCredit?.deductorTan ?? ""}.\n\n` +
          `The entry therefore does not reconcile to our records and ${amount} remains unclaimable. Could you confirm which entity deducted this tax and, if the reporting TAN is incorrect, file a correction statement?` +
          signOff,
        requestedAction: "FILE_CORRECTION_STATEMENT_TAN",
        requestedCorrection:
          "Confirm the deducting entity and file a correction statement if the reporting TAN is incorrect.",
        supportingFacts: [
          `Our invoice ${ledger.invoiceNo}, payment dated ${ledger.paymentDate}.`,
          `TAN we have on record: ${ledger.deductorTan}. TAN reported: ${b.taxCredit?.deductorTan ?? ""}.`,
          `TDS we recorded: ${expected}. Reported in the statement: ${credited}.`,
          `Amount not currently claimable by us: ${amount}.`,
        ],
        tone: "PROFESSIONAL",
        requiresHumanApproval: true,
      };

    case "FILE_CORRECTION_STATEMENT_PERIOD":
      return {
        subject: `TDS credit reported in the wrong period — ${period}, ${ledger.section}`,
        greeting,
        body:
          `We are reconciling our TDS receivable for ${period} and have found that a deduction relating to this period appears in our Form 26AS against a different period.\n\n` +
          `Against our invoice ${ledger.invoiceNo}, tax of ${expected} was deducted under section ${ledger.section} on ${ledger.paymentDate}. Your statement reports ${credited} under TAN ${ledger.deductorTan} for this payment, recorded against Q${b.taxCredit?.quarter ?? ledger.quarter} of AY ${b.taxCredit?.assessmentYear ?? ""}.\n\n` +
          `Because the period does not match, ${amount} of credit cannot be set off for the correct year. Could you file a correction statement so this entry is reported in the period of the payment?` +
          signOff,
        requestedAction: "FILE_CORRECTION_STATEMENT_PERIOD",
        requestedCorrection:
          "File a correction statement moving this entry to the period in which the payment was made.",
        supportingFacts: [
          `Our invoice ${ledger.invoiceNo}, payment dated ${ledger.paymentDate}, ${period}.`,
          `Reported against Q${b.taxCredit?.quarter ?? ledger.quarter} of AY ${b.taxCredit?.assessmentYear ?? ""}.`,
          `TDS we recorded: ${expected}. Reported in the statement: ${credited}.`,
          `Amount not currently claimable for the correct year: ${amount}.`,
        ],
        tone: "PROFESSIONAL",
        requiresHumanApproval: true,
      };

    case "RESOLVE_CHALLAN_AT_TRACES":
      return {
        subject: `TDS entry reported but not yet usable — ${period}, ${ledger.section}`,
        greeting,
        body:
          `We are reconciling our TDS receivable for ${period} and have found an entry for your payment that is present in our Form 26AS but not yet in a usable booking state.\n\n` +
          `Against our invoice ${ledger.invoiceNo}, tax of ${expected} was deducted under section ${ledger.section} on ${ledger.paymentDate}. Your statement shows ${credited} under TAN ${ledger.deductorTan} against challan reference ${b.taxCredit?.statementId ?? ""}, with a booking status that leaves the credit unavailable to us.\n\n` +
          `That keeps ${amount} unclaimable. Could you check the challan against the reported deductee entries and resolve the mismatch so the credit becomes available?` +
          signOff,
        requestedAction: "RESOLVE_CHALLAN_AT_TRACES",
        requestedCorrection:
          "Reconcile the challan with the reported deductee entries so the credit becomes usable.",
        supportingFacts: [
          `Our invoice ${ledger.invoiceNo}, payment dated ${ledger.paymentDate}.`,
          `Challan reference reported: ${b.taxCredit?.statementId ?? ""}.`,
          `TDS we recorded: ${expected}. Reported in the statement: ${credited}.`,
          `Amount not currently claimable by us: ${amount}.`,
        ],
        tone: "PROFESSIONAL",
        requiresHumanApproval: true,
      };

    default:
      // No deductor-facing letter exists for this remedy. The caller turns this
      // into NO_EXTERNAL_COMMUNICATION rather than inventing one.
      return null;
  }
}
