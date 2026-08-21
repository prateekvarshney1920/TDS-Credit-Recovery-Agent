/**
 * Deterministic synthetic dataset generator.
 *
 * Same seed in, byte-identical dataset out — same IDs, amounts, dates, defect
 * labels and row ordering. There is no `Math.random()`, no `Date.now()` and no
 * random UUID anywhere in this file, and no monetary value is ever computed as a
 * float and rounded afterwards.
 *
 * This is a SYNTHETIC DEMONSTRATION DATASET. It is not derived from any real
 * company's books and contains no real taxpayer data.
 */

import { APP } from "@/config/app";
import {
  type Deductor,
  type DeductorSegment,
  type FilingStatus,
  type LedgerEntry,
  type Quarter,
  type Section,
  SECTION_RATE_BPS,
  SECTIONS,
  type TaxCreditEntry,
} from "@/core/domain";
import {
  adjacentQuarter,
  addDays,
  ddmmyyyy,
  quarterBounds,
  quarterOf,
  assessmentYearFor,
  daysBetween,
} from "@/core/calendar";
import {
  CLEAN_ROUNDING_SHARE,
  DEDUCTOR_CORRECTABLE,
  type DefectKind,
  GROUND_TRUTH_FOR_DEFECT,
  LEDGER_DEFECT_MIX,
  UNCLAIMED_SHARE_PERCENT,
  WRONG_RATE_SHARE_OF_SHORT,
  allocateCounts,
} from "@/data/defects";
import { HERO_CASES } from "@/data/hero-cases";
import {
  paiseToRupeeString,
  roundToRupee,
  rupeesToPaise,
  sumPaise,
  tdsAtBps,
} from "@/core/money";
import { Prng } from "@/data/prng";
import {
  BRAND_WORDS,
  CONTACT_FIRST_NAMES,
  CONTACT_LAST_NAMES,
  CONTACT_ROLES,
  LEGAL_SUFFIXES,
  NAME_NOISE_WEIGHTS,
  SECTOR_BY_TRADE,
  TAN_CITY_CODES,
  TRADE_WORDS,
  applyNameNoise,
  normalizeName,
} from "@/data/reference";

// ─── Configuration ───────────────────────────────────────────────────────────

/** Changing this changes every committed fixture. Documented in fixtures/README.md. */
export const DEFAULT_SEED = 20240425;

export const TARGET_DEDUCTORS = 180;
export const TARGET_LEDGER_ROWS = 6000;

const FY = APP.entity.financialYear; // "2024-25"
const AY = assessmentYearFor(FY); // "2025-26"
const OUR_PAN = APP.entity.pan;

/** Gross invoice bands in whole rupees, with the section weighting. */
const SECTION_PROFILE: Readonly<
  Record<Section, { weight: number; minRupees: number; maxRupees: number }>
> = {
  "194C": { weight: 20, minRupees: 20_000, maxRupees: 3_00_000 },
  "194H": { weight: 25, minRupees: 10_000, maxRupees: 1_50_000 },
  "194J": { weight: 30, minRupees: 15_000, maxRupees: 1_20_000 },
  "194O": { weight: 15, minRupees: 5_000, maxRupees: 60_000 },
  "194Q": { weight: 10, minRupees: 1_00_000, maxRupees: 5_00_000 },
};

const SECTION_WEIGHTS = SECTIONS.map(
  (s) => [s, SECTION_PROFILE[s].weight] as const,
);

/** Ordered low-to-high so "the deductor applied a lower rate" is well defined. */
const RATES_ASCENDING = [...new Set(Object.values(SECTION_RATE_BPS))].sort(
  (a, b) => a - b,
);

// ─── Output shape ────────────────────────────────────────────────────────────

export interface GeneratedDataset {
  seed: number;
  fy: string;
  ay: string;
  ourPan: string;
  deductors: Deductor[];
  ledger: LedgerEntry[];
  /** Original statement, version 1. */
  credits: TaxCreditEntry[];
  /** Revised Q3 statement, version 2. Not written to the DB by the seeder. */
  revisedQ3Credits: TaxCreditEntry[];
  defectCounts: Record<DefectKind, number>;
}

