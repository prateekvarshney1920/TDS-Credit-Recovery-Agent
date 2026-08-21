/**
 * Golden dataset — hand-built edge cases.
 *
 * Small, readable, and every row chosen on purpose. These become the primary
 * test suite for the Phase 2 reconciliation engine: `expectedOutcome` is the
 * verdict the engine must reach, and `expectedRootCause` is the classification
 * that must follow.
 *
 * Deliberately NOT run through `validateDataset` — several cases carry malformed
 * or missing identifiers on purpose, which is exactly what makes them useful.
 *
 * Amounts are round numbers so a human can verify the arithmetic by eye.
 */

import type {
  Deductor,
  GroundTruthDefect,
  LedgerEntry,
  MatchOutcome,
  Quarter,
  Section,
  TaxCreditEntry,
} from "@/core/domain";
import { SECTION_RATE_BPS } from "@/core/domain";
import { assessmentYearFor, quarterBounds, addDays } from "@/core/calendar";
import { rupeesToPaise, tdsAtBps } from "@/core/money";

const FY = "2024-25";
const AY = assessmentYearFor(FY);
const OUR_PAN = "AABCN1234K";

// ─── Deductors used by the golden cases ──────────────────────────────────────

function deductor(
  id: string,
  name: string,
  tan: string,
  sisterTan: string,
): Deductor {
  return {
    id,
    name,
    normalizedName: name.toUpperCase(),
    pan: null,
    tan,
    sisterTan,
    contactName: "Accounts Payable",
    contactEmail: `accounts@${id}.example`,
    segment: "MID",
    sector: "Golden fixture",
    priorCorrectionRate: 0.5,
    avgResponseDays: 7,
  };
}

export const GOLDEN_DEDUCTORS: readonly Deductor[] = [
  deductor("det_g01", "Kestrel Consulting Pvt Ltd", "MUMK10001A", "DELK10002B"),
  deductor("det_g02", "Orion Textiles Ltd", "DELO20001C", "BLRO20002D"),
  deductor("det_g03", "Saffron Agritech LLP", "BLRS30001E", "CHES30002F"),
  deductor("det_g04", "Quartz Engineering Works Pvt Ltd", "CHEQ40001G", "HYDQ40002H"),
  deductor("det_g05", "Nimbus Infotech Pvt Ltd", "HYDN50001J", "PNEN50002K"),
  deductor("det_g06", "Trident Pharma Ltd", "PNET60001L", "MUMT60002M"),
];

const DEDUCTOR_BY_ID = new Map(GOLDEN_DEDUCTORS.map((d) => [d.id, d]));

// ─── Row builders ────────────────────────────────────────────────────────────

/** Day 20 of the quarter — arbitrary but fixed, so dates never drift. */
function quarterDate(quarter: Quarter, dayOffset = 20): Date {
  return addDays(quarterBounds(FY, quarter).start, dayOffset);
}

interface LedgerInput {
  id: string;
  deductorId: string;
  section: Section;
  quarter: Quarter;
  grossRupees: number;
  /** Overrides for the deliberately broken cases. */
  nameRaw?: string;
  tanRaw?: string;
  deducteePan?: string;
  rateBpsOverride?: number;
  bookStatus?: LedgerEntry["bookStatus"];
  gtDefect: GroundTruthDefect;
}

function ledgerRow(input: LedgerInput): LedgerEntry {
  const d = DEDUCTOR_BY_ID.get(input.deductorId);
  if (!d) throw new Error(`Unknown golden deductor: ${input.deductorId}`);
  const rateBps = input.rateBpsOverride ?? SECTION_RATE_BPS[input.section];
  const grossPaise = rupeesToPaise(input.grossRupees);
  const paymentDate = quarterDate(input.quarter);

  return {
    id: input.id,
    txnRef: `TXN-${input.id.toUpperCase()}`,
    invoiceNo: `NEX/${FY}/${input.id.slice(-3)}`,
    deductorId: d.id,
    deductorNameRaw: input.nameRaw ?? d.name,
    deductorTanRaw: input.tanRaw ?? d.tan,
    deducteePan: input.deducteePan ?? OUR_PAN,
    invoiceDate: addDays(paymentDate, -30),
    paymentDate,
    grossPaise,
    tdsRateBps: rateBps,
    tdsExpectedPaise: tdsAtBps(grossPaise, rateBps),
    section: input.section,
    fy: FY,
    quarter: input.quarter,
    bookStatus: input.bookStatus ?? "BOOKED",
    gtDefect: input.gtDefect,
  };
}

