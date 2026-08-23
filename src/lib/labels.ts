/**
 * Display vocabulary.
 *
 * The backend speaks in closed enums; an operator should not have to. Every
 * mapping here is pure presentation — a label and a tone. Nothing is computed,
 * nothing is renamed in a way that changes meaning, and the raw value is always
 * still available for the places that genuinely want it (evidence, audit trail).
 */

import type { CaseStatus } from "@/core/state-machine";

/** Semantic colour intent. Kept to five so status never becomes decoration. */
export type Tone = "neutral" | "info" | "warning" | "attention" | "success";

export interface StatusMeta {
  label: string;
  tone: Tone;
  /** One clause a finance operator can act on. */
  hint: string;
}

const STATUS: Record<CaseStatus, StatusMeta> = {
  DETECTED: {
    label: "Detected",
    tone: "neutral",
    hint: "Reconciliation flagged this claim. Not yet investigated.",
  },
  INVESTIGATING: {
    label: "Investigating",
    tone: "info",
    hint: "Root cause analysis in progress.",
  },
  ACTION_REQUIRED: {
    label: "Action Required",
    tone: "attention",
    hint: "Root cause known. A correction request needs drafting.",
  },
  APPROVAL_PENDING: {
    label: "Awaiting Approval",
    tone: "warning",
    hint: "A draft is ready. A human must approve before the deductor is contacted.",
  },
  CONTACTED: {
    label: "Contacted",
    tone: "info",
    hint: "The correction request has gone out.",
  },
  AWAITING_RESPONSE: {
    label: "Awaiting Response",
    tone: "info",
    hint: "Waiting for the deductor to reply.",
  },
  CORRECTION_EXPECTED: {
    label: "Correction Expected",
    tone: "info",
    hint: "The deductor says a correction statement was filed. Nothing is recovered until re-reconciliation proves it.",
  },
  VERIFICATION_PENDING: {
    label: "Verification in Progress",
    tone: "warning",
    hint: "Waiting on revised tax-credit data to re-reconcile against.",
  },
  RECOVERED: {
    label: "Recovered",
    tone: "success",
    hint: "Re-reconciliation proved the credit is now claimable.",
  },
  DISPUTED: {
    label: "Disputed",
    tone: "attention",
    hint: "The deductor disputes the deduction. Needs a human.",
  },
  ESCALATED: {
    label: "Escalated",
    tone: "attention",
    hint: "Escalated after no usable response.",
  },
  RECOVERY_FAILED: {
    label: "Recovery Failed",
    tone: "attention",
    hint: "The credit could not be recovered.",
  },
  WRITTEN_OFF: {
    label: "Written Off",
    tone: "neutral",
    hint: "Closed without recovery.",
  },
  NO_ACTION_NEEDED: {
    label: "No Action Needed",
    tone: "neutral",
    hint: "Nothing to recover from a deductor.",
  },
  MANUAL_REVIEW: {
    label: "Manual Review",
    tone: "warning",
    hint: "Parked for a person to decide.",
  },
};

export function statusMeta(status: string): StatusMeta {
  return (
    STATUS[status as CaseStatus] ?? {
      label: humanise(status),
      tone: "neutral",
      hint: "",
    }
  );
}

/** The pipeline shown on the dashboard, in workflow order. */
export const PIPELINE_STAGES: readonly CaseStatus[] = [
  "DETECTED",
  "INVESTIGATING",
  "ACTION_REQUIRED",
  "APPROVAL_PENDING",
  "CONTACTED",
  "AWAITING_RESPONSE",
  "CORRECTION_EXPECTED",
  "VERIFICATION_PENDING",
  "RECOVERED",
];

const ROOT_CAUSE_LABELS: Record<string, string> = {
  DEDUCTOR_NOT_FILED: "Never filed",
  DEDUCTOR_WRONG_PAN: "PAN mismatch",
  DEDUCTOR_WRONG_TAN: "TAN mismatch",
  SHORT_AMOUNT_REPORTED: "Short amount reported",
  RATE_APPLIED_INCORRECTLY: "Wrong rate applied",
  QUARTER_SHIFT_TIMING: "Period mismatch",
  CHALLAN_UNMATCHED_AT_TRACES: "Challan unmatched",
  DEDUCTOR_DOUBLE_REPORTED: "Reported twice",
  DUPLICATE_LEDGER_ENTRY: "Duplicate in our ledger",
  OUR_LEDGER_ERROR: "Our ledger error",
  UNKNOWN: "Unclassified",
};

