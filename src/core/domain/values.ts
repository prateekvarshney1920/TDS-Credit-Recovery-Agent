/**
 * Closed value sets for the whole system.
 *
 * SQLite has no enums, so these values live in Prisma as plain `String` columns.
 * This file is the single source of truth: Prisma comments, CSV fixtures, the
 * reconciliation engine, and (from Phase 4) every AI output schema must draw
 * their allowed values from here and nowhere else.
 *
 * Adding a member is a deliberate act — the reconciliation engine, the scoring
 * model and the UI all switch on these sets exhaustively.
 */

/** Narrowing helper for the `is*` guards below. */
export function isMemberOf<T extends readonly string[]>(
  values: T,
  value: string,
): value is T[number] {
  return (values as readonly string[]).includes(value);
}

// ─── Tax sections ────────────────────────────────────────────────────────────
// Non-salary TDS only. Salary (24Q) and non-resident (27Q) are out of scope.

export const SECTIONS = ["194C", "194H", "194J", "194O", "194Q"] as const;
export type Section = (typeof SECTIONS)[number];
export const isSection = (v: string): v is Section => isMemberOf(SECTIONS, v);

/** Statutory rate in basis points (200 = 2.00%). One rate per section for FY 2024-25. */
export const SECTION_RATE_BPS: Readonly<Record<Section, number>> = {
  "194C": 200, // contractor payments
  "194H": 500, // commission / brokerage
  "194J": 1000, // professional & technical fees
  "194O": 100, // e-commerce operator
  "194Q": 10, // purchase of goods
};

export const SECTION_LABELS: Readonly<Record<Section, string>> = {
  "194C": "Contractor payments",
  "194H": "Commission / brokerage",
  "194J": "Professional & technical fees",
  "194O": "E-commerce operator",
  "194Q": "Purchase of goods",
};

// ─── Match outcome (per ledger row, produced by the Phase 2 engine) ──────────

/**
 * MATCHED produces no case. The other ten are mismatch types and each opens a
 * MismatchCase, which is why `MISMATCH_TYPES` excludes MATCHED.
 *
 * PARTIAL_CREDIT vs AMOUNT_MISMATCH is a deliberate, non-overlapping split:
 *   PARTIAL_CREDIT  — credited < expected (a shortfall we can recover)
 *   AMOUNT_MISMATCH — credited > expected (excess credit; a risk, not a recovery)
 */
export const MATCH_OUTCOMES = [
  "MATCHED",
  "PARTIAL_CREDIT",
  "AMOUNT_MISMATCH",
  "PERIOD_MISMATCH",
  "PAN_MISMATCH",
  "TAN_MISMATCH",
  "DUPLICATE_CREDIT",
  "MISSING_CREDIT",
  "UNCLAIMED_CREDIT",
  "CHALLAN_UNMATCHED",
  "UNRESOLVED",
] as const;
export type MatchOutcome = (typeof MATCH_OUTCOMES)[number];
export const isMatchOutcome = (v: string): v is MatchOutcome =>
  isMemberOf(MATCH_OUTCOMES, v);

export const MISMATCH_TYPES = MATCH_OUTCOMES.filter(
  (o): o is Exclude<MatchOutcome, "MATCHED"> => o !== "MATCHED",
);
export type MismatchType = Exclude<MatchOutcome, "MATCHED">;
export const isMismatchType = (v: string): v is MismatchType =>
  v !== "MATCHED" && isMemberOf(MATCH_OUTCOMES, v);

// ─── Match level (how confidently a pair was linked) ────────────────────────

export const MATCH_LEVELS = [
  "L1_EXACT",
  "L2_STRONG",
  "L3_TOLERANT",
  "L4_FUZZY",
  "L4_AI_ADJUDICATED",
] as const;
export type MatchLevel = (typeof MATCH_LEVELS)[number];
export const isMatchLevel = (v: string): v is MatchLevel =>
  isMemberOf(MATCH_LEVELS, v);

// ─── Root causes ─────────────────────────────────────────────────────────────