interface CreditInput {
  id: string;
  deductorId: string;
  section: Section;
  quarter: Quarter;
  grossRupees: number;
  /** Whole rupees. Defaults to gross x section rate. */
  tdsRupees?: number;
  /** Extra paise added to the TDS, for sub-rupee tolerance cases. */
  tdsPaiseDelta?: bigint;
  deducteePan?: string;
  tanOverride?: string;
  nameReported?: string;
  filingStatus?: TaxCreditEntry["filingStatus"];
  ayOverride?: string;
  gtDefect: GroundTruthDefect;
  gtLedgerId: string | null;
}

function creditRow(input: CreditInput): TaxCreditEntry {
  const d = DEDUCTOR_BY_ID.get(input.deductorId);
  if (!d) throw new Error(`Unknown golden deductor: ${input.deductorId}`);
  const grossPaise = rupeesToPaise(input.grossRupees);
  const base =
    input.tdsRupees !== undefined
      ? rupeesToPaise(input.tdsRupees)
      : tdsAtBps(grossPaise, SECTION_RATE_BPS[input.section]);

  return {
    id: input.id,
    statementId: `GOLD-${input.id.toUpperCase()}`,
    deductorNameReported: input.nameReported ?? d.name,
    deductorTan: input.tanOverride ?? d.tan,
    deducteePan: input.deducteePan ?? OUR_PAN,
    // Same day as the ledger payment date. A fixture claiming to be an exact
    // match must actually agree on the transaction date too.
    creditDate: quarterDate(input.quarter),
    grossReportedPaise: grossPaise,
    tdsCreditedPaise: base + (input.tdsPaiseDelta ?? 0n),
    section: input.section,
    ay: input.ayOverride ?? AY,
    quarter: input.quarter,
    filingStatus: input.filingStatus ?? "F",
    version: 1,
    gtDefect: input.gtDefect,
    gtLedgerId: input.gtLedgerId,
  };
}

// ─── The cases ───────────────────────────────────────────────────────────────

export interface GoldenCase {
  id: string;
  title: string;
  /** The verdict the Phase 2 engine must reach for `ledger`. */
  expectedOutcome: MatchOutcome;
  /** The classification that must follow. "CLEAN" when there is no defect. */
  expectedRootCause: GroundTruthDefect;
  /** Null for credit-only cases, where there is nothing in our book to match. */
  ledger: LedgerEntry | null;
  credits: TaxCreditEntry[];
  notes: string;
}