export const rootCauseLabel = (value: string | null): string =>
  value ? ROOT_CAUSE_LABELS[value] ?? humanise(value) : "Unclassified";

const ACTION_LABELS: Record<string, string> = {
  FILE_MISSING_TDS_RETURN: "File the missing TDS return",
  FILE_CORRECTION_STATEMENT_PAN: "File a PAN correction statement",
  FILE_CORRECTION_STATEMENT_TAN: "File a TAN correction statement",
  FILE_CORRECTION_STATEMENT_PERIOD: "File a period correction statement",
  REQUEST_SHORT_AMOUNT_CORRECTION: "Request an amount correction",
  RESOLVE_CHALLAN_AT_TRACES: "Resolve the challan at TRACES",
  INTERNAL_LEDGER_CORRECTION: "Correct our own ledger",
  VERIFY_NEXT_TAX_STATEMENT: "Verify against the next statement",
  MANUAL_REVIEW: "Review manually",
  NO_ACTION: "No action",
};

export const actionLabel = (value: string | null): string =>
  value ? ACTION_LABELS[value] ?? humanise(value) : "—";

const OUTCOME_LABELS: Record<string, string> = {
  MATCHED: "Matched",
  PARTIAL_CREDIT: "Partial credit",
  AMOUNT_MISMATCH: "Amount mismatch",
  PERIOD_MISMATCH: "Period mismatch",
  PAN_MISMATCH: "PAN mismatch",
  TAN_MISMATCH: "TAN mismatch",
  DUPLICATE_CREDIT: "Duplicate credit",
  MISSING_CREDIT: "Missing credit",
  UNCLAIMED_CREDIT: "Unclaimed credit",
  CHALLAN_UNMATCHED: "Challan unmatched",
  UNRESOLVED: "Unresolved",
};

export const outcomeLabel = (value: string | null): string =>
  value ? OUTCOME_LABELS[value] ?? humanise(value) : "—";

const TRACK_LABELS: Record<string, string> = {
  DEDUCTOR_RECOVERY: "Deductor recovery",
  INTERNAL_CORRECTION: "Internal correction",
  CLAIM_OPPORTUNITY: "Claim opportunity",
  REVIEW_ONLY: "Review only",
};

export const trackLabel = (value: string | null): string =>
  value ? TRACK_LABELS[value] ?? humanise(value) : "Unassigned";

const MATCH_LEVEL_LABELS: Record<string, string> = {
  L1_EXACT: "L1 · Exact",
  L2_STRONG: "L2 · Strong",
  L3_TOLERANT: "L3 · Tolerant",
  L4_FUZZY: "L4 · Fuzzy",
  L4_AI_ADJUDICATED: "L4 · Adjudicated",
};

export const matchLevelLabel = (value: string | null): string =>
  value ? MATCH_LEVEL_LABELS[value] ?? humanise(value) : "No link";

const EVENT_LABELS: Record<string, string> = {
  DETECTED: "Mismatch detected",
  INVESTIGATED: "Investigation completed",
  SCORED: "Recovery scored",
  DRAFTED: "Communication drafted",
  APPROVED: "Communication approved",
  SENT: "Deductor contacted",
  REJECTED: "Draft rejected",
  REPLY_RECEIVED: "Reply received",
  TRIAGED: "Reply triaged",
  CORRECTION_EXPECTED: "Correction expected",
  VERIFICATION_STARTED: "Verification started",
  VERIFICATION_COMPLETED: "Verification passed",
  VERIFICATION_FAILED: "Verification did not prove recovery",
  VERIFIED: "Verified",
  RECOVERED: "Credit recovered",
  STATE_CHANGED: "Status changed",
};

export const eventLabel = (value: string): string =>
  EVENT_LABELS[value] ?? humanise(value);

/** Events worth showing on the executive activity feed. */
export const HEADLINE_EVENT_TYPES: readonly string[] = [
  "INVESTIGATED",
  "DRAFTED",
  "APPROVED",
  "SENT",
  "REJECTED",
  "REPLY_RECEIVED",
  "CORRECTION_EXPECTED",
  "VERIFICATION_STARTED",
  "VERIFICATION_COMPLETED",
  "VERIFICATION_FAILED",
  "RECOVERED",
];

const EVENT_TONE: Record<string, Tone> = {
  RECOVERED: "success",
  VERIFICATION_COMPLETED: "success",
  APPROVED: "success",
  SENT: "info",
  REPLY_RECEIVED: "info",
  CORRECTION_EXPECTED: "info",
  VERIFICATION_STARTED: "info",
  INVESTIGATED: "info",
  DRAFTED: "neutral",
  REJECTED: "attention",
  VERIFICATION_FAILED: "attention",
};