// ─── Identifier construction ─────────────────────────────────────────────────

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function letterAt(index: number): string {
  return LETTERS.charAt(index % 26);
}

/** Structurally valid company PAN: 4th char C, 5th char from the brand word. */
function makeDeductorPan(brand: string, prng: Prng): string {
  const head = `${letterAt(prng.int(0, 25))}${letterAt(prng.int(0, 25))}${letterAt(prng.int(0, 25))}`;
  const digits = String(prng.int(1000, 9999));
  return `${head}C${brand.charAt(0).toUpperCase()}${digits}${letterAt(prng.int(0, 25))}`;
}

/** Structurally valid TAN: 3-letter city code, deductor initial, 5 digits, letter. */
function makeTan(city: string, brand: string, prng: Prng): string {
  return `${city}${brand.charAt(0).toUpperCase()}${String(prng.int(10000, 99999))}${letterAt(prng.int(0, 25))}`;
}

/** Change exactly one character of a PAN, keeping it structurally valid. */
export function corruptPan(pan: string, positions: number, prng: Prng): string {
  const chars = pan.split("");
  // Positions 0-4 and 9 are letters; 5-8 are digits. Typos cluster in the tail.
  const candidates = prng.shuffle([9, 4, 8, 7, 0, 6]);
  for (let i = 0; i < positions; i += 1) {
    const at = candidates[i] as number;
    const current = chars[at] as string;
    if (at >= 5 && at <= 8) {
      let digit = String(prng.int(0, 9));
      if (digit === current) digit = String((Number(current) + 1) % 10);
      chars[at] = digit;
    } else {
      let letter = letterAt(prng.int(0, 25));
      if (letter === current) letter = letterAt(LETTERS.indexOf(current) + 1);
      chars[at] = letter;
    }
  }
  return chars.join("");
}

/** Challan identification number: 7-digit BSR code, ddmmyyyy, 5-digit serial. */
function makeStatementId(bsr: string, date: Date, serial: number): string {
  return `${bsr}-${ddmmyyyy(date)}-${String(serial).padStart(5, "0")}`;
}

// ─── Deductors ───────────────────────────────────────────────────────────────

