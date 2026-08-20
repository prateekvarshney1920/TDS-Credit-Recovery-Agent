/**
 * Format rules for Indian tax identifiers.
 *
 * These are domain facts, not normalisation logic — Phase 2's normaliser and the
 * Phase 1 dataset validator both depend on them, so they live here.
 */

/** ABCDE1234F — five letters, four digits, one check letter. */
export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** ABCD12345E — four letters, five digits, one check letter. */
export const TAN_PATTERN = /^[A-Z]{4}[0-9]{5}[A-Z]$/;

export const isValidPan = (value: string): boolean => PAN_PATTERN.test(value);
export const isValidTan = (value: string): boolean => TAN_PATTERN.test(value);

/**
 * The 4th character of a PAN encodes the holder type. Only the codes we
 * actually generate are listed; anything else is still a structurally valid PAN.
 */
export const PAN_HOLDER_TYPE: Readonly<Record<string, string>> = {
  C: "Company",
  P: "Individual",
  H: "Hindu Undivided Family",
  F: "Firm / LLP",
  A: "Association of Persons",
  T: "Trust",
};

/** "AABCN1234K" -> "C". Returns undefined when the PAN is malformed. */
export function panHolderCode(pan: string): string | undefined {
  return isValidPan(pan) ? pan.charAt(3) : undefined;
}

/**
 * Count differing character positions between two same-length identifiers.
 * Used to describe a near-miss PAN ("differs by one character") without
 * pulling in a full edit-distance implementation — PANs are fixed width, so
 * position-wise comparison is the correct measure here.
 */
export function characterDifference(a: string, b: string): number {
  if (a.length !== b.length) return Math.max(a.length, b.length);
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) diff += 1;
  }
  return diff;
}

/** Legal-form suffixes stripped when comparing deductor names. */
export const LEGAL_SUFFIX_TOKENS: readonly string[] = [
  "PVT",
  "PRIVATE",
  "LTD",
  "LIMITED",
  "LLP",
  "LP",
  "INC",
  "CORP",
  "CO",
  "COMPANY",
  "AND",
  "INDIA",
];