export const eventTone = (value: string): Tone => EVENT_TONE[value] ?? "neutral";

const VERIFICATION_LABELS: Record<string, { label: string; tone: Tone }> = {
  VERIFIED_RECOVERED: { label: "Recovered", tone: "success" },
  PARTIALLY_RESOLVED: { label: "Partially resolved", tone: "warning" },
  NOT_RESOLVED: { label: "Not resolved", tone: "attention" },
  NOT_APPLICABLE: { label: "Not applicable", tone: "neutral" },
};

export const verificationMeta = (value: string) =>
  VERIFICATION_LABELS[value] ?? { label: humanise(value), tone: "neutral" as Tone };

/** Priority bands. Three, so "high" means something. */
export function priorityBand(score: number | null): {
  label: string;
  tone: Tone;
} {
  if (score === null) return { label: "Unscored", tone: "neutral" };
  if (score >= 70) return { label: "High", tone: "attention" };
  if (score >= 45) return { label: "Medium", tone: "warning" };
  return { label: "Low", tone: "neutral" };
}

const PRIORITY_FACTOR_LABELS: Record<string, string> = {
  financialImpact: "Financial impact",
  recoveryProbability: "Recovery probability",
  evidenceConfidence: "Evidence confidence",
  urgency: "Urgency",
  effort: "Effort",
};

export const priorityFactorLabel = (key: string): string =>
  PRIORITY_FACTOR_LABELS[key] ?? humanise(key);

const SIGNAL_FIELD_LABELS: Record<string, string> = {
  tan: "Deductor TAN",
  pan: "Deductee PAN",
  tds: "TDS amount",
  date: "Transaction date",
  gross: "Gross amount",
  period: "Period",
  section: "Section",
  name: "Deductor name",
  filingStatus: "Filing status",
  candidateCount: "Candidate rows",
};

export const signalFieldLabel = (key: string): string =>
  SIGNAL_FIELD_LABELS[key] ?? humanise(key);

/**
 * How the evidence table renders one field comparison. The engine's vocabulary
 * is finer than match/mismatch, so the precise word is kept as the label and the
 * tone carries the verdict.
 */
const SIGNAL_RESULT_META: Record<string, { label: string; tone: Tone }> = {
  exact: { label: "Match", tone: "success" },
  within_tolerance: { label: "Match (within tolerance)", tone: "success" },
  adjacent: { label: "Adjacent period", tone: "warning" },
  near_miss: { label: "Near miss", tone: "attention" },
  short: { label: "Short", tone: "attention" },
  excess: { label: "Excess", tone: "attention" },
  wrong_year: { label: "Wrong year", tone: "attention" },
  different: { label: "Mismatch", tone: "attention" },
  missing: { label: "Missing", tone: "attention" },
  malformed: { label: "Malformed", tone: "attention" },
  unusable: { label: "Unusable", tone: "attention" },
};

export function signalMeta(result: string): { label: string; tone: Tone } {
  return SIGNAL_RESULT_META[result] ?? { label: humanise(result), tone: "neutral" };
}

/** SNAKE_CASE → Sentence case. The fallback for anything unmapped. */
export function humanise(value: string): string {
  const lower = value.replace(/_/g, " ").toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/**
 * Tone → classes, in one place so status colour stays consistent and never
 * becomes decoration. Every tone also carries a non-colour cue at the call site
 * (a label, a dot, or an icon), so colour is never the only signal.
 */
export const TONE_CHIP: Record<Tone, string> = {
  neutral: "border-border bg-surface-sunken text-muted-foreground",
  info: "border-brand-border bg-brand-subtle text-brand",
  warning: "border-warning-border bg-warning-subtle text-warning",
  attention: "border-danger-border bg-danger-subtle text-danger",
  success: "border-success-border bg-success-subtle text-success",
};

export const TONE_TEXT: Record<Tone, string> = {
  neutral: "text-muted-foreground",
  info: "text-brand",
  warning: "text-warning",
  attention: "text-danger",
  success: "text-success",
};

export const TONE_DOT: Record<Tone, string> = {
  neutral: "bg-muted-foreground/40",
  info: "bg-brand",
  warning: "bg-warning",
  attention: "bg-danger",
  success: "bg-success",
};

/** Bar fills for the pipeline and the root-cause breakdown. */
export const TONE_BAR: Record<Tone, string> = {
  neutral: "bg-muted-foreground/25",
  info: "bg-brand/55",
  warning: "bg-warning/55",
  attention: "bg-danger/45",
  success: "bg-success",
};