function makeDeductors(prng: Prng): Deductor[] {
  const deductors: Deductor[] = [];
  const usedNames = new Set<string>();
  const usedTans = new Set<string>();

  // Hero deductors first so their IDs and names are fixed regardless of the mix.
  for (const hero of HERO_CASES) {
    const brand = hero.deductorName.split(" ")[0] as string;
    let tan = makeTan(hero.tanCity, brand, prng);
    while (usedTans.has(tan)) tan = makeTan(hero.tanCity, brand, prng);
    usedTans.add(tan);

    let sisterTan = makeTan(prng.pick(TAN_CITY_CODES), brand, prng);
    while (usedTans.has(sisterTan)) {
      sisterTan = makeTan(prng.pick(TAN_CITY_CODES), brand, prng);
    }
    usedTans.add(sisterTan);

    usedNames.add(hero.deductorName);
    const [first, last] = hero.contactName.split(" ");
    deductors.push({
      id: hero.deductorId,
      name: hero.deductorName,
      normalizedName: normalizeName(hero.deductorName),
      pan: makeDeductorPan(brand, prng),
      tan,
      sisterTan,
      contactName: hero.contactName,
      contactEmail: `${prng.pick(CONTACT_ROLES)}@${brand.toLowerCase()}${(last ?? first ?? "co").toLowerCase().slice(0, 3)}.example`,
      segment: "ENTERPRISE",
      sector: hero.sector,
      priorCorrectionRate: hero.priorCorrectionRate,
      avgResponseDays: hero.avgResponseDays,
    });
  }

  let sequence = 0;
  while (deductors.length < TARGET_DEDUCTORS) {
    const brand = prng.pick(BRAND_WORDS);
    const trade = prng.pick(TRADE_WORDS);
    const suffix = prng.weighted(LEGAL_SUFFIXES);
    const name = `${brand} ${trade} ${suffix}`;
    if (usedNames.has(name)) continue;
    usedNames.add(name);

    const city = prng.pick(TAN_CITY_CODES);
    let tan = makeTan(city, brand, prng);
    while (usedTans.has(tan)) tan = makeTan(city, brand, prng);
    usedTans.add(tan);

    let sisterTan = makeTan(prng.pick(TAN_CITY_CODES), brand, prng);
    while (usedTans.has(sisterTan)) {
      sisterTan = makeTan(prng.pick(TAN_CITY_CODES), brand, prng);
    }
    usedTans.add(sisterTan);

    sequence += 1;
    const segment: DeductorSegment = prng.weighted([
      ["ENTERPRISE", 18],
      ["MID", 46],
      ["SMB", 36],
    ]);
    const firstName = prng.pick(CONTACT_FIRST_NAMES);
    const lastName = prng.pick(CONTACT_LAST_NAMES);

    deductors.push({
      id: `det_${String(sequence).padStart(4, "0")}`,
      name,
      normalizedName: normalizeName(name),
      pan: makeDeductorPan(brand, prng),
      tan,
      sisterTan,
      contactName: `${firstName} ${lastName}`,
      contactEmail: `${prng.pick(CONTACT_ROLES)}@${brand.toLowerCase()}${trade.split(" ")[0]?.toLowerCase() ?? "co"}.example`,
      segment,
      sector: SECTOR_BY_TRADE[trade] ?? "Other",
      // Enterprises are more responsive to correction requests than SMBs.
      priorCorrectionRate:
        segment === "ENTERPRISE"
          ? prng.int(55, 95) / 100
          : segment === "MID"
            ? prng.int(35, 80) / 100
            : prng.int(10, 65) / 100,
      avgResponseDays:
        segment === "ENTERPRISE"
          ? prng.int(2, 9)
          : segment === "MID"
            ? prng.int(4, 18)
            : prng.int(7, 32),
    });
  }

  return deductors;
}

// ─── Claim emission ──────────────────────────────────────────────────────────

interface ClaimSpec {
  ledgerId: string;
  txnRef: string;
  invoiceNo: string;
  deductor: Deductor;
  section: Section;
  quarter: Quarter;
  paymentDate: Date;
  invoiceDate: Date;
  grossPaise: bigint;
  rateBps: number;
  defect: DefectKind;
  /** Hero cases pin these so the demo script can never drift. */
  reportedPanOverride?: string;
  appliedRateBpsOverride?: number;
}

interface EmitContext {
  prng: Prng;
  nextCreditId: () => string;
  nextSerial: () => number;
  bsrFor: (deductorId: string) => string;
}

/** The gross that a deductor would have reported for a given TDS amount band. */
function creditRow(
  ctx: EmitContext,
  spec: ClaimSpec,
  overrides: {
    quarter?: Quarter;
    creditDate?: Date;
    deducteePan?: string;
    deductorTan?: string;
    grossReportedPaise?: bigint;
    tdsCreditedPaise?: bigint;
    filingStatus?: FilingStatus;
    version?: number;
    gtDefectOverride?: TaxCreditEntry["gtDefect"];
    id?: string;
  } = {},
): TaxCreditEntry {
  const quarter = overrides.quarter ?? spec.quarter;
  const creditDate = overrides.creditDate ?? spec.paymentDate;
  const nameNoise = ctx.prng.weighted(NAME_NOISE_WEIGHTS);

  return {
    id: overrides.id ?? ctx.nextCreditId(),
    statementId: makeStatementId(
      ctx.bsrFor(spec.deductor.id),
      creditDate,
      ctx.nextSerial(),
    ),
    deductorNameReported: applyNameNoise(spec.deductor.name, nameNoise),
    deductorTan: overrides.deductorTan ?? spec.deductor.tan,
    deducteePan: overrides.deducteePan ?? OUR_PAN,
    creditDate,
    grossReportedPaise: overrides.grossReportedPaise ?? spec.grossPaise,
    tdsCreditedPaise:
      overrides.tdsCreditedPaise ?? tdsAtBps(spec.grossPaise, spec.rateBps),
    section: spec.section,
    ay: AY,
    quarter,
    filingStatus: overrides.filingStatus ?? "F",
    version: overrides.version ?? 1,
    gtDefect: overrides.gtDefectOverride ?? GROUND_TRUTH_FOR_DEFECT[spec.defect],
    gtLedgerId: spec.ledgerId,
  };
}

