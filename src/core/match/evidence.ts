/**
 * Signal computation for one (ledger row, credit row) pair.
 *
 * Deliberately split in two:
 *
 *   scoreCandidate()  numbers and enums only, no string building. This runs on
 *                     every blocked pair — hundreds of thousands of them — so it
 *                     allocates almost nothing.
 *   buildEvidence()   the human-readable signal list. Built only for candidates
 *                     the engine actually keeps, because evidence exists to be
 *                     read by a person or by the Phase 4 Investigator.
 *
 * Everything is pure arithmetic and string comparison, and the score is always
 * reconstructible from the facts it was derived from.
 */

import { characterDifference, isValidPan, isValidTan } from "@/core/domain";
import { isoDate } from "@/core/calendar";
import { nameSimilarity, normalizeCompanyName } from "@/core/normalize";
import { paiseToRupeeString, tdsAtBps } from "@/core/money";
import {
  DATE_PROXIMITY_SCORES,
  MAX_PAN_NEAR_MISS,
  MAX_QUARTER_DISTANCE,
  MIN_NAME_SIMILARITY,
  PAN_NEAR_MISS_SCORE,
  PERIOD_SCORES,
  SIGNAL_WEIGHTS,
  TAN_VIA_NAME_SCORE,
  TDS_TOLERANCE_PAISE,
} from "@/core/match/config";
import type {
  Candidate,
  EngineCreditRow,
  EngineLedgerRow,
  Evidence,
  EvidenceSignal,
  SignalResult,
  VetoReason,
} from "@/core/match/types";

const MS_PER_DAY = 86_400_000;

function absDiff(a: bigint, b: bigint): bigint {
  return a > b ? a - b : b - a;
}

function signal(
  field: EvidenceSignal["field"],
  result: SignalResult,
  weight: number,
  score: number,
  ledgerValue: string,
  creditValue: string,
  detail: string,
): EvidenceSignal {
  return { field, result, weight, score, ledgerValue, creditValue, detail };
}

/** Compact facts about a pair. No strings, so it stays cheap at scale. */
export interface CandidateFacts {
  panResult: SignalResult;
  panDiff: number;
  panScore: number;
  tanResult: SignalResult;
  tanScore: number;
  nameSimilarity: number;
  tdsResult: SignalResult;
  tdsScore: number;
  grossResult: SignalResult;
  grossScore: number;
  grossConsistentAtOurRate: boolean;
  dayGap: number;
  dateResult: SignalResult;
  dateScore: number;
  periodResult: SignalResult;
  periodScore: number;
  quarterDistance: number;
  expectedAy: string;
  sectionExact: boolean;
  filingUsable: boolean;
  score: number;
  veto?: VetoReason;
}

