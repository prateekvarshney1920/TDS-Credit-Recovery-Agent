/**
 * CSV serialisation for the committed fixtures.
 *
 * Writing only — parsing belongs to the Phase 2 ingest path. Amounts are turned
 * into strings straight from integer paise, so no value ever passes through a
 * float on its way to a file.
 *
 * These headers are the canonical upload contract: the Phase 2 ingest and the
 * Phase 6 upload UI must accept exactly these columns.
 */

import type { LedgerEntry, TaxCreditEntry } from "@/core/domain";
import { isoDate } from "@/core/calendar";
import { bpsToRateString, paiseToRupeeString } from "@/core/money";

export const LEDGER_CSV_HEADERS = [
  "txn_ref",
  "invoice_no",
  "deductor_name",
  "deductor_tan",
  "deductee_pan",
  "invoice_date",
  "payment_date",
  "gross_amount",
  "tds_rate",
  "tds_deducted",
  "section",
  "financial_year",
  "quarter",
  "book_status",
] as const;

/**
 * Mirrors Form 26AS Part A. The statement identifies the deductor by TAN only —
 * there is no deductor PAN and no internal id in a real 26AS, and inventing one
 * would make the fixture easier to reconcile than reality.
 */
export const TAX_CREDIT_CSV_HEADERS = [
  "statement_id",
  "deductor_name",
  "deductor_tan",
  "deductee_pan",
  "transaction_date",
  "gross_amount",
  "tds_deposited",
  "section",
  "assessment_year",
  "quarter",
  "filing_status",
  "version",
] as const;

/** Quotes a field only when it needs it, and doubles embedded quotes. */
function csvField(value: string): string {
  if (/[",\r\n]/.test(value) || value !== value.trim()) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function toCsv(headers: readonly string[], rows: readonly string[][]): string {
  const lines = [headers.join(",")];
  for (const row of rows) lines.push(row.map(csvField).join(","));
  // Trailing newline: POSIX text file, and it keeps git diffs clean.
  return `${lines.join("\n")}\n`;
}

export function ledgerToCsv(entries: readonly LedgerEntry[]): string {
  return toCsv(
    LEDGER_CSV_HEADERS,
    entries.map((e) => [
      e.txnRef,
      e.invoiceNo,
      e.deductorNameRaw,
      e.deductorTanRaw,
      e.deducteePan,
      isoDate(e.invoiceDate),
      isoDate(e.paymentDate),
      paiseToRupeeString(e.grossPaise),
      bpsToRateString(e.tdsRateBps),
      paiseToRupeeString(e.tdsExpectedPaise),
      e.section,
      e.fy,
      String(e.quarter),
      e.bookStatus,
    ]),
  );
}

export function taxCreditsToCsv(entries: readonly TaxCreditEntry[]): string {
  return toCsv(
    TAX_CREDIT_CSV_HEADERS,
    entries.map((e) => [
      e.statementId,
      e.deductorNameReported,
      e.deductorTan,
      e.deducteePan,
      isoDate(e.creditDate),
      paiseToRupeeString(e.grossReportedPaise),
      paiseToRupeeString(e.tdsCreditedPaise),
      e.section,
      e.ay,
      String(e.quarter),
      e.filingStatus,
      String(e.version),
    ]),
  );
}