/** A date inside the given quarter, derived deterministically. */
function dateInQuarter(quarter: Quarter, prng: Prng): Date {
  const { start, end } = quarterBounds(FY, quarter);
  return addDays(start, prng.int(0, daysBetween(start, end)));
}

function emitClaim(
  ctx: EmitContext,
  spec: ClaimSpec,
): { ledger: LedgerEntry; credits: TaxCreditEntry[] } {
  const { prng } = ctx;
  const tdsExpectedPaise = tdsAtBps(spec.grossPaise, spec.rateBps);

  const ledger: LedgerEntry = {
    id: spec.ledgerId,
    txnRef: spec.txnRef,
    invoiceNo: spec.invoiceNo,
    deductorId: spec.deductor.id,
    deductorNameRaw: applyNameNoise(
      spec.deductor.name,
      prng.weighted(NAME_NOISE_WEIGHTS),
    ),
    deductorTanRaw: spec.deductor.tan,
    deducteePan: OUR_PAN,
    invoiceDate: spec.invoiceDate,
    paymentDate: spec.paymentDate,
    grossPaise: spec.grossPaise,
    tdsRateBps: spec.rateBps,
    tdsExpectedPaise,
    section: spec.section,
    fy: FY,
    quarter: spec.quarter,
    bookStatus: "BOOKED",
    gtDefect: GROUND_TRUTH_FOR_DEFECT[spec.defect],
  };

  const credits: TaxCreditEntry[] = [];

  switch (spec.defect) {
    case "CLEAN":
      credits.push(creditRow(ctx, spec));
      break;

    case "CLEAN_ROUNDING": {
      // Under a rupee out — a rounding artefact, not a defect.
      const delta = BigInt(prng.int(1, 100)) * (prng.bool() ? 1n : -1n);
      credits.push(
        creditRow(ctx, spec, { tdsCreditedPaise: tdsExpectedPaise + delta }),
      );
      break;
    }

    case "NOT_FILED":
      // No credit row at all. That is the whole defect.
      break;

    case "SHORT_REPORTED": {
      // The deductor reported a smaller payment, so both gross and TDS are down.
      const keptPercent = prng.int(60, 90);
      const reportedGross = roundToRupee(
        (spec.grossPaise * BigInt(keptPercent)) / 100n,
      );
      credits.push(
        creditRow(ctx, spec, {
          grossReportedPaise: reportedGross,
          tdsCreditedPaise: tdsAtBps(reportedGross, spec.rateBps),
        }),
      );
      break;
    }

    case "WRONG_RATE": {
      // Correct gross, wrong section rate. Falls back to a plain shortfall when
      // the true rate is already the lowest one in the table.
      const lower = RATES_ASCENDING.filter((r) => r < spec.rateBps);
      if (spec.appliedRateBpsOverride !== undefined) {
        credits.push(
          creditRow(ctx, spec, {
            tdsCreditedPaise: tdsAtBps(spec.grossPaise, spec.appliedRateBpsOverride),
          }),
        );
      } else if (lower.length === 0) {
        credits.push(
          creditRow(ctx, spec, {
            tdsCreditedPaise: roundToRupee((tdsExpectedPaise * 70n) / 100n),
          }),
        );
      } else {
        const appliedBps = lower[lower.length - 1] as number;
        credits.push(
          creditRow(ctx, spec, {
            tdsCreditedPaise: tdsAtBps(spec.grossPaise, appliedBps),
          }),
        );
      }
      break;
    }

    case "QUARTER_SHIFT": {
      const shifted = adjacentQuarter(spec.quarter);
      credits.push(
        creditRow(ctx, spec, {
          quarter: shifted,
          creditDate: dateInQuarter(shifted, prng),
        }),
      );
      break;
    }

    case "WRONG_PAN":
      credits.push(
        creditRow(ctx, spec, {
          deducteePan: spec.reportedPanOverride ?? corruptPan(OUR_PAN, 1, prng),
        }),
      );
      break;

    case "SISTER_TAN":
      credits.push(creditRow(ctx, spec, { deductorTan: spec.deductor.sisterTan }));
      break;

    case "DUPLICATE":
      // One claim, two credit rows, two different challans.
      credits.push(creditRow(ctx, spec));
      credits.push(creditRow(ctx, spec));
      break;

    case "CHALLAN_UNMATCHED":
      credits.push(
        creditRow(ctx, spec, { filingStatus: prng.bool(0.6) ? "U" : "O" }),
      );
      break;

    case "UNCLAIMED":
      throw new Error("UNCLAIMED is credit-only and must not go through emitClaim");
  }

  return { ledger, credits };
}

