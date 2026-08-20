/**
 * Display formatting for the operations console.
 *
 * Money rule for the whole codebase: amounts are stored and passed around as
 * INTEGER PAISE. Rupees exist only at the display boundary, produced here.
 * Nothing else in the app may divide by 100.
 */

const PAISE_PER_RUPEE = 100n;

/** Indian digit grouping: 12345678 -> "1,23,45,678". */
const indianGroup = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 2,
});

function toRupeeParts(paise: bigint): { negative: boolean; whole: bigint; fraction: number } {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  return {
    negative,
    whole: abs / PAISE_PER_RUPEE,
    fraction: Number(abs % PAISE_PER_RUPEE),
  };
}

/** Accepts bigint paise, or a number of paise (must be an integer). */
function normalisePaise(paise: bigint | number): bigint {
  if (typeof paise === "bigint") return paise;
  if (!Number.isInteger(paise)) {
    throw new RangeError(`Paise must be an integer, received ${paise}`);
  }
  return BigInt(paise);
}

/**
 * "₹4,26,000" — the default money rendering.
 * Paise are shown only when non-zero, so clean amounts stay scannable in tables.
 */
export function formatInr(
  paise: bigint | number,
  options: { forcePaise?: boolean; withSymbol?: boolean } = {},
): string {
  const { forcePaise = false, withSymbol = true } = options;
  const { negative, whole, fraction } = toRupeeParts(normalisePaise(paise));

  let body = indianGroup.format(whole);
  if (forcePaise || fraction !== 0) {
    body += `.${fraction.toString().padStart(2, "0")}`;
  }

  return `${negative ? "-" : ""}${withSymbol ? "₹" : ""}${body}`;
}

/** "₹2.40 Cr" / "₹19.40 L" — for KPI tiles where the exact rupee does not matter. */
export function formatInrCompact(paise: bigint | number): string {
  const { negative, whole } = toRupeeParts(normalisePaise(paise));
  const rupees = Number(whole);
  const sign = negative ? "-" : "";

  if (rupees >= 10_000_000) return `${sign}₹${(rupees / 10_000_000).toFixed(2)} Cr`;
  if (rupees >= 100_000) return `${sign}₹${(rupees / 100_000).toFixed(2)} L`;
  return `${sign}₹${indianGroup.format(whole)}`;
}

/** Exact rupees as a number. Lossy above ~₹90 trillion; fine for display only. */
export function paiseToRupees(paise: bigint | number): number {
  return Number(normalisePaise(paise)) / 100;
}

/**
 * Rupees (possibly fractional) to integer paise, rounded half-up.
 *
 * `rupees * 100` alone is not safe: 1.005 * 100 is 100.49999999999999 in IEEE-754,
 * which would round DOWN to 100 paise and quietly lose a paisa. Fixing to 4 decimals
 * first collapses that representation error before rounding.
 *
 * Note: this is the display-boundary helper. CSV ingestion (Phase 2) must parse the
 * source *string* straight into paise and never route an amount through a float.
 */
export function rupeesToPaise(rupees: number): bigint {
  if (!Number.isFinite(rupees)) {
    throw new RangeError(`Cannot convert non-finite rupees: ${rupees}`);
  }
  return BigInt(Math.round(Number((rupees * 100).toFixed(4))));
}

/** "AABCN1234K" -> "AABCN****K". Used in logs and exports, never in the authed UI. */
export function maskPan(pan: string): string {
  if (pan.length !== 10) return "*".repeat(Math.max(pan.length, 1));
  return `${pan.slice(0, 5)}****${pan.slice(9)}`;
}

/** "15 Feb 2025" — unambiguous and compact, avoids DD/MM vs MM/DD confusion. */
const dayMonthYear = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function formatDate(date: Date | string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return "—";
  return dayMonthYear.format(d);
}

/** 0.784 -> "78%" */
export function formatPercent(ratio: number, fractionDigits = 0): string {
  if (!Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(fractionDigits)}%`;
}

/** "FY 2024-25 · Q3" */
export function formatPeriod(fy: string, quarter: number): string {
  return `FY ${fy} · Q${quarter}`;
}
