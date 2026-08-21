/**
 * Integer money. Every function here takes and returns `bigint` paise.
 *
 * There is no float arithmetic in this file and none in the generator. Amounts
 * are built from whole rupees, and TDS is derived with integer division —
 * nothing is computed as a float and rounded afterwards.
 */

export const PAISE_PER_RUPEE = 100n;
const BPS_DENOMINATOR = 10_000n;

export function rupeesToPaise(rupees: number | bigint): bigint {
  if (typeof rupees === "bigint") return rupees * PAISE_PER_RUPEE;
  if (!Number.isInteger(rupees)) {
    throw new RangeError(`rupeesToPaise expects whole rupees, got ${rupees}`);
  }
  return BigInt(rupees) * PAISE_PER_RUPEE;
}

/** Round paise to the nearest whole rupee (half away from zero). */
export function roundToRupee(paise: bigint): bigint {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const rounded = ((abs + 50n) / PAISE_PER_RUPEE) * PAISE_PER_RUPEE;
  return negative ? -rounded : rounded;
}

/**
 * TDS at a basis-point rate, rounded to the nearest rupee — which is how TDS is
 * actually deducted. Pure integer arithmetic.
 */
export function tdsAtBps(grossPaise: bigint, rateBps: number): bigint {
  if (!Number.isInteger(rateBps) || rateBps < 0) {
    throw new RangeError(`rateBps must be a non-negative integer, got ${rateBps}`);
  }
  const exact = (grossPaise * BigInt(rateBps) + BPS_DENOMINATOR / 2n) / BPS_DENOMINATOR;
  return roundToRupee(exact);
}

/** Apply a percentage to an amount using integer maths. `percent` is 0..100. */
export function percentOf(paise: bigint, percent: number): bigint {
  if (!Number.isInteger(percent)) {
    throw new RangeError(`percentOf expects an integer percent, got ${percent}`);
  }
  return roundToRupee((paise * BigInt(percent)) / 100n);
}

/**
 * "42600000" paise -> "426000.00".
 *
 * The CSV serialisation of an amount. Built by string concatenation from the
 * integer, so no value ever passes through a float on its way to a file.
 */
export function paiseToRupeeString(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const whole = abs / PAISE_PER_RUPEE;
  const fraction = abs % PAISE_PER_RUPEE;
  return `${negative ? "-" : ""}${whole}.${fraction.toString().padStart(2, "0")}`;
}

/** Basis points -> the decimal rate string a ledger export would carry: 500 -> "5.00". */
export function bpsToRateString(rateBps: number): string {
  const whole = Math.trunc(rateBps / 100);
  const fraction = Math.abs(rateBps % 100);
  return `${whole}.${fraction.toString().padStart(2, "0")}`;
}

export function sumPaise(values: Iterable<bigint>): bigint {
  let total = 0n;
  for (const value of values) total += value;
  return total;
}
