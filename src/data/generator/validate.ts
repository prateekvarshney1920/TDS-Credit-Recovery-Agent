/**
 * Dataset validation.
 *
 * Deliberately a plain list of checks rather than a framework. The generator
 * refuses to hand over a dataset that fails any of them, so a bad dataset can
 * never reach the database or a committed fixture.
 */

import {
  GROUND_TRUTH_DEFECTS,
  isFilingStatus,
  isQuarter,
  isSection,
  isValidPan,
  isValidTan,
  SECTION_RATE_BPS,
} from "@/core/domain";
import { fyEnd, fyStart, isValidDate, quarterBounds, quarterOf } from "@/data/calendar";
import { tdsAtBps } from "@/data/money";
import type { GeneratedDataset } from "@/data/generator/generate";

export interface ValidationIssue {
  check: string;
  entity: string;
  detail: string;
}

export class DatasetValidationError extends Error {
  readonly issues: readonly ValidationIssue[];

  constructor(issues: readonly ValidationIssue[]) {
    const preview = issues
      .slice(0, 10)
      .map((i) => `  [${i.check}] ${i.entity}: ${i.detail}`)
      .join("\n");
    super(
      `Dataset validation failed with ${issues.length} issue(s):\n${preview}` +
        (issues.length > 10 ? `\n  ... and ${issues.length - 10} more` : ""),
    );
    this.name = "DatasetValidationError";
    this.issues = issues;
  }
}