export const GOLDEN_CASES: readonly GoldenCase[] = [
  {
    id: "G01",
    title: "Exact match",
    expectedOutcome: "MATCHED",
    expectedRootCause: "CLEAN",
    ledger: ledgerRow({ id: "led_g01", deductorId: "det_g01", section: "194J", quarter: 1, grossRupees: 1_00_000, gtDefect: "CLEAN" }),
    credits: [creditRow({ id: "tcr_g01", deductorId: "det_g01", section: "194J", quarter: 1, grossRupees: 1_00_000, gtDefect: "CLEAN", gtLedgerId: "led_g01" })],
    notes: "TAN, PAN, section, quarter and amount all agree. Rs 10,000 on Rs 1,00,000 at 10%.",
  },
  {
    id: "G02",
    title: "Rounding tolerance — 40 paise apart",
    expectedOutcome: "MATCHED",
    expectedRootCause: "CLEAN",
    ledger: ledgerRow({ id: "led_g02", deductorId: "det_g01", section: "194J", quarter: 1, grossRupees: 2_00_000, gtDefect: "CLEAN" }),
    credits: [creditRow({ id: "tcr_g02", deductorId: "det_g01", section: "194J", quarter: 1, grossRupees: 2_00_000, tdsPaiseDelta: 40n, gtDefect: "CLEAN", gtLedgerId: "led_g02" })],
    notes: "Sub-rupee difference must not open a case.",
  },
  {
    id: "G03",
    title: "Rounding tolerance — exactly one rupee apart",
    expectedOutcome: "MATCHED",
    expectedRootCause: "CLEAN",
    ledger: ledgerRow({ id: "led_g03", deductorId: "det_g01", section: "194C", quarter: 2, grossRupees: 5_00_000, gtDefect: "CLEAN" }),
    credits: [creditRow({ id: "tcr_g03", deductorId: "det_g01", section: "194C", quarter: 2, grossRupees: 5_00_000, tdsPaiseDelta: -100n, gtDefect: "CLEAN", gtLedgerId: "led_g03" })],
    notes: "The boundary of the Rs 1 tolerance. Rs 10,000 expected, Rs 9,999 credited.",
  },
  {
    id: "G04",
    title: "Partial credit — 30% short",
    expectedOutcome: "PARTIAL_CREDIT",
    expectedRootCause: "SHORT_AMOUNT_REPORTED",
    ledger: ledgerRow({ id: "led_g04", deductorId: "det_g02", section: "194J", quarter: 2, grossRupees: 4_00_000, gtDefect: "SHORT_AMOUNT_REPORTED" }),
    credits: [creditRow({ id: "tcr_g04", deductorId: "det_g02", section: "194J", quarter: 2, grossRupees: 2_80_000, tdsRupees: 28_000, gtDefect: "SHORT_AMOUNT_REPORTED", gtLedgerId: "led_g04" })],
    notes: "Rs 40,000 expected, Rs 28,000 credited. Gap Rs 12,000.",
  },
  {
    id: "G05",
    title: "Wrong rate applied — 194C rate on a 194J payment",
    expectedOutcome: "PARTIAL_CREDIT",
    expectedRootCause: "RATE_APPLIED_INCORRECTLY",
    ledger: ledgerRow({ id: "led_g05", deductorId: "det_g02", section: "194J", quarter: 3, grossRupees: 10_00_000, gtDefect: "RATE_APPLIED_INCORRECTLY" }),
    credits: [creditRow({ id: "tcr_g05", deductorId: "det_g02", section: "194J", quarter: 3, grossRupees: 10_00_000, tdsRupees: 20_000, gtDefect: "RATE_APPLIED_INCORRECTLY", gtLedgerId: "led_g05" })],
    notes: "Rs 1,00,000 expected at 10%; Rs 20,000 credited at 2%. Gross agrees exactly, which is the tell.",
  },
  {
    id: "G06",
    title: "Excess credit — more reported than we booked",
    expectedOutcome: "AMOUNT_MISMATCH",
    expectedRootCause: "OUR_LEDGER_ERROR",
    ledger: ledgerRow({ id: "led_g06", deductorId: "det_g02", section: "194C", quarter: 3, grossRupees: 1_00_000, gtDefect: "OUR_LEDGER_ERROR" }),
    credits: [creditRow({ id: "tcr_g06", deductorId: "det_g02", section: "194C", quarter: 3, grossRupees: 1_50_000, gtDefect: "OUR_LEDGER_ERROR", gtLedgerId: "led_g06" })],
    notes: "Rs 2,000 booked, Rs 3,000 credited. Excess credit is a risk, not a recovery.",
  },
  {
    id: "G07",
    title: "Quarter shift — filed one quarter late, same year",
    expectedOutcome: "PERIOD_MISMATCH",
    expectedRootCause: "QUARTER_SHIFT_TIMING",
    ledger: ledgerRow({ id: "led_g07", deductorId: "det_g03", section: "194C", quarter: 2, grossRupees: 8_00_000, gtDefect: "QUARTER_SHIFT_TIMING" }),
    credits: [creditRow({ id: "tcr_g07", deductorId: "det_g03", section: "194C", quarter: 3, grossRupees: 8_00_000, gtDefect: "QUARTER_SHIFT_TIMING", gtLedgerId: "led_g07" })],
    notes: "Amount and identifiers agree; only the quarter moved. Same AY, so the credit is still claimable.",
  },
  {
    id: "G08",
    title: "Cross-year period mismatch",
    expectedOutcome: "PERIOD_MISMATCH",
    expectedRootCause: "QUARTER_SHIFT_TIMING",
    ledger: ledgerRow({ id: "led_g08", deductorId: "det_g03", section: "194C", quarter: 4, grossRupees: 6_00_000, gtDefect: "QUARTER_SHIFT_TIMING" }),
    credits: [creditRow({ id: "tcr_g08", deductorId: "det_g03", section: "194C", quarter: 4, grossRupees: 6_00_000, ayOverride: "2026-27", gtDefect: "QUARTER_SHIFT_TIMING", gtLedgerId: "led_g08" })],
    notes: "Filed against the wrong assessment year — unlike G07 this one is not claimable without a correction.",
  },
  {
    id: "G09",
    title: "PAN mismatch — one character out",
    expectedOutcome: "PAN_MISMATCH",
    expectedRootCause: "DEDUCTOR_WRONG_PAN",
    ledger: ledgerRow({ id: "led_g09", deductorId: "det_g04", section: "194H", quarter: 3, grossRupees: 20_00_000, gtDefect: "DEDUCTOR_WRONG_PAN" }),
    credits: [creditRow({ id: "tcr_g09", deductorId: "det_g04", section: "194H", quarter: 3, grossRupees: 20_00_000, deducteePan: "AABCN1234R", gtDefect: "DEDUCTOR_WRONG_PAN", gtLedgerId: "led_g09" })],
    notes: "The hero shape: money present, filed under AABCN1234R instead of AABCN1234K.",
  },
  {
    id: "G10",
    title: "PAN mismatch — two characters out",
    expectedOutcome: "PAN_MISMATCH",
    expectedRootCause: "DEDUCTOR_WRONG_PAN",
    ledger: ledgerRow({ id: "led_g10", deductorId: "det_g04", section: "194H", quarter: 3, grossRupees: 12_00_000, gtDefect: "DEDUCTOR_WRONG_PAN" }),
    credits: [creditRow({ id: "tcr_g10", deductorId: "det_g04", section: "194H", quarter: 3, grossRupees: 12_00_000, deducteePan: "AABCN7234R", gtDefect: "DEDUCTOR_WRONG_PAN", gtLedgerId: "led_g10" })],
    notes: "At the edge of the two-character tolerance. Tightening the threshold must turn this into MISSING_CREDIT, not a silent wrong link.",
  },
  {
    id: "G11",
    title: "PAN belongs to an unrelated taxpayer",
    expectedOutcome: "MISSING_CREDIT",
    expectedRootCause: "DEDUCTOR_NOT_FILED",
    ledger: ledgerRow({ id: "led_g11", deductorId: "det_g04", section: "194H", quarter: 4, grossRupees: 9_00_000, gtDefect: "DEDUCTOR_NOT_FILED" }),
    credits: [creditRow({ id: "tcr_g11", deductorId: "det_g04", section: "194H", quarter: 4, grossRupees: 9_00_000, deducteePan: "ZZXYQ9876W", gtDefect: "DEDUCTOR_NOT_FILED", gtLedgerId: null })],
    notes: "Six characters different — this credit is somebody else's. The engine must not claim it.",
  },
  {
    id: "G12",
    title: "TAN mismatch — unrelated TAN",
    expectedOutcome: "TAN_MISMATCH",
    expectedRootCause: "DEDUCTOR_WRONG_TAN",
    ledger: ledgerRow({ id: "led_g12", deductorId: "det_g05", section: "194J", quarter: 1, grossRupees: 3_00_000, gtDefect: "DEDUCTOR_WRONG_TAN" }),
    credits: [creditRow({ id: "tcr_g12", deductorId: "det_g05", section: "194J", quarter: 1, grossRupees: 3_00_000, tanOverride: "JAIX99999Z", gtDefect: "DEDUCTOR_WRONG_TAN", gtLedgerId: "led_g12" })],
    notes: "Name and amount match, TAN does not. Identity has to be re-established from the name.",
  },
  {
    id: "G13",
    title: "Sister TAN — same group, wrong entity filed",
    expectedOutcome: "TAN_MISMATCH",
    expectedRootCause: "DEDUCTOR_WRONG_TAN",
    ledger: ledgerRow({ id: "led_g13", deductorId: "det_g05", section: "194J", quarter: 2, grossRupees: 5_00_000, gtDefect: "DEDUCTOR_WRONG_TAN" }),
    credits: [creditRow({ id: "tcr_g13", deductorId: "det_g05", section: "194J", quarter: 2, grossRupees: 5_00_000, tanOverride: "PNEN50002K", gtDefect: "DEDUCTOR_WRONG_TAN", gtLedgerId: "led_g13" })],
    notes: "The TAN is the deductor's own sister TAN, so the deductor name still matches exactly.",
  },
  {
    id: "G14",
    title: "Duplicate credit — reported twice",
    expectedOutcome: "DUPLICATE_CREDIT",
    expectedRootCause: "DEDUCTOR_DOUBLE_REPORTED",
    ledger: ledgerRow({ id: "led_g14", deductorId: "det_g06", section: "194O", quarter: 2, grossRupees: 7_00_000, gtDefect: "DEDUCTOR_DOUBLE_REPORTED" }),
    credits: [
      creditRow({ id: "tcr_g14a", deductorId: "det_g06", section: "194O", quarter: 2, grossRupees: 7_00_000, gtDefect: "DEDUCTOR_DOUBLE_REPORTED", gtLedgerId: "led_g14" }),
      creditRow({ id: "tcr_g14b", deductorId: "det_g06", section: "194O", quarter: 2, grossRupees: 7_00_000, gtDefect: "DEDUCTOR_DOUBLE_REPORTED", gtLedgerId: "led_g14" }),
    ],
    notes: "One invoice, two challans. Exactly one row may be linked; the other is excess.",
  },
  {
    id: "G15",
    title: "Missing credit — never filed",
    expectedOutcome: "MISSING_CREDIT",
    expectedRootCause: "DEDUCTOR_NOT_FILED",
    ledger: ledgerRow({ id: "led_g15", deductorId: "det_g06", section: "194C", quarter: 3, grossRupees: 25_00_000, gtDefect: "DEDUCTOR_NOT_FILED" }),
    credits: [],
    notes: "No candidate anywhere. Confidence in the absence is total.",
  },
  {
    id: "G16",
    title: "Unclaimed credit — in 26AS, never booked",
    expectedOutcome: "UNCLAIMED_CREDIT",
    expectedRootCause: "OUR_LEDGER_ERROR",
    ledger: null,
    credits: [creditRow({ id: "tcr_g16", deductorId: "det_g01", section: "194H", quarter: 4, grossRupees: 4_00_000, gtDefect: "OUR_LEDGER_ERROR", gtLedgerId: null })],
    notes: "Money we are owed and never recorded. Found by the same pass, at no extra cost.",
  },
  {
    id: "G17",
    title: "Challan unmatched at TRACES",
    expectedOutcome: "CHALLAN_UNMATCHED",
    expectedRootCause: "CHALLAN_UNMATCHED_AT_TRACES",
    ledger: ledgerRow({ id: "led_g17", deductorId: "det_g01", section: "194J", quarter: 3, grossRupees: 6_00_000, gtDefect: "CHALLAN_UNMATCHED_AT_TRACES" }),
    credits: [creditRow({ id: "tcr_g17", deductorId: "det_g01", section: "194J", quarter: 3, grossRupees: 6_00_000, filingStatus: "U", gtDefect: "CHALLAN_UNMATCHED_AT_TRACES", gtLedgerId: "led_g17" })],
    notes: "The amount is right but status U means the credit is not yet usable.",
  },
  {
    id: "G18",
    title: "Overbooked challan",
    expectedOutcome: "CHALLAN_UNMATCHED",
    expectedRootCause: "CHALLAN_UNMATCHED_AT_TRACES",
    ledger: ledgerRow({ id: "led_g18", deductorId: "det_g02", section: "194C", quarter: 4, grossRupees: 15_00_000, gtDefect: "CHALLAN_UNMATCHED_AT_TRACES" }),
    credits: [creditRow({ id: "tcr_g18", deductorId: "det_g02", section: "194C", quarter: 4, grossRupees: 15_00_000, filingStatus: "O", gtDefect: "CHALLAN_UNMATCHED_AT_TRACES", gtLedgerId: "led_g18" })],
    notes: "Status O — the deductor claimed more against the challan than they deposited.",
  },
  {
    id: "G19",
    title: "Multiple candidates — one exact, one near",
    expectedOutcome: "MATCHED",
    expectedRootCause: "CLEAN",
    ledger: ledgerRow({ id: "led_g19", deductorId: "det_g03", section: "194J", quarter: 1, grossRupees: 1_00_000, gtDefect: "CLEAN" }),
    credits: [
      creditRow({ id: "tcr_g19a", deductorId: "det_g03", section: "194J", quarter: 1, grossRupees: 1_00_000, gtDefect: "CLEAN", gtLedgerId: "led_g19" }),
      creditRow({ id: "tcr_g19b", deductorId: "det_g03", section: "194J", quarter: 1, grossRupees: 1_10_000, gtDefect: "OUR_LEDGER_ERROR", gtLedgerId: null }),
    ],
    notes: "A clear winner and a distractor. The exact row must win and the other must not be consumed.",
  },
  {
    id: "G20",
    title: "Ambiguous fuzzy match — two equidistant candidates",
    expectedOutcome: "UNRESOLVED",
    expectedRootCause: "UNKNOWN",
    ledger: ledgerRow({ id: "led_g20", deductorId: "det_g04", section: "194C", quarter: 2, grossRupees: 10_00_000, gtDefect: "UNKNOWN" }),
    credits: [
      creditRow({ id: "tcr_g20a", deductorId: "det_g04", section: "194C", quarter: 2, grossRupees: 9_50_000, gtDefect: "UNKNOWN", gtLedgerId: null }),
      creditRow({ id: "tcr_g20b", deductorId: "det_g04", section: "194C", quarter: 2, grossRupees: 10_50_000, gtDefect: "UNKNOWN", gtLedgerId: null }),
    ],
    notes: "Both candidates are Rs 1,000 of TDS away in opposite directions. Guessing is worse than asking a human.",
  },
  {
    id: "G21",
    title: "Same amount, different deductors",
    expectedOutcome: "MATCHED",
    expectedRootCause: "CLEAN",
    ledger: ledgerRow({ id: "led_g21", deductorId: "det_g05", section: "194C", quarter: 3, grossRupees: 2_50_000, gtDefect: "CLEAN" }),
    credits: [
      creditRow({ id: "tcr_g21a", deductorId: "det_g05", section: "194C", quarter: 3, grossRupees: 2_50_000, gtDefect: "CLEAN", gtLedgerId: "led_g21" }),
      creditRow({ id: "tcr_g21b", deductorId: "det_g06", section: "194C", quarter: 3, grossRupees: 2_50_000, gtDefect: "OUR_LEDGER_ERROR", gtLedgerId: null }),
    ],
    notes: "Identical amounts and quarter, different TANs. Amount alone must never carry a link.",
  },
  {
    id: "G22",
    title: "Same deductor, same amount, different quarters",
    expectedOutcome: "MATCHED",
    expectedRootCause: "CLEAN",
    ledger: ledgerRow({ id: "led_g22", deductorId: "det_g06", section: "194J", quarter: 1, grossRupees: 3_50_000, gtDefect: "CLEAN" }),
    credits: [
      creditRow({ id: "tcr_g22a", deductorId: "det_g06", section: "194J", quarter: 1, grossRupees: 3_50_000, gtDefect: "CLEAN", gtLedgerId: "led_g22" }),
      creditRow({ id: "tcr_g22b", deductorId: "det_g06", section: "194J", quarter: 4, grossRupees: 3_50_000, gtDefect: "OUR_LEDGER_ERROR", gtLedgerId: null }),
    ],
    notes: "A recurring retainer. The quarter has to break the tie.",
  },
  {
    id: "G23",
    title: "Missing PAN on the credit row",
    expectedOutcome: "UNRESOLVED",
    expectedRootCause: "UNKNOWN",
    ledger: ledgerRow({ id: "led_g23", deductorId: "det_g01", section: "194H", quarter: 2, grossRupees: 4_50_000, gtDefect: "UNKNOWN" }),
    credits: [creditRow({ id: "tcr_g23", deductorId: "det_g01", section: "194H", quarter: 2, grossRupees: 4_50_000, deducteePan: "", gtDefect: "UNKNOWN", gtLedgerId: null })],
    notes: "Deliberately malformed input: a blank deductee PAN must be flagged, never silently treated as ours.",
  },
  {
    id: "G24",
    title: "Missing TAN on the credit row",
    expectedOutcome: "UNRESOLVED",
    expectedRootCause: "UNKNOWN",
    ledger: ledgerRow({ id: "led_g24", deductorId: "det_g02", section: "194C", quarter: 1, grossRupees: 7_50_000, gtDefect: "UNKNOWN" }),
    credits: [creditRow({ id: "tcr_g24", deductorId: "det_g02", section: "194C", quarter: 1, grossRupees: 7_50_000, tanOverride: "", gtDefect: "UNKNOWN", gtLedgerId: null })],
    notes: "No TAN means no deductor identity. The row cannot be blocked or matched on identity at all.",
  },
  {
    id: "G25",
    title: "Duplicate ledger row — we booked the same invoice twice",
    expectedOutcome: "MISSING_CREDIT",
    expectedRootCause: "DUPLICATE_LEDGER_ENTRY",
    ledger: ledgerRow({ id: "led_g25b", deductorId: "det_g03", section: "194J", quarter: 3, grossRupees: 2_00_000, gtDefect: "DUPLICATE_LEDGER_ENTRY" }),
    credits: [],
    notes: "The mirror image of G14: two ledger rows, one credit. Nothing to recover — the fix is in our books.",
  },
  {
    id: "G26",
    title: "Malformed deductor name",
    expectedOutcome: "MATCHED",
    expectedRootCause: "CLEAN",
    ledger: ledgerRow({ id: "led_g26", deductorId: "det_g04", section: "194Q", quarter: 4, grossRupees: 50_00_000, nameRaw: "  quartz engg. works pvt. ltd  ", gtDefect: "CLEAN" }),
    credits: [creditRow({ id: "tcr_g26", deductorId: "det_g04", section: "194Q", quarter: 4, grossRupees: 50_00_000, nameReported: "QUARTZ ENGINEERING WORKS PRIVATE LIMITED", gtDefect: "CLEAN", gtLedgerId: "led_g26" })],
    notes: "Casing, abbreviation, punctuation and padding all differ. The TAN carries the identity; the name must not break the match.",
  },
];

