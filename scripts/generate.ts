/**
 * Generate the synthetic dataset in memory, validate it, print the summary.
 * Touches no database — this is the fast feedback loop.
 *
 *   npm run generate            (default seed)
 *   npm run generate -- 999     (any other seed)
 */
import {
  DEFAULT_SEED,
  assertValidDataset,
  formatSummary,
  generateDataset,
  summarise,
} from "@/data/generator";

const seed = Number.parseInt(process.argv[2] ?? "", 10) || DEFAULT_SEED;

const startedAt = performance.now();
const dataset = generateDataset(seed);
const generatedMs = performance.now() - startedAt;

assertValidDataset(dataset);
const validatedMs = performance.now() - startedAt;

console.log(formatSummary(summarise(dataset)));
console.log("");
console.log(
  `  generated in ${generatedMs.toFixed(0)} ms · validated in ${(validatedMs - generatedMs).toFixed(0)} ms`,
);