export function validateDataset(dataset: GeneratedDataset): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (check: string, entity: string, detail: string) =>
    issues.push({ check, entity, detail });

  const periodStart = fyStart(dataset.fy);
  const periodEnd = fyEnd(dataset.fy);

  // ── Deductors ────────────────────────────────────────────────────────────
  const deductorIds = new Set<string>();
  const tans = new Set<string>();
  for (const d of dataset.deductors) {
    if (deductorIds.has(d.id)) add("duplicate-id", d.id, "duplicate deductor id");
    deductorIds.add(d.id);

    if (tans.has(d.tan)) add("duplicate-tan", d.id, `TAN reused: ${d.tan}`);
    tans.add(d.tan);

    if (!isValidTan(d.tan)) add("invalid-tan", d.id, `malformed TAN: ${d.tan}`);
    if (!isValidTan(d.sisterTan)) {
      add("invalid-tan", d.id, `malformed sister TAN: ${d.sisterTan}`);
    }
    if (d.sisterTan === d.tan) {
      add("sister-tan", d.id, "sister TAN must differ from the primary TAN");
    }
    if (d.pan !== null && !isValidPan(d.pan)) {
      add("invalid-pan", d.id, `malformed PAN: ${d.pan}`);
    }
    if (d.priorCorrectionRate < 0 || d.priorCorrectionRate > 1) {
      add("range", d.id, `priorCorrectionRate out of [0,1]: ${d.priorCorrectionRate}`);
    }
    if (d.avgResponseDays < 0) {
      add("range", d.id, `negative avgResponseDays: ${d.avgResponseDays}`);
    }
    if (!d.contactEmail.includes("@")) {
      add("contact", d.id, `implausible email: ${d.contactEmail}`);
    }
  }
  if (dataset.deductors.length === 0) add("empty", "deductors", "no deductors");

  // ── Ledger ───────────────────────────────────────────────────────────────
  const ledgerIds = new Set<string>();
  const txnRefs = new Set<string>();
  for (const l of dataset.ledger) {
    if (ledgerIds.has(l.id)) add("duplicate-id", l.id, "duplicate ledger id");
    ledgerIds.add(l.id);

    if (txnRefs.has(l.txnRef)) add("duplicate-ref", l.id, `txnRef reused: ${l.txnRef}`);
    txnRefs.add(l.txnRef);

    if (!deductorIds.has(l.deductorId)) {
      add("foreign-key", l.id, `unknown deductorId: ${l.deductorId}`);
    }
    if (!isValidPan(l.deducteePan)) {
      add("invalid-pan", l.id, `malformed deductee PAN: ${l.deducteePan}`);
    }
    if (!isValidTan(l.deductorTanRaw)) {
      add("invalid-tan", l.id, `malformed deductor TAN: ${l.deductorTanRaw}`);
    }
    if (!isSection(l.section)) add("section", l.id, `unknown section: ${l.section}`);
    if (!isQuarter(l.quarter)) add("quarter", l.id, `invalid quarter: ${l.quarter}`);
    if (l.fy !== dataset.fy) add("fy", l.id, `unexpected financial year: ${l.fy}`);

    if (!isValidDate(l.invoiceDate)) add("date", l.id, "invalid invoiceDate");
    if (!isValidDate(l.paymentDate)) add("date", l.id, "invalid paymentDate");
    if (l.invoiceDate > l.paymentDate) {
      add("date-order", l.id, "invoiceDate is after paymentDate");
    }
    if (l.paymentDate < periodStart || l.paymentDate > periodEnd) {
      add("date-range", l.id, "paymentDate is outside the financial year");
    }
    // The quarter must follow from the payment date, not be set independently.
    if (isQuarter(l.quarter) && quarterOf(l.paymentDate, l.fy) !== l.quarter) {
      add("quarter", l.id, "quarter does not match paymentDate");
    }

    if (l.grossPaise <= 0n) add("money", l.id, `non-positive gross: ${l.grossPaise}`);
    if (l.tdsExpectedPaise < 0n) {
      add("money", l.id, `negative expected TDS: ${l.tdsExpectedPaise}`);
    }
    if (l.tdsExpectedPaise > l.grossPaise) {
      add("money", l.id, "expected TDS exceeds gross amount");
    }
    if (l.grossPaise % 100n !== 0n) {
      add("money", l.id, "gross is not a whole number of rupees");
    }
    if (l.tdsExpectedPaise % 100n !== 0n) {
      add("money", l.id, "expected TDS is not a whole number of rupees");
    }
    // Expected TDS must be reproducible from gross x rate. Guards against any
    // stray float arithmetic sneaking into the generator.
    if (l.tdsExpectedPaise !== tdsAtBps(l.grossPaise, l.tdsRateBps)) {
      add("money", l.id, "expected TDS is not gross x rate");
    }
    if (isSection(l.section) && l.tdsRateBps !== SECTION_RATE_BPS[l.section]) {
      add("rate", l.id, `rate ${l.tdsRateBps} does not match section ${l.section}`);
    }
    if (!GROUND_TRUTH_DEFECTS.includes(l.gtDefect)) {
      add("ground-truth", l.id, `unknown gtDefect: ${l.gtDefect}`);
    }
  }

  // ── Tax credits ──────────────────────────────────────────────────────────
  const creditIds = new Set<string>();
  const allCredits = [...dataset.credits, ...dataset.revisedQ3Credits];
  for (const c of allCredits) {
    if (creditIds.has(c.id)) add("duplicate-id", c.id, "duplicate credit id");
    creditIds.add(c.id);

    if (!isValidPan(c.deducteePan)) {
      add("invalid-pan", c.id, `malformed deductee PAN: ${c.deducteePan}`);
    }
    if (!isValidTan(c.deductorTan)) {
      add("invalid-tan", c.id, `malformed deductor TAN: ${c.deductorTan}`);
    }
    if (!isSection(c.section)) add("section", c.id, `unknown section: ${c.section}`);
    if (!isQuarter(c.quarter)) add("quarter", c.id, `invalid quarter: ${c.quarter}`);
    if (!isFilingStatus(c.filingStatus)) {
      add("filing-status", c.id, `unknown filing status: ${c.filingStatus}`);
    }
    if (c.ay !== dataset.ay) add("ay", c.id, `unexpected assessment year: ${c.ay}`);
    if (c.version !== 1 && c.version !== 2) {
      add("version", c.id, `unexpected version: ${c.version}`);
    }

    if (!isValidDate(c.creditDate)) add("date", c.id, "invalid creditDate");
    if (isQuarter(c.quarter)) {
      const bounds = quarterBounds(dataset.fy, c.quarter);
      if (c.creditDate < bounds.start || c.creditDate > bounds.end) {
        add("quarter", c.id, "creditDate falls outside its stated quarter");
      }
    }

    if (c.tdsCreditedPaise < 0n) {
      add("money", c.id, `negative credited TDS: ${c.tdsCreditedPaise}`);
    }
    if (c.grossReportedPaise <= 0n) {
      add("money", c.id, `non-positive reported gross: ${c.grossReportedPaise}`);
    }
    if (c.tdsCreditedPaise > c.grossReportedPaise) {
      add("money", c.id, "credited TDS exceeds reported gross");
    }
    if (c.gtLedgerId !== null && !ledgerIds.has(c.gtLedgerId)) {
      add("foreign-key", c.id, `gtLedgerId points at nothing: ${c.gtLedgerId}`);
    }
    if (!GROUND_TRUTH_DEFECTS.includes(c.gtDefect)) {
      add("ground-truth", c.id, `unknown gtDefect: ${c.gtDefect}`);
    }
  }

  // ── Defect consistency: the label must describe what was actually injected ──
  const creditsByLedgerId = new Map<string, typeof dataset.credits>();
  for (const c of dataset.credits) {
    if (!c.gtLedgerId) continue;
    const list = creditsByLedgerId.get(c.gtLedgerId) ?? [];
    list.push(c);
    creditsByLedgerId.set(c.gtLedgerId, list);
  }

  for (const l of dataset.ledger) {
    const rows = creditsByLedgerId.get(l.id) ?? [];
    switch (l.gtDefect) {
      case "DEDUCTOR_NOT_FILED":
        if (rows.length !== 0) {
          add("defect-consistency", l.id, "NOT_FILED but a credit row exists");
        }
        break;
      case "DEDUCTOR_WRONG_PAN":
        if (rows.length !== 1) {
          add("defect-consistency", l.id, "WRONG_PAN expects exactly one credit row");
        } else if (rows[0]?.deducteePan === l.deducteePan) {
          add("defect-consistency", l.id, "WRONG_PAN but the PAN reported is correct");
        }
        break;
      case "DEDUCTOR_WRONG_TAN":
        if (rows.length !== 1) {
          add("defect-consistency", l.id, "WRONG_TAN expects exactly one credit row");
        } else if (rows[0]?.deductorTan === l.deductorTanRaw) {
          add("defect-consistency", l.id, "WRONG_TAN but the TAN reported is correct");
        }
        break;
      case "SHORT_AMOUNT_REPORTED":
      case "RATE_APPLIED_INCORRECTLY":
        if (rows.length !== 1) {
          add("defect-consistency", l.id, "short reporting expects one credit row");
        } else if ((rows[0]?.tdsCreditedPaise ?? 0n) >= l.tdsExpectedPaise) {
          add(
            "defect-consistency",
            l.id,
            "labelled short-reported but the credited amount is not lower",
          );
        }
        break;
      case "QUARTER_SHIFT_TIMING":
        if (rows.length !== 1) {
          add("defect-consistency", l.id, "QUARTER_SHIFT expects one credit row");
        } else if (rows[0]?.quarter === l.quarter) {
          add("defect-consistency", l.id, "QUARTER_SHIFT but the quarter is unchanged");
        }
        break;
      case "DEDUCTOR_DOUBLE_REPORTED":
        if (rows.length !== 2) {
          add("defect-consistency", l.id, "DOUBLE_REPORTED expects two credit rows");
        }
        break;
      case "CHALLAN_UNMATCHED_AT_TRACES":
        if (rows.length !== 1) {
          add("defect-consistency", l.id, "CHALLAN_UNMATCHED expects one credit row");
        } else if (rows[0]?.filingStatus === "F") {
          add("defect-consistency", l.id, "CHALLAN_UNMATCHED but filing status is F");
        }
        break;
      case "CLEAN":
        if (rows.length !== 1) {
          add("defect-consistency", l.id, "CLEAN expects exactly one credit row");
        } else {
          const credited = rows[0]?.tdsCreditedPaise ?? 0n;
          const delta =
            credited > l.tdsExpectedPaise
              ? credited - l.tdsExpectedPaise
              : l.tdsExpectedPaise - credited;
          // Clean means matched to within a rupee; anything more is a real defect.
          if (delta > 100n) {
            add("defect-consistency", l.id, `CLEAN but credited differs by ${delta}p`);
          }
          if (rows[0]?.deducteePan !== l.deducteePan) {
            add("defect-consistency", l.id, "CLEAN but the PAN differs");
          }
          if (rows[0]?.quarter !== l.quarter) {
            add("defect-consistency", l.id, "CLEAN but the quarter differs");
          }
        }
        break;
      default:
        break;
    }
  }

  // Credit-only rows must genuinely have no ledger counterpart.
  for (const c of dataset.credits) {
    if (c.gtDefect === "OUR_LEDGER_ERROR" && c.gtLedgerId !== null) {
      add("defect-consistency", c.id, "unclaimed credit must not reference a ledger row");
    }
  }

  return issues;
}

/** Throws `DatasetValidationError` when anything is wrong. */
export function assertValidDataset(dataset: GeneratedDataset): void {
  const issues = validateDataset(dataset);
  if (issues.length > 0) throw new DatasetValidationError(issues);
}