// ─── Main entry point ────────────────────────────────────────────────────────

export function generateDataset(seed: number = DEFAULT_SEED): GeneratedDataset {
  const root = new Prng(seed);

  // One forked stream per stage, so adding a stage later cannot shift the
  // numbers drawn by the others.
  const deductorPrng = root.fork("deductors");
  const planPrng = root.fork("defect-plan");
  const heroPrng = root.fork("heroes");
  const claimPrng = root.fork("claims");
  const unclaimedPrng = root.fork("unclaimed");
  const revisedPrng = root.fork("revised-q3");

  const deductors = makeDeductors(deductorPrng);
  const deductorById = new Map(deductors.map((d) => [d.id, d]));

  // Deterministic BSR (bank branch) code per deductor.
  const bsrByDeductor = new Map<string, string>();
  const bsrPrng = root.fork("bsr");
  for (const d of deductors) {
    bsrByDeductor.set(d.id, String(bsrPrng.int(1_000_000, 9_999_999)));
  }

  let creditSequence = 0;
  let challanSerial = 0;
  const ctx: EmitContext = {
    prng: claimPrng,
    nextCreditId: () => {
      creditSequence += 1;
      return `tcr_${String(creditSequence).padStart(6, "0")}`;
    },
    nextSerial: () => {
      challanSerial += 1;
      return challanSerial;
    },
    bsrFor: (id) => bsrByDeductor.get(id) ?? "0000000",
  };

  // ── Defect plan for the procedural rows ────────────────────────────────────
  const proceduralRows = TARGET_LEDGER_ROWS - HERO_CASES.length;
  const allocation = allocateCounts(proceduralRows, LEDGER_DEFECT_MIX);

  const plan: DefectKind[] = [];
  for (const [kind, count] of allocation) {
    for (let i = 0; i < count; i += 1) plan.push(kind);
  }
  // Apply the documented sub-splits.
  for (let i = 0; i < plan.length; i += 1) {
    if (plan[i] === "CLEAN" && planPrng.next() < CLEAN_ROUNDING_SHARE) {
      plan[i] = "CLEAN_ROUNDING";
    } else if (
      plan[i] === "SHORT_REPORTED" &&
      planPrng.next() < WRONG_RATE_SHARE_OF_SHORT
    ) {
      plan[i] = "WRONG_RATE";
    }
  }
  planPrng.shuffle(plan);

  // ── Deductor selection weights: enterprises invoice us more often ─────────
  const deductorPool: string[] = [];
  for (const d of deductors) {
    const weight = d.segment === "ENTERPRISE" ? 6 : d.segment === "MID" ? 3 : 1;
    for (let i = 0; i < weight; i += 1) deductorPool.push(d.id);
  }

  const ledger: LedgerEntry[] = [];
  const credits: TaxCreditEntry[] = [];

  // ── Hero rows first, so their IDs never move ──────────────────────────────
  // Heroes draw from their own stream: editing a pinned case must not shift the
  // numbers every procedural row draws, or committed fixtures churn for no reason.
  const heroCtx: EmitContext = { ...ctx, prng: heroPrng };
  for (const hero of HERO_CASES) {
    const deductor = deductorById.get(hero.deductorId);
    if (!deductor) throw new Error(`Hero deductor missing: ${hero.deductorId}`);
    const { start } = quarterBounds(FY, hero.quarter);
    const paymentDate = addDays(start, hero.paymentDayOffset);
    const spec: ClaimSpec = {
      ledgerId: hero.ledgerId,
      txnRef: hero.txnRef,
      invoiceNo: hero.invoiceNo,
      deductor,
      section: hero.section,
      quarter: hero.quarter,
      paymentDate,
      invoiceDate: addDays(paymentDate, -heroPrng.int(15, 60)),
      grossPaise: rupeesToPaise(hero.grossRupees),
      rateBps: SECTION_RATE_BPS[hero.section],
      defect: hero.defect,
      reportedPanOverride: hero.reportedPanOverride,
      appliedRateBpsOverride: hero.appliedRateBpsOverride,
    };
    const emitted = emitClaim(heroCtx, spec);
    ledger.push(emitted.ledger);
    credits.push(...emitted.credits);
  }

  // ── Procedural rows ───────────────────────────────────────────────────────
  for (let i = 0; i < proceduralRows; i += 1) {
    const sequence = i + 1;
    const deductorId = claimPrng.pick(deductorPool);
    const deductor = deductorById.get(deductorId);
    if (!deductor) throw new Error(`Unknown deductor in pool: ${deductorId}`);

    const section = claimPrng.weighted(SECTION_WEIGHTS);
    const profile = SECTION_PROFILE[section];
    // Whole rupees, rounded to the nearest 50 — invoices are not random paise.
    const grossRupees =
      Math.round(claimPrng.int(profile.minRupees, profile.maxRupees) / 50) * 50;

    const paymentDate = addDays(
      quarterBounds(FY, 1).start,
      claimPrng.int(0, daysBetween(quarterBounds(FY, 1).start, quarterBounds(FY, 4).end)),
    );

    const spec: ClaimSpec = {
      ledgerId: `led_${String(sequence).padStart(6, "0")}`,
      txnRef: `TXN-${FY.replace("-", "")}-${String(sequence).padStart(6, "0")}`,
      invoiceNo: `NEX/${FY}/${String(sequence).padStart(5, "0")}`,
      deductor,
      section,
      quarter: quarterOf(paymentDate, FY),
      paymentDate,
      invoiceDate: addDays(paymentDate, -claimPrng.int(7, 75)),
      grossPaise: rupeesToPaise(grossRupees),
      rateBps: SECTION_RATE_BPS[section],
      // A wrong-rate defect needs a lower section rate to actually apply. For
      // the lowest-rated section there is none, so labelling the row
      // RATE_APPLIED_INCORRECTLY would describe something the data does not
      // show. It degrades to a plain shortfall, which is what gets injected.
      defect: resolveDefect(plan[i] ?? "CLEAN", section),
    };

    const emitted = emitClaim(ctx, spec);
    ledger.push(emitted.ledger);
    credits.push(...emitted.credits);
  }

  // ── Credit-only rows: in 26AS, never booked by us ─────────────────────────
  const unclaimedCount = Math.round(
    (TARGET_LEDGER_ROWS * UNCLAIMED_SHARE_PERCENT) / 100,
  );
  for (let i = 0; i < unclaimedCount; i += 1) {
    const deductor = deductors[unclaimedPrng.int(0, deductors.length - 1)] as Deductor;
    const section = unclaimedPrng.weighted(SECTION_WEIGHTS);
    const profile = SECTION_PROFILE[section];
    const grossRupees =
      Math.round(unclaimedPrng.int(profile.minRupees, profile.maxRupees) / 50) * 50;
    const grossPaise = rupeesToPaise(grossRupees);
    const quarter = unclaimedPrng.pick([1, 2, 3, 4] as const);
    const creditDate = dateInQuarter(quarter, unclaimedPrng);

    credits.push({
      id: ctx.nextCreditId(),
      statementId: makeStatementId(
        ctx.bsrFor(deductor.id),
        creditDate,
        ctx.nextSerial(),
      ),
      deductorNameReported: applyNameNoise(
        deductor.name,
        unclaimedPrng.weighted(NAME_NOISE_WEIGHTS),
      ),
      deductorTan: deductor.tan,
      deducteePan: OUR_PAN,
      creditDate,
      grossReportedPaise: grossPaise,
      tdsCreditedPaise: tdsAtBps(grossPaise, SECTION_RATE_BPS[section]),
      section,
      ay: AY,
      quarter,
      filingStatus: "F",
      version: 1,
      gtDefect: GROUND_TRUTH_FOR_DEFECT.UNCLAIMED,
      gtLedgerId: null,
    });
  }

  // ── Revised Q3 statement ──────────────────────────────────────────────────
  const revisedQ3Credits = buildRevisedQ3(
    { ledger, credits, deductorById, ctx },
    revisedPrng,
  );

  // ── Defect tally ──────────────────────────────────────────────────────────
  const defectCounts = Object.fromEntries(
    Object.keys(GROUND_TRUTH_FOR_DEFECT).map((k) => [k, 0]),
  ) as Record<DefectKind, number>;
  for (const row of ledger) {
    // Tally what was actually injected, after resolveDefect, rather than what
    // the plan asked for.
    const kind = defectKindOf(row);
    if (kind) defectCounts[kind] += 1;
  }
  defectCounts.CLEAN_ROUNDING = plan.filter((k) => k === "CLEAN_ROUNDING").length;
  for (const hero of HERO_CASES) defectCounts[hero.defect] += 1;
  defectCounts.UNCLAIMED = unclaimedCount;

  return {
    seed,
    fy: FY,
    ay: AY,
    ourPan: OUR_PAN,
    deductors,
    ledger,
    credits,
    revisedQ3Credits,
    defectCounts,
  };
}