/** The sibling ledger row for G25, so the duplicate has something to duplicate. */
export const GOLDEN_EXTRA_LEDGER: readonly LedgerEntry[] = [
  ledgerRow({ id: "led_g25a", deductorId: "det_g03", section: "194J", quarter: 3, grossRupees: 2_00_000, gtDefect: "CLEAN" }),
];

export const GOLDEN_EXTRA_CREDITS: readonly TaxCreditEntry[] = [
  creditRow({ id: "tcr_g25", deductorId: "det_g03", section: "194J", quarter: 3, grossRupees: 2_00_000, gtDefect: "CLEAN", gtLedgerId: "led_g25a" }),
];

/** Flat view for CSV emission and, in Phase 2, for feeding the engine. */
export function goldenDataset(): {
  deductors: readonly Deductor[];
  ledger: LedgerEntry[];
  credits: TaxCreditEntry[];
} {
  const ledger: LedgerEntry[] = [...GOLDEN_EXTRA_LEDGER];
  const credits: TaxCreditEntry[] = [];
  for (const c of GOLDEN_CASES) {
    if (c.ledger) ledger.push(c.ledger);
    credits.push(...c.credits);
  }
  credits.push(...GOLDEN_EXTRA_CREDITS);
  ledger.sort((a, b) => a.id.localeCompare(b.id));
  credits.sort((a, b) => a.id.localeCompare(b.id));
  return { deductors: GOLDEN_DEDUCTORS, ledger, credits };
}
