/**
 * Reference pools for generated deductors.
 *
 * All names are invented. They are deliberately not the names of real companies,
 * and no pool entry is derived from a real person or organisation.
 */

/** 30 invented brand words. Combined with a trade word to form a legal name. */
export const BRAND_WORDS: readonly string[] = [
  "Meridian", "Auric", "Cobalt", "Sundara", "Vantara", "Nimbus", "Aravalli",
  "Kestrel", "Bramha", "Orion", "Saffron", "Kaveri", "Zephyr", "Tarang",
  "Onyx", "Peregrine", "Nilgiri", "Quartz", "Sarthak", "Vireo", "Chandra",
  "Ferrite", "Loka", "Marigold", "Ashwa", "Beacon", "Trident", "Halcyon",
  "Girija", "Umbra",
];

/** 14 trade words, each mapped to a sector below. */
export const TRADE_WORDS: readonly string[] = [
  "Retail Solutions", "Infra Projects", "Logistics", "Infotech", "Media Networks",
  "Consulting", "Healthcare", "Textiles", "Agritech", "Financial Services",
  "Engineering Works", "Pharma", "Hospitality", "Distribution",
];

export const SECTOR_BY_TRADE: Readonly<Record<string, string>> = {
  "Retail Solutions": "Retail",
  "Infra Projects": "Infrastructure",
  Logistics: "Transport & Logistics",
  Infotech: "Information Technology",
  "Media Networks": "Media",
  Consulting: "Professional Services",
  Healthcare: "Healthcare",
  Textiles: "Manufacturing",
  Agritech: "Agriculture",
  "Financial Services": "BFSI",
  "Engineering Works": "Manufacturing",
  Pharma: "Pharmaceuticals",
  Hospitality: "Hospitality",
  Distribution: "Wholesale & Distribution",
};

/** Legal suffixes, weighted towards private limited companies. */
export const LEGAL_SUFFIXES: ReadonlyArray<readonly [string, number]> = [
  ["Pvt Ltd", 46],
  ["Private Limited", 26],
  ["Limited", 12],
  ["LLP", 10],
  ["& Co", 6],
];

/** TAN city codes — the first three characters of a TAN. */
export const TAN_CITY_CODES: readonly string[] = [
  "MUM", "DEL", "BLR", "CHE", "HYD", "PNE", "AHM", "KOL", "JAI", "CHG",
  "LKN", "IND", "NAG", "SUR", "CAL",
];

/** Invented contact first names. */
export const CONTACT_FIRST_NAMES: readonly string[] = [
  "Aarti", "Rohit", "Meera", "Vikram", "Sneha", "Karthik", "Divya", "Anand",
  "Pooja", "Sameer", "Nisha", "Rahul", "Kavya", "Arjun", "Shalini", "Deepak",
  "Ritu", "Manish", "Priya", "Sanjay",
];

/** Invented contact surnames. */
export const CONTACT_LAST_NAMES: readonly string[] = [
  "Iyer", "Sharma", "Nair", "Reddy", "Bose", "Kulkarni", "Menon", "Gupta",
  "Rao", "Chatterjee", "Desai", "Pillai", "Joshi", "Verma", "Shetty", "Banerjee",
];

/** Finance-function role words used to build a plausible contact email local part. */
export const CONTACT_ROLES: readonly string[] = [
  "accounts", "finance", "taxation", "ap", "compliance",
];

/**
 * How the same deductor's name gets typed into our ledger. Applied to produce
 * `deductorNameRaw`, so the reconciliation engine has to cope with real-world
 * inconsistency instead of exact string equality.
 */
export type NameNoise =
  | "EXACT"
  | "UPPERCASE"
  | "LOWERCASE"
  | "ABBREVIATED_SUFFIX"
  | "EXPANDED_SUFFIX"
  | "TRAILING_SPACE"
  | "NO_SUFFIX"
  | "DOTTED_SUFFIX";

export const NAME_NOISE_WEIGHTS: ReadonlyArray<readonly [NameNoise, number]> = [
  ["EXACT", 40],
  ["UPPERCASE", 16],
  ["ABBREVIATED_SUFFIX", 12],
  ["EXPANDED_SUFFIX", 10],
  ["NO_SUFFIX", 8],
  ["LOWERCASE", 6],
  ["TRAILING_SPACE", 4],
  ["DOTTED_SUFFIX", 4],
];

export function applyNameNoise(name: string, noise: NameNoise): string {
  switch (noise) {
    case "EXACT":
      return name;
    case "UPPERCASE":
      return name.toUpperCase();
    case "LOWERCASE":
      return name.toLowerCase();
    case "ABBREVIATED_SUFFIX":
      return name.replace("Private Limited", "Pvt Ltd").replace("Limited", "Ltd");
    case "EXPANDED_SUFFIX":
      return name.replace("Pvt Ltd", "Private Limited");
    case "TRAILING_SPACE":
      return `  ${name} `;
    case "NO_SUFFIX":
      return name
        .replace(/\s+(Pvt Ltd|Private Limited|Limited|LLP|& Co)$/, "")
        .trim();
    case "DOTTED_SUFFIX":
      return name.replace("Pvt Ltd", "Pvt. Ltd.").replace("& Co", "& Co.");
  }
}

/** Uppercase, punctuation-free, legal-suffix-free, token-sorted comparison key. */
export function normalizeName(name: string): string {
  const stripped = name
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .filter(
      (token) =>
        ![
          "PVT",
          "PRIVATE",
          "LTD",
          "LIMITED",
          "LLP",
          "CO",
          "COMPANY",
          "AND",
          "INDIA",
        ].includes(token),
    );
  return stripped.sort().join(" ");
}