/**
 * Why the credit is missing or wrong. From Phase 4 this is the only vocabulary
 * the Investigator may return — it cannot invent a value.
 *
 * DEDUCTOR_DOUBLE_REPORTED is an addition to the taxonomy in PLAN.md: the
 * approved defect mix includes "two tax-credit rows for one ledger claim", and
 * the original ten had no cause for it. DUPLICATE_LEDGER_ENTRY stays for the
 * mirror-image case where *we* booked the same invoice twice.
 */
export const ROOT_CAUSES = [
  "DEDUCTOR_NOT_FILED",
  "DEDUCTOR_WRONG_PAN",
  "DEDUCTOR_WRONG_TAN",
  "SHORT_AMOUNT_REPORTED",
  "RATE_APPLIED_INCORRECTLY",
  "QUARTER_SHIFT_TIMING",
  "CHALLAN_UNMATCHED_AT_TRACES",
  "DEDUCTOR_DOUBLE_REPORTED",
  "DUPLICATE_LEDGER_ENTRY",
  "OUR_LEDGER_ERROR",
  "UNKNOWN",
] as const;
export type RootCause = (typeof ROOT_CAUSES)[number];
export const isRootCause = (v: string): v is RootCause =>
  isMemberOf(ROOT_CAUSES, v);

/** Who has to act. Recorded per case; drives the effort factor in Phase 3. */
export const ACTORS_RESPONSIBLE = ["DEDUCTOR", "OUR_FINANCE", "TAX_CONSULTANT"] as const;
export type ActorResponsible = (typeof ACTORS_RESPONSIBLE)[number];

/** True when nothing is recoverable from the deductor — the fix is on our side. */
export const INTERNAL_ROOT_CAUSES: readonly RootCause[] = [
  "DUPLICATE_LEDGER_ENTRY",
  "OUR_LEDGER_ERROR",
];

// ─── Recovery actions ────────────────────────────────────────────────────────

/**
 * The closed set of things we may ask for. Phase 2/3 owns the mapping from root
 * cause to action; this file only fixes the vocabulary.
 *
 * FILE_MISSING_TDS_RETURN and FILE_CORRECTION_STATEMENT_PERIOD are additions to
 * the list in the Phase 1 brief, which had no action for the two largest defect
 * buckets (deductor never filed, 9%; quarter shift, 5%).
 */
export const RECOVERY_ACTIONS = [
  "FILE_MISSING_TDS_RETURN",
  "FILE_CORRECTION_STATEMENT_PAN",
  "FILE_CORRECTION_STATEMENT_TAN",
  "FILE_CORRECTION_STATEMENT_PERIOD",
  "REQUEST_SHORT_AMOUNT_CORRECTION",
  "RESOLVE_CHALLAN_AT_TRACES",
  "INTERNAL_LEDGER_CORRECTION",
  "VERIFY_NEXT_TAX_STATEMENT",
  "MANUAL_REVIEW",
  "NO_ACTION",
] as const;
export type RecoveryAction = (typeof RECOVERY_ACTIONS)[number];
export const isRecoveryAction = (v: string): v is RecoveryAction =>
  isMemberOf(RECOVERY_ACTIONS, v);

// ─── Ground truth (evaluation only) ──────────────────────────────────────────

/**
 * What the generator actually injected. Written to `gtDefect`.
 *
 * HARD RULE: only the evaluation harness may read this. The reconciliation
 * engine must never load it, and it must never reach an AI prompt.
 */
export const GROUND_TRUTH_DEFECTS = ["CLEAN", ...ROOT_CAUSES] as const;
export type GroundTruthDefect = (typeof GROUND_TRUTH_DEFECTS)[number];
export const isGroundTruthDefect = (v: string): v is GroundTruthDefect =>
  isMemberOf(GROUND_TRUTH_DEFECTS, v);

// ─── 26AS filing status ──────────────────────────────────────────────────────

/** Booking status as reported in Form 26AS Part A. */
export const FILING_STATUSES = ["F", "U", "O", "P"] as const;
export type FilingStatus = (typeof FILING_STATUSES)[number];
export const isFilingStatus = (v: string): v is FilingStatus =>
  isMemberOf(FILING_STATUSES, v);

