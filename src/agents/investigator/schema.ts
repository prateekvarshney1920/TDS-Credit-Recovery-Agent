/**
 * The investigator's output contract.
 *
 * Every categorical field draws on a closed set that already exists in
 * `src/core/domain`, so the model cannot invent a root cause or an action. There
 * is deliberately **no monetary field anywhere in this schema** — the model is
 * never asked for an amount, so it cannot fabricate one.
 *
 * Field lengths are capped to keep the result displayable in a dashboard rather
 * than an essay.
 */

import { z } from "zod";
import { RECOVERY_ACTIONS, ROOT_CAUSES } from "@/core/domain";

export const INVESTIGATOR_SCHEMA_VERSION = "investigator-v1";

export const EVIDENCE_IMPORTANCE = ["HIGH", "MEDIUM", "LOW"] as const;
export const EFFORT_LEVELS = ["LOW", "MEDIUM", "HIGH"] as const;

/**
 * Which observations the model may cite. These are the signal fields the
 * deterministic engine actually produced, plus two case-level facts — so a
 * citation can always be traced back to something real.
 */
export const CITABLE_FIELDS = [
  "pan",
  "tan",
  "tds",
  "gross",
  "date",
  "period",
  "section",
  "name",
  "filingStatus",
  "candidateCount",
  "deductorHistory",
] as const;

export const InvestigationResultSchema = z
  .object({
    finding: z.object({
      /** Must be a known cause. Divergence from the engine is checked later. */
      rootCause: z.enum(ROOT_CAUSES),
      confidence: z.number().min(0).max(1),
      /** 1–2 sentences. */
      whatHappened: z.string().min(20).max(400),
      /** 1 sentence. */
      whyItMatters: z.string().min(15).max(240),
    }),
    evidence: z
      .array(
        z.object({
          field: z.enum(CITABLE_FIELDS),
          observation: z.string().min(10).max(240),
          importance: z.enum(EVIDENCE_IMPORTANCE),
        }),
      )
      .min(2)
      .max(4),
    recovery: z.object({
      recommendedAction: z.enum(RECOVERY_ACTIONS),
      reason: z.string().min(15).max(300),
      expectedOutcome: z.string().min(10).max(240),
      estimatedEffort: z.enum(EFFORT_LEVELS),
    }),
    communication: z.object({
      shouldContactDeductor: z.boolean(),
      reason: z.string().min(10).max(240),
    }),
    uncertainty: z.object({
      hasMaterialUncertainty: z.boolean(),
      /** What the evidence cannot establish. Empty when there is nothing. */
      reason: z.string().max(240),
    }),
  })
  .strict();

export type InvestigationResult = z.infer<typeof InvestigationResultSchema>;

/** Actions that involve asking the deductor to do something. */
export const DEDUCTOR_FACING_ACTIONS: readonly string[] = [
  "FILE_MISSING_TDS_RETURN",
  "FILE_CORRECTION_STATEMENT_PAN",
  "FILE_CORRECTION_STATEMENT_TAN",
  "FILE_CORRECTION_STATEMENT_PERIOD",
  "REQUEST_SHORT_AMOUNT_CORRECTION",
  "RESOLVE_CHALLAN_AT_TRACES",
];
