/**
 * Indian financial-year calendar helpers.
 *
 * Fully deterministic: every date is built from explicit UTC components, and
 * nothing here reads the system clock.
 *
 * FY 2024-25 runs 1 Apr 2024 - 31 Mar 2025. TDS quarters follow it:
 *   Q1 Apr-Jun · Q2 Jul-Sep · Q3 Oct-Dec · Q4 Jan-Mar
 *
 * The quarter of a TDS entry is fixed by the date of payment or credit, not by
 * the invoice date — the generator relies on that.
 */

import type { Quarter } from "@/core/domain";

export const MS_PER_DAY = 86_400_000;

/** UTC midnight for the given calendar date. */
export function utcDate(year: number, month1to12: number, day: number): Date {
  return new Date(Date.UTC(year, month1to12 - 1, day));
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

export function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

/** "2024-25" -> 2024 */
export function fyStartYear(fy: string): number {
  const parsed = Number.parseInt(fy.slice(0, 4), 10);
  if (Number.isNaN(parsed)) throw new RangeError(`Malformed financial year: ${fy}`);
  return parsed;
}

/** "2024-25" -> "2025-26" (the assessment year for that FY). */
export function assessmentYearFor(fy: string): string {
  const start = fyStartYear(fy) + 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

export function fyStart(fy: string): Date {
  return utcDate(fyStartYear(fy), 4, 1);
}

export function fyEnd(fy: string): Date {
  return utcDate(fyStartYear(fy) + 1, 3, 31);
}

/** Inclusive [start, end] bounds of a TDS quarter within a financial year. */
export function quarterBounds(fy: string, quarter: Quarter): { start: Date; end: Date } {
  const y = fyStartYear(fy);
  switch (quarter) {
    case 1:
      return { start: utcDate(y, 4, 1), end: utcDate(y, 6, 30) };
    case 2:
      return { start: utcDate(y, 7, 1), end: utcDate(y, 9, 30) };
    case 3:
      return { start: utcDate(y, 10, 1), end: utcDate(y, 12, 31) };
    case 4:
      return { start: utcDate(y + 1, 1, 1), end: utcDate(y + 1, 3, 31) };
  }
}

/** Which TDS quarter a payment date falls in, for the given financial year. */
export function quarterOf(date: Date, fy: string): Quarter {
  const month = date.getUTCMonth() + 1;
  const year = date.getUTCFullYear();
  const start = fyStartYear(fy);

  if (year === start && month >= 4 && month <= 6) return 1;
  if (year === start && month >= 7 && month <= 9) return 2;
  if (year === start && month >= 10 && month <= 12) return 3;
  if (year === start + 1 && month >= 1 && month <= 3) return 4;

  throw new RangeError(
    `${date.toISOString().slice(0, 10)} is outside financial year ${fy}`,
  );
}

/**
 * The quarter a late or early filing would land in — used to inject
 * QUARTER_SHIFT_TIMING defects. Stays inside the same financial year, so the
 * assessment year (and therefore the claimability of the credit) is unchanged.
 */
export function adjacentQuarter(quarter: Quarter): Quarter {
  if (quarter === 1) return 2;
  if (quarter === 4) return 3;
  // Deterministic: shift late rather than early, which is the common real case.
  return (quarter + 1) as Quarter;
}

/** ISO date, no time component: "2025-02-15". */
export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** "15012025" — the ddmmyyyy form used inside a challan identification number. */
export function ddmmyyyy(date: Date): string {
  const d = String(date.getUTCDate()).padStart(2, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${d}${m}${date.getUTCFullYear()}`;
}

export function isValidDate(date: Date): boolean {
  return date instanceof Date && !Number.isNaN(date.getTime());
}
