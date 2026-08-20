/** Generator barrel. Import from "@/data/generator". */
export {
  DEFAULT_SEED,
  TARGET_DEDUCTORS,
  TARGET_LEDGER_ROWS,
  REVISED_Q3_CORRECTION_RATE,
  corruptPan,
  generateDataset,
  totals,
} from "@/data/generator/generate";
export type { GeneratedDataset } from "@/data/generator/generate";
export {
  DatasetValidationError,
  assertValidDataset,
  validateDataset,
} from "@/data/generator/validate";
export type { ValidationIssue } from "@/data/generator/validate";
export { formatSummary, summarise } from "@/data/generator/summary";
export type { DatasetSummary } from "@/data/generator/summary";