// ─── Revised Q3 statement ────────────────────────────────────────────────────

/** Share of correctable Q3 defects the deductors actually fix in round one. */
export const REVISED_Q3_CORRECTION_RATE = 0.45;

/**
 * A full restatement of quarter 3 at version 2 — what a re-downloaded 26AS looks
 * like after a round of correction statements.
 *
 * Merge rule for Phase 7: for a given quarter, the highest version present is
 * the authoritative statement. Rows that were not corrected are carried over
 * unchanged; a duplicate that was withdrawn simply does not reappear.
 *
 * Nothing here marks a case "recovered". Recovery is derived in Phase 7 by
 * re-running the same reconciliation engine over this statement.
 */
function buildRevisedQ3(
  input: {
    ledger: LedgerEntry[];
    credits: TaxCreditEntry[];
    deductorById: Map<string, Deductor>;
    ctx: EmitContext;
  },
  prng: Prng,
): TaxCreditEntry[] {
  const { ledger, credits, deductorById, ctx } = input;
  const ledgerById = new Map(ledger.map((l) => [l.id, l]));
  const heroByLedgerId = new Map(HERO_CASES.map((h) => [h.ledgerId, h]));

  /** Which ledger rows get fixed this round. */
  const corrected = new Set<string>();
  for (const row of ledger) {
    if (row.quarter !== 3) continue;
    const hero = heroByLedgerId.get(row.id);
    if (hero) {
      if (hero.correctedInRevisedQ3) corrected.add(row.id);
      continue;
    }
    const kind = defectKindOf(row);
    if (kind && DEDUCTOR_CORRECTABLE.includes(kind)) {
      if (prng.next() < REVISED_Q3_CORRECTION_RATE) corrected.add(row.id);
    }
  }

  let revisedSequence = 0;
  const nextRevisedId = () => {
    revisedSequence += 1;
    return `tcr_r2_${String(revisedSequence).padStart(6, "0")}`;
  };

  const out: TaxCreditEntry[] = [];
  const seenDuplicateLedgerIds = new Set<string>();

  // 1. Carry over / correct every existing Q3 credit row.
  for (const credit of credits) {
    if (credit.quarter !== 3 || credit.version !== 1) continue;

    const ledgerRow = credit.gtLedgerId ? ledgerById.get(credit.gtLedgerId) : undefined;
    const fix = ledgerRow ? corrected.has(ledgerRow.id) : false;

    if (!ledgerRow || !fix) {
      out.push({ ...credit, id: nextRevisedId(), version: 2 });
      continue;
    }

    const kind = defectKindOf(ledgerRow);

    // A withdrawn duplicate: emit the row once, drop the second.
    if (kind === "DUPLICATE") {
      if (seenDuplicateLedgerIds.has(ledgerRow.id)) continue;
      seenDuplicateLedgerIds.add(ledgerRow.id);
      out.push({
        ...credit,
        id: nextRevisedId(),
        version: 2,
        gtDefect: "CLEAN",
      });
      continue;
    }

    out.push({
      ...credit,
      id: nextRevisedId(),
      version: 2,
      deducteePan: OUR_PAN,
      deductorTan: ledgerRow.deductorTanRaw,
      grossReportedPaise: ledgerRow.grossPaise,
      tdsCreditedPaise: ledgerRow.tdsExpectedPaise,
      filingStatus: "F",
      gtDefect: "CLEAN",
    });
  }

  // 2. Newly filed rows for Q3 claims that had never been reported.
  for (const row of ledger) {
    if (row.quarter !== 3) continue;
    if (!corrected.has(row.id)) continue;
    if (defectKindOf(row) !== "NOT_FILED") continue;

    const deductor = deductorById.get(row.deductorId);
    if (!deductor) continue;

    out.push({
      id: nextRevisedId(),
      statementId: makeStatementId(
        ctx.bsrFor(deductor.id),
        row.paymentDate,
        ctx.nextSerial(),
      ),
      deductorNameReported: deductor.name,
      deductorTan: deductor.tan,
      deducteePan: OUR_PAN,
      creditDate: row.paymentDate,
      grossReportedPaise: row.grossPaise,
      tdsCreditedPaise: row.tdsExpectedPaise,
      section: row.section,
      ay: AY,
      quarter: 3,
      filingStatus: "F",
      version: 2,
      gtDefect: "CLEAN",
      gtLedgerId: row.id,
    });
  }

  return out;
}

