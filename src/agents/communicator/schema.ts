/**
 * The Communication Agent's output contract.
 *
 * Same discipline as the Investigator: the action comes from the existing closed
 * set, and there is **no monetary, PAN, TAN or date field anywhere** — the draft
 * may *mention* those facts in its prose, but it is never asked to supply one as
 * data, and the fact fence checks every one it mentions against the evidence.
 *
 * Lengths are capped so a draft fits a dashboard panel and reads like a business
 * email rather than an essay.
 */

import { z } from "zod";
import { RECOVERY_ACTIONS } from "@/core/domain";

export const COMMUNICATOR_SCHEMA_VERSION = "communicator-v1";

/** Word budget for the body. The brief asks for a concise, readable request. */
export const BODY_WORD_LIMITS = { min: 60, max: 200 } as const;

export const CommunicationDraftSchema = z
  .object({
    subject: z.string().min(10).max(140),
    greeting: z.string().min(4).max(80),
    /** The request itself. Word count is checked by the guardrails. */
    body: z.string().min(200).max(1600),
    requestedAction: z.enum(RECOVERY_ACTIONS),
    /** One sentence naming exactly what the deductor must change. */
    requestedCorrection: z.string().min(15).max(240),
    /**
     * The facts the request rests on, each drawn from the case evidence. These
     * are shown alongside the draft so a reviewer can check them at a glance.
     */
    supportingFacts: z.array(z.string().min(8).max(200)).min(2).max(5),
    tone: z.literal("PROFESSIONAL"),
    /** Always true. A draft is never self-approving. */
    requiresHumanApproval: z.literal(true),
  })
  .strict();

export type CommunicationDraft = z.infer<typeof CommunicationDraftSchema>;

/**
 * Actions that legitimately produce a deductor-facing request. Anything outside
 * this set must not become an email — it is internal work.
 */
export const EXTERNAL_REQUEST_ACTIONS: readonly string[] = [
  "FILE_MISSING_TDS_RETURN",
  "FILE_CORRECTION_STATEMENT_PAN",
  "FILE_CORRECTION_STATEMENT_TAN",
  "FILE_CORRECTION_STATEMENT_PERIOD",
  "REQUEST_SHORT_AMOUNT_CORRECTION",
  "RESOLVE_CHALLAN_AT_TRACES",
];

/**
 * The communication type, derived from the action rather than invented. Used for
 * the template id and for display; the action stays the authoritative field.
 */
export const COMMUNICATION_TYPE_BY_ACTION: Readonly<Record<string, string>> = {
  FILE_CORRECTION_STATEMENT_PAN: "PAN_CORRECTION_REQUEST",
  FILE_CORRECTION_STATEMENT_TAN: "TAN_CORRECTION_REQUEST",
  FILE_CORRECTION_STATEMENT_PERIOD: "PERIOD_CORRECTION_REQUEST",
  REQUEST_SHORT_AMOUNT_CORRECTION: "SHORT_TDS_CORRECTION_REQUEST",
  FILE_MISSING_TDS_RETURN: "MISSING_FILING_FOLLOW_UP",
  RESOLVE_CHALLAN_AT_TRACES: "CHALLAN_RESOLUTION_REQUEST",
  INTERNAL_LEDGER_CORRECTION: "INTERNAL_CORRECTION",
  VERIFY_NEXT_TAX_STATEMENT: "INTERNAL_CORRECTION",
  MANUAL_REVIEW: "INTERNAL_CORRECTION",
  NO_ACTION: "INTERNAL_CORRECTION",
};