export const FILING_STATUS_LABELS: Readonly<Record<FilingStatus, string>> = {
  F: "Final",
  U: "Unmatched",
  O: "Overbooked",
  P: "Provisional",
};

/** Statuses where a credit is reported but not yet usable. */
export const UNUSABLE_FILING_STATUSES: readonly FilingStatus[] = ["U", "O"];

// ─── Deductor and ledger ─────────────────────────────────────────────────────

export const DEDUCTOR_SEGMENTS = ["ENTERPRISE", "MID", "SMB"] as const;
export type DeductorSegment = (typeof DEDUCTOR_SEGMENTS)[number];

export const BOOK_STATUSES = ["BOOKED", "REVERSED"] as const;
export type BookStatus = (typeof BOOK_STATUSES)[number];

export const QUARTERS = [1, 2, 3, 4] as const;
export type Quarter = (typeof QUARTERS)[number];
export const isQuarter = (v: number): v is Quarter =>
  v === 1 || v === 2 || v === 3 || v === 4;

// ─── Provenance and audit ────────────────────────────────────────────────────

export const ACTORS = ["SYSTEM", "AI", "HUMAN"] as const;
export type Actor = (typeof ACTORS)[number];
export const isActor = (v: string): v is Actor => isMemberOf(ACTORS, v);

export const ROOT_CAUSE_SOURCES = ["RULE", "AI"] as const;
export type RootCauseSource = (typeof ROOT_CAUSE_SOURCES)[number];

export const CASE_EVENT_TYPES = [
  "DETECTED",
  "INVESTIGATED",
  "SCORED",
  "DRAFTED",
  "APPROVED",
  "SENT",
  "REPLY_RECEIVED",
  "TRIAGED",
  "STATE_CHANGED",
  "VERIFIED",
  "RECOVERED",
  /** A human declined a drafted communication. Added in Phase 5. */
  "REJECTED",
  /** Phase 6, the closed recovery loop. */
  "CORRECTION_EXPECTED",
  "VERIFICATION_STARTED",
  "VERIFICATION_COMPLETED",
  "VERIFICATION_FAILED",
] as const;
export type CaseEventType = (typeof CASE_EVENT_TYPES)[number];

export const COMMUNICATION_KINDS = [
  "INITIAL_REQUEST",
  "FOLLOWUP_1",
  "FOLLOWUP_2",
  "ESCALATION",
  "CONFIRMATION",
] as const;
export type CommunicationKind = (typeof COMMUNICATION_KINDS)[number];

export const COMMUNICATION_STATUSES = [
  "DRAFT",
  "APPROVED",
  "SENT",
  "REJECTED",
  /** Guardrails refused the draft. It is never presented for approval. */
  "REVIEW_REQUIRED",
] as const;
export type CommunicationStatus = (typeof COMMUNICATION_STATUSES)[number];

/**
 * The verdict of one re-reconciliation against a revised tax statement.
 *
 * VERIFIED_RECOVERED is the only one that permits RECOVERED, and it is derived
 * from the reconciliation engine's own MATCHED outcome — never asserted.
 */
export const VERIFICATION_STATUSES = [
  "VERIFIED_RECOVERED",
  "PARTIALLY_RESOLVED",
  "NOT_RESOLVED",
  "NOT_APPLICABLE",
] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];
export const isVerificationStatus = (v: string): v is VerificationStatus =>
  isMemberOf(VERIFICATION_STATUSES, v);

/**
 * A simulated deductor reply. The simulation moves the case through the workflow
 * and moves no money: only verification can do that.
 */
export const DEDUCTOR_RESPONSE_TYPES = [
  "CORRECTION_FILED",
  "NO_RESPONSE",
  "DISPUTED",
] as const;
export type DeductorResponseType = (typeof DEDUCTOR_RESPONSE_TYPES)[number];

export const AI_AGENTS = ["INVESTIGATOR", "COMMUNICATOR", "TRIAGE"] as const;
export type AiAgent = (typeof AI_AGENTS)[number];

export const AI_CALL_SOURCES = ["LIVE", "CACHE", "FALLBACK"] as const;
export type AiCallSource = (typeof AI_CALL_SOURCES)[number];