/**
 * Keeps the injected defect and its ground-truth label honest: WRONG_RATE is
 * only meaningful when a lower statutory rate exists to have been applied.
 */
function resolveDefect(kind: DefectKind, section: Section): DefectKind {
  if (kind !== "WRONG_RATE") return kind;
  const hasLowerRate = RATES_ASCENDING.some((r) => r < SECTION_RATE_BPS[section]);
  return hasLowerRate ? "WRONG_RATE" : "SHORT_REPORTED";
}

/** Recover the injected defect kind from a ledger row's ground truth. */
function defectKindOf(row: LedgerEntry): DefectKind | undefined {
  for (const [kind, gt] of Object.entries(GROUND_TRUTH_FOR_DEFECT)) {
    if (gt === row.gtDefect && kind !== "UNCLAIMED" && kind !== "CLEAN_ROUNDING") {
      return kind as DefectKind;
    }
  }
  return undefined;
}

/** Convenience for the summary and CSV writers. */
export function totals(dataset: GeneratedDataset) {
  const version1 = dataset.credits.filter((c) => c.version === 1);
  return {
    grossPaise: sumPaise(dataset.ledger.map((l) => l.grossPaise)),
    expectedTdsPaise: sumPaise(dataset.ledger.map((l) => l.tdsExpectedPaise)),
    creditedTdsPaise: sumPaise(version1.map((c) => c.tdsCreditedPaise)),
  };
}

/** Used by the summary printer; keeps the string formatting in one place. */
export const formatPaise = paiseToRupeeString;