/** "2024-25" -> "2025-26", without constructing a Date. */
function assessmentYearOf(fy: string): string {
  const start = Number(fy.slice(0, 4)) + 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/**
 * Score a pair and decide whether any hard rule vetoes it.
 *
 * The vetoes are the safety rails. Each encodes a domain fact where a high
 * arithmetic score would otherwise justify a link that is plainly wrong:
 *
 *  - a valid PAN more than two characters from ours is somebody else's credit
 *  - a TAN that disagrees while the deductor name is also unrelated is a
 *    different deductor, so amount agreement alone must not carry the link
 *  - a credit two or more quarters away is a different transaction, not a lag
 *  - a credit row missing its TAN or PAN cannot be validated, so it must not be
 *    silently consumed
 *  - an inexact amount on a different date has nothing tying it to this invoice
 *  - an excess credit that no coherent story explains is not our invoice
 *  - identity with no amount and no gross agreement identifies *who*, never
 *    *which* invoice
 */
export function scoreCandidate(
  ledger: EngineLedgerRow,
  credit: EngineCreditRow,
): CandidateFacts {
  let veto: VetoReason | undefined;

  // ── Deductee PAN — is this credit ours at all ────────────────────────────
  const panDiff = characterDifference(ledger.deducteePan, credit.deducteePan);
  const panMissing = credit.deducteePan.length === 0;
  const panValid = isValidPan(credit.deducteePan);
  let panResult: SignalResult;
  let panScore: number;

  if (panMissing || !panValid) {
    panResult = panMissing ? "missing" : "malformed";
    panScore = 0;
    veto = "MALFORMED_CREDIT_IDENTIFIER";
  } else if (panDiff === 0) {
    panResult = "exact";
    panScore = 1;
  } else if (panDiff <= MAX_PAN_NEAR_MISS) {
    panResult = "near_miss";
    panScore = PAN_NEAR_MISS_SCORE[panDiff] ?? 0;
  } else {
    panResult = "different";
    panScore = 0;
    veto = veto ?? "PAN_BELONGS_TO_ANOTHER_TAXPAYER";
  }

  // ── Deductor identity: TAN, rescued by name where the TAN disagrees ──────
  const similarity = nameSimilarity(ledger.deductorNameRaw, credit.deductorNameReported);
  const tanMissing = credit.deductorTan.length === 0;
  const tanValid = isValidTan(credit.deductorTan);
  let tanResult: SignalResult;
  let tanScore: number;

  if (tanMissing || !tanValid) {
    tanResult = tanMissing ? "missing" : "malformed";
    tanScore = 0;
    veto = veto ?? "MALFORMED_CREDIT_IDENTIFIER";
  } else if (ledger.deductorTanRaw === credit.deductorTan) {
    tanResult = "exact";
    tanScore = 1;
  } else if (similarity >= MIN_NAME_SIMILARITY) {
    tanResult = "different";
    tanScore = TAN_VIA_NAME_SCORE;
  } else {
    tanResult = "different";
    tanScore = 0;
    veto = veto ?? "DEDUCTOR_IDENTITY_UNRELATED";
  }

  // ── TDS amount ───────────────────────────────────────────────────────────
  const expected = ledger.tdsExpectedPaise;
  const credited = credit.tdsCreditedPaise;
  const tdsDelta = absDiff(expected, credited);
  let tdsResult: SignalResult;
  let tdsScore: number;

  if (tdsDelta === 0n) {
    tdsResult = "exact";
    tdsScore = 1;
  } else if (tdsDelta <= TDS_TOLERANCE_PAISE) {
    tdsResult = "within_tolerance";
    tdsScore = 0.95;
  } else {
    // Graded by ratio, so a 5% difference scores far above an 80% shortfall.
    const larger = expected > credited ? expected : credited;
    const smaller = expected > credited ? credited : expected;
    const ratio = larger === 0n ? 0 : Number(smaller) / Number(larger);
    tdsResult = credited < expected ? "short" : "excess";
    tdsScore = Math.max(0, (ratio - 0.5) * 0.6);
  }

  // ── Gross amount ─────────────────────────────────────────────────────────
  // Graded, not binary. A reported gross that differs from ours but is
  // internally consistent with the credited TDS at our rate is real evidence:
  // the deductor applied the right rate to the wrong base, which is recognisable
  // under-reporting rather than an unrelated transaction.
  const grossExact = ledger.grossPaise === credit.grossReportedPaise;
  const largerGross =
    ledger.grossPaise > credit.grossReportedPaise
      ? ledger.grossPaise
      : credit.grossReportedPaise;
  const smallerGross =
    ledger.grossPaise > credit.grossReportedPaise
      ? credit.grossReportedPaise
      : ledger.grossPaise;
  const grossRatio =
    largerGross === 0n ? 0 : Number(smallerGross) / Number(largerGross);

  let grossScore: number;
  let grossConsistentAtOurRate = false;

  if (grossExact) {
    grossScore = 1;
  } else if (
    // Gated on the gross being plausibly the same transaction. Without the gate
    // this would fire for every invoice the deductor ever raised under this
    // section, since they all use the same rate.
    grossRatio >= 0.5 &&
    tdsAtBps(credit.grossReportedPaise, ledger.tdsRateBps) === credit.tdsCreditedPaise
  ) {
    grossScore = 0.5;
    grossConsistentAtOurRate = true;
  } else {
    grossScore = Math.max(0, (grossRatio - 0.5) * 0.6);
  }

  // ── Transaction date ─────────────────────────────────────────────────────
  const dayGap = Math.abs(
    Math.round((credit.creditDate.getTime() - ledger.paymentDate.getTime()) / MS_PER_DAY),
  );
  const dateBand = DATE_PROXIMITY_SCORES.find(([days]) => dayGap <= days);
  const dateScore = dateBand ? dateBand[1] : 0;
  const dateResult: SignalResult =
    dayGap === 0 ? "exact" : dateBand ? "near_miss" : "different";

  // ── Period: quarter and assessment year together ─────────────────────────
  const quarterDistance = Math.abs(ledger.quarter - credit.quarter);
  const expectedAy = assessmentYearOf(ledger.fy);
  const ayMatches = credit.ay === expectedAy;
  let periodResult: SignalResult;
  let periodScore: number;

  if (quarterDistance === 0 && ayMatches) {
    periodResult = "exact";
    periodScore = PERIOD_SCORES.exact;
  } else if (quarterDistance === 0) {
    periodResult = "wrong_year";
    periodScore = PERIOD_SCORES.wrongAssessmentYear;
  } else if (quarterDistance <= MAX_QUARTER_DISTANCE && ayMatches) {
    periodResult = "adjacent";
    periodScore = PERIOD_SCORES.adjacentQuarter;
  } else {
    periodResult = "different";
    periodScore = 0;
    veto = veto ?? "PERIOD_TOO_DISTANT";
  }

  // ── Section and filing status ────────────────────────────────────────────
  const sectionExact = ledger.section === credit.section;
  const filingUsable = credit.filingStatus === "F" || credit.filingStatus === "P";

  // ── Coherence vetoes ─────────────────────────────────────────────────────
  const amountIsInexact = tdsResult !== "exact" && tdsResult !== "within_tolerance";

  // To assert that a credit carrying a different amount is nonetheless this
  // invoice, one hard fact has to corroborate it. A genuine short-reporting or
  // wrong-rate filing still carries the date the payment was made.
  if (amountIsInexact && dayGap !== 0) {
    veto = veto ?? "AMOUNT_AND_DATE_BOTH_DISAGREE";
  }

  // More tax than we expected has exactly two coherent explanations: we
  // understated the payment (statement gross larger and consistent with it), or
  // the rate was over-applied to the same gross. More tax on a smaller payment
  // is not our invoice.
  if (tdsResult === "excess") {
    const understatedByUs =
      credit.grossReportedPaise > ledger.grossPaise &&
      tdsAtBps(credit.grossReportedPaise, ledger.tdsRateBps) === credit.tdsCreditedPaise;
    if (!grossExact && !understatedByUs) {
      veto = veto ?? "EXCESS_CREDIT_INCOHERENT";
    }
  }

  // Identity establishes who, never which invoice.
  if (tdsScore === 0 && grossScore === 0) {
    veto = veto ?? "TRANSACTION_EVIDENCE_ABSENT";
  }

  const score =
    SIGNAL_WEIGHTS.tan * tanScore +
    SIGNAL_WEIGHTS.pan * panScore +
    SIGNAL_WEIGHTS.tds * tdsScore +
    SIGNAL_WEIGHTS.date * dateScore +
    SIGNAL_WEIGHTS.gross * grossScore +
    SIGNAL_WEIGHTS.period * periodScore +
    SIGNAL_WEIGHTS.section * (sectionExact ? 1 : 0);

  return {
    panResult,
    panDiff,
    panScore,
    tanResult,
    tanScore,
    nameSimilarity: similarity,
    tdsResult,
    tdsScore,
    grossResult: grossExact ? "exact" : "different",
    grossScore,
    grossConsistentAtOurRate,
    dayGap,
    dateResult,
    dateScore,
    periodResult,
    periodScore,
    quarterDistance,
    expectedAy,
    sectionExact,
    filingUsable,
    score: Math.round(score * 10_000) / 10_000,
    veto,
  };
}

/**
 * The human-readable signal list for one pair. Built only for candidates the
 * engine keeps — every string here exists to be read by a person or handed to
 * the Phase 4 Investigator.
 */
export function buildEvidence(
  ledger: EngineLedgerRow,
  credit: EngineCreditRow,
  facts: CandidateFacts,
): Evidence {
  const expected = ledger.tdsExpectedPaise;
  const credited = credit.tdsCreditedPaise;

  const signals: EvidenceSignal[] = [
    signal(
      "pan",
      facts.panResult,
      SIGNAL_WEIGHTS.pan,
      facts.panScore,
      ledger.deducteePan,
      credit.deducteePan || "(blank)",
      facts.panResult === "missing"
        ? "the statement carries no deductee PAN"
        : facts.panResult === "malformed"
          ? "the statement's deductee PAN is not a valid PAN"
          : facts.panDiff === 0
            ? "deductee PAN matches exactly"
            : facts.panDiff <= MAX_PAN_NEAR_MISS
              ? `deductee PAN differs in ${facts.panDiff} character${facts.panDiff === 1 ? "" : "s"}`
              : `deductee PAN differs in ${facts.panDiff} characters — a different taxpayer`,
    ),
    signal(
      "name",
      facts.nameSimilarity === 1
        ? "exact"
        : facts.nameSimilarity >= MIN_NAME_SIMILARITY
          ? "near_miss"
          : "different",
      0, // informational: the name never carries weight on its own
      facts.nameSimilarity,
      normalizeCompanyName(ledger.deductorNameRaw) || "(blank)",
      normalizeCompanyName(credit.deductorNameReported) || "(blank)",
      `deductor name similarity ${facts.nameSimilarity.toFixed(2)} after normalisation`,
    ),
    signal(
      "tan",
      facts.tanResult,
      SIGNAL_WEIGHTS.tan,
      facts.tanScore,
      ledger.deductorTanRaw,
      credit.deductorTan || "(blank)",
      facts.tanResult === "missing"
        ? "the statement carries no deductor TAN"
        : facts.tanResult === "malformed"
          ? "the statement's deductor TAN is malformed"
          : facts.tanResult === "exact"
            ? "deductor TAN matches exactly"
            : facts.tanScore > 0
              ? "deductor TAN differs, but the deductor name matches"
              : "neither the deductor TAN nor the deductor name matches",
    ),
    signal(
      "tds",
      facts.tdsResult,
      SIGNAL_WEIGHTS.tds,
      facts.tdsScore,
      paiseToRupeeString(expected),
      paiseToRupeeString(credited),
      facts.tdsResult === "exact"
        ? "TDS amount matches to the paisa"
        : facts.tdsResult === "within_tolerance"
          ? `TDS differs by ${absDiff(expected, credited)} paise — within rounding tolerance`
          : credited < expected
            ? `credited TDS is short by Rs ${paiseToRupeeString(expected - credited)}`
            : `credited TDS exceeds expected by Rs ${paiseToRupeeString(credited - expected)}`,
    ),
    signal(
      "date",
      facts.dateResult,
      SIGNAL_WEIGHTS.date,
      facts.dateScore,
      isoDate(ledger.paymentDate),
      isoDate(credit.creditDate),
      facts.dayGap === 0
        ? "transaction date matches the payment date exactly"
        : `transaction date is ${facts.dayGap} day${facts.dayGap === 1 ? "" : "s"} from the payment date`,
    ),
    signal(
      "gross",
      facts.grossResult,
      SIGNAL_WEIGHTS.gross,
      facts.grossScore,
      paiseToRupeeString(ledger.grossPaise),
      paiseToRupeeString(credit.grossReportedPaise),
      facts.grossResult === "exact"
        ? "gross amount reported matches our books"
        : facts.grossConsistentAtOurRate
          ? "gross reported differs from our books, but the credited TDS is consistent with it at our rate"
          : "gross amount reported differs from our books",
    ),
    signal(
      "period",
      facts.periodResult,
      SIGNAL_WEIGHTS.period,
      facts.periodScore,
      `Q${ledger.quarter} ${facts.expectedAy}`,
      `Q${credit.quarter} ${credit.ay}`,
      facts.periodResult === "exact"
        ? "same quarter and assessment year"
        : facts.periodResult === "wrong_year"
          ? "right quarter, wrong assessment year"
          : facts.periodResult === "adjacent"
            ? "filed one quarter away in the same year"
            : `${facts.quarterDistance} quarters apart — too distant to be a filing lag`,
    ),
    signal(
      "section",
      facts.sectionExact ? "exact" : "different",
      SIGNAL_WEIGHTS.section,
      facts.sectionExact ? 1 : 0,
      ledger.section,
      credit.section,
      facts.sectionExact ? "same TDS section" : "different TDS section",
    ),
    signal(
      "filingStatus",
      facts.filingUsable ? "exact" : "unusable",
      0,
      facts.filingUsable ? 1 : 0,
      "-",
      credit.filingStatus,
      facts.filingUsable
        ? `booking status ${credit.filingStatus} — credit is usable`
        : `booking status ${credit.filingStatus} — credit is reported but not usable`,
    ),
  ];

  return { signals, score: facts.score };
}

/** Score and describe a pair in one call. Convenient, but not the hot path. */
export function evaluateCandidate(
  ledger: EngineLedgerRow,
  credit: EngineCreditRow,
): Candidate {
  const facts = scoreCandidate(ledger, credit);
  const evidence = buildEvidence(ledger, credit, facts);
  return facts.veto
    ? { creditId: credit.id, evidence, veto: facts.veto }
    : { creditId: credit.id, evidence };
}

/** Evidence for a ledger row that had nothing it could link to. */
export function noCandidateEvidence(
  ledger: EngineLedgerRow,
  blockedCandidates: number,
): Evidence {
  return {
    score: 0,
    signals: [
      signal(
        "tan",
        "missing",
        0,
        0,
        ledger.deductorTanRaw,
        "(none)",
        blockedCandidates === 0
          ? "no statement row exists for this deductor in this period"
          : `${blockedCandidates} statement row(s) were considered and none qualified`,
      ),
    ],
  };
}

/** Evidence for a credit row that no ledger claim accounts for. */
export function unclaimedEvidence(credit: EngineCreditRow): Evidence {
  return {
    score: 0,
    signals: [
      signal("tan", "exact", 0, 1, "(none)", credit.deductorTan, "credit is reported against our PAN"),
      signal("tds", "exact", 0, 1, "(none)", paiseToRupeeString(credit.tdsCreditedPaise), "no ledger entry claims this credit"),
      signal("period", "exact", 0, 1, "(none)", `Q${credit.quarter} ${credit.ay}`, "period as reported in the statement"),
    ],
  };
}
