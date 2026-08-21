/**
 * Hero cases — the pinned rows the live demo walks through.
 *
 * These are ordinary rows with stable IDs and hand-chosen amounts. Their defects
 * are injected by exactly the same code path as the rest of the dataset, so a
 * hero case is not a special case in the engine's eyes; it is only special in
 * that its ID and amount never change between runs.
 *
 * They are deliberate outliers by value — the demo needs the top of the recovery
 * queue to be a case worth a conversation.
 */

import type { Quarter, Section } from "@/core/domain";
import type { DefectKind } from "@/data/defects";

export interface HeroCaseSpec {
  /**
   * Stable short key used in the demo script and in tests. Deliberately NOT part
   * of any generated row: transaction references and invoice numbers must look
   * like ordinary business data, because they travel to the investigator and,
   * later, to a deductor.
   */
  key: string;
  deductorId: string;
  ledgerId: string;
  txnRef: string;
  invoiceNo: string;
  /** Invented company name. */
  deductorName: string;
  tanCity: string;
  sector: string;
  contactName: string;
  section: Section;
  quarter: Quarter;
  /** Day offset into the quarter for the payment date. Keeps dates deterministic. */
  paymentDayOffset: number;
  /** Whole rupees. */
  grossRupees: number;
  defect: DefectKind;
  /**
   * Pins the exact PAN the deductor reported, instead of letting the generic
   * corruption routine choose. The demo script quotes this value verbatim, so it
   * must not drift when the PRNG stream shifts.
   */
  reportedPanOverride?: string;
  /**
   * Pins the (wrong) rate the deductor applied, in basis points. Without this a
   * WRONG_RATE case falls back to the next lower rate in the table, which is not
   * necessarily the one the narrative describes.
   */
  appliedRateBpsOverride?: number;
  /** 0..1 — drives recovery probability in Phase 3. */
  priorCorrectionRate: number;
  avgResponseDays: number;
  /** One line for the demo script and the fixture README. */
  narrative: string;
  /** Whether the revised Q3 statement corrects this case. */
  correctedInRevisedQ3: boolean;
}

/**
 * H1 is the primary demo case: expected TDS and credited TDS are identical, so
 * the money is plainly there — it is simply sitting under a PAN one character
 * away from ours. 194H at 5% on a quarter of payment-gateway commission.
 */
export const HERO_CASES: readonly HeroCaseSpec[] = [
  {
    key: "H1",
    deductorId: "det_hero_01",
    ledgerId: "led_hero_01",
    txnRef: "TXN-202425-900001",
    invoiceNo: "NEX/2024-25/90001",
    deductorName: "Meridian Retail Solutions Pvt Ltd",
    tanCity: "MUM",
    sector: "Retail",
    contactName: "Aarti Iyer",
    section: "194H",
    quarter: 3,
    paymentDayOffset: 43, // 13 Nov 2024
    grossRupees: 85_20_000, // 5% -> Rs 4,26,000 TDS
    defect: "WRONG_PAN",
    reportedPanOverride: "AABCN1234R", // AABCN1234K with the last character wrong
    priorCorrectionRate: 0.8,
    avgResponseDays: 4,
    narrative:
      "Rs 4,26,000 of TDS is absent from our 26AS, but the deductor did file it — against PAN AABCN1234R instead of AABCN1234K.",
    correctedInRevisedQ3: true,
  },
  {
    key: "H2",
    deductorId: "det_hero_02",
    ledgerId: "led_hero_02",
    txnRef: "TXN-202425-900002",
    invoiceNo: "NEX/2024-25/90002",
    deductorName: "Auric Infra Projects Pvt Ltd",
    tanCity: "DEL",
    sector: "Infrastructure",
    contactName: "Vikram Desai",
    section: "194C",
    quarter: 3,
    paymentDayOffset: 22, // 23 Oct 2024
    grossRupees: 1_45_00_000, // 2% -> Rs 2,90,000 TDS
    defect: "NOT_FILED",
    priorCorrectionRate: 0.4,
    avgResponseDays: 12,
    narrative:
      "Rs 2,90,000 deducted on a contractor payment that the deductor never reported in any quarter.",
    correctedInRevisedQ3: true,
  },
  {
    key: "H3",
    deductorId: "det_hero_03",
    ledgerId: "led_hero_03",
    txnRef: "TXN-202425-900003",
    invoiceNo: "NEX/2024-25/90003",
    deductorName: "Cobalt Media Networks Pvt Ltd",
    tanCity: "BLR",
    sector: "Media",
    contactName: "Sneha Menon",
    section: "194J",
    quarter: 3,
    paymentDayOffset: 66, // 6 Dec 2024
    grossRupees: 38_00_000, // 10% expected -> Rs 3,80,000; deductor applied 2%
    defect: "WRONG_RATE",
    appliedRateBpsOverride: 200, // the 194C rate applied to a 194J payment
    priorCorrectionRate: 0.6,
    avgResponseDays: 7,
    narrative:
      "Rs 3,80,000 was due under 194J but the deductor deducted at the 194C rate, crediting only Rs 76,000.",
    correctedInRevisedQ3: true,
  },
  {
    key: "H4",
    deductorId: "det_hero_04",
    ledgerId: "led_hero_04",
    txnRef: "TXN-202425-900004",
    invoiceNo: "NEX/2024-25/90004",
    deductorName: "Sundara Logistics Ltd",
    tanCity: "CHE",
    sector: "Transport & Logistics",
    contactName: "Karthik Rao",
    section: "194C",
    quarter: 3,
    paymentDayOffset: 78, // 18 Dec 2024
    grossRupees: 96_00_000, // 2% -> Rs 1,92,000 TDS
    defect: "QUARTER_SHIFT",
    priorCorrectionRate: 0.5,
    avgResponseDays: 9,
    narrative:
      "Rs 1,92,000 looks missing from Q3 but was filed in Q4 of the same year — a timing difference, not a lost credit.",
    correctedInRevisedQ3: false,
  },
  {
    key: "H5",
    deductorId: "det_hero_05",
    ledgerId: "led_hero_05",
    txnRef: "TXN-202425-900005",
    invoiceNo: "NEX/2024-25/90005",
    deductorName: "Vantara Distribution Pvt Ltd",
    tanCity: "HYD",
    sector: "Wholesale & Distribution",
    contactName: "Divya Pillai",
    section: "194O",
    quarter: 3,
    paymentDayOffset: 55, // 25 Nov 2024
    grossRupees: 68_40_000, // 1% -> Rs 68,400 TDS, reported twice
    defect: "DUPLICATE",
    priorCorrectionRate: 0.7,
    avgResponseDays: 6,
    narrative:
      "Rs 68,400 appears twice in 26AS against one invoice — excess credit that would not survive scrutiny if claimed.",
    correctedInRevisedQ3: true,
  },
];

export const HERO_CASE_KEYS: readonly string[] = HERO_CASES.map((h) => h.key);
export const HERO_LEDGER_IDS: readonly string[] = HERO_CASES.map((h) => h.ledgerId);
