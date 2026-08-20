/**
 * Recovery case lifecycle.
 *
 * One explicit transition map, no implicit edges. Everything that wants to move
 * a case — the engine, a human action, and from Phase 7 an AI triage proposal —
 * goes through here.
 *
 * Two invariants this file exists to protect:
 *
 *  1. RECOVERED is reachable only from VERIFICATION_PENDING. A case cannot jump
 *     to recovered from "we sent an email"; the credit has to be re-reconciled
 *     first.
 *  2. RECOVERED may only be entered by the SYSTEM actor. Recovery is *derived*
 *     by re-running reconciliation against a revised tax statement — never
 *     asserted by a model, and not by a human clicking a button either.
 *
 * MANUAL_REVIEW is the safe fallback: any rejected proposal can be routed there
 * instead of throwing, so a case can never wedge in an unhandled state.
 *
 * No LLM logic lives here.
 */

import { isMemberOf } from "@/core/domain/values";

export const CASE_STATUSES = [
  "DETECTED",
  "INVESTIGATING",
  "ACTION_REQUIRED",
  "APPROVAL_PENDING",
  "CONTACTED",
  "AWAITING_RESPONSE",
  "CORRECTION_EXPECTED",
  "VERIFICATION_PENDING",
  "RECOVERED",
  "DISPUTED",
  "ESCALATED",
  "RECOVERY_FAILED",
  "WRITTEN_OFF",
  "NO_ACTION_NEEDED",
  "MANUAL_REVIEW",
] as const;

export type CaseStatus = (typeof CASE_STATUSES)[number];

export const isCaseStatus = (value: string): value is CaseStatus =>
  isMemberOf(CASE_STATUSES, value);

/** The status every new case starts in. */
export const INITIAL_CASE_STATUS: CaseStatus = "DETECTED";

/** The safe fallback for any rejected or unrecognised proposal. */
export const FALLBACK_CASE_STATUS: CaseStatus = "MANUAL_REVIEW";

/**
 * ALLOWED[from] = the complete set of states reachable from `from`.
 * An empty array means the state is terminal.
 */
export const ALLOWED_TRANSITIONS: Readonly<
  Record<CaseStatus, readonly CaseStatus[]>
> = {
  // A freshly detected mismatch is either investigated or, if it is plainly an
  // internal bookkeeping error, closed without contacting anyone.
  DETECTED: ["INVESTIGATING", "NO_ACTION_NEEDED", "MANUAL_REVIEW"],

  INVESTIGATING: ["ACTION_REQUIRED", "NO_ACTION_NEEDED", "MANUAL_REVIEW"],

  // Root cause known. Either draft an approach or write the amount off.
  ACTION_REQUIRED: ["APPROVAL_PENDING", "WRITTEN_OFF", "MANUAL_REVIEW"],

  // A human reviews the draft. Rejecting it sends the case back for redrafting.
  APPROVAL_PENDING: ["CONTACTED", "ACTION_REQUIRED", "MANUAL_REVIEW"],

  CONTACTED: ["AWAITING_RESPONSE", "MANUAL_REVIEW"],

  // APPROVAL_PENDING here is the follow-up loop: draft a chaser, approve, resend.
  AWAITING_RESPONSE: [
    "CORRECTION_EXPECTED",
    "DISPUTED",
    "ESCALATED",
    "APPROVAL_PENDING",
    "MANUAL_REVIEW",
  ],

  // The deductor committed to filing a correction.
  CORRECTION_EXPECTED: ["VERIFICATION_PENDING", "ESCALATED", "MANUAL_REVIEW"],

  // The only gateway to RECOVERED.
  VERIFICATION_PENDING: [
    "RECOVERED",
    "RECOVERY_FAILED",
    "ESCALATED",
    "MANUAL_REVIEW",
  ],

  DISPUTED: ["ESCALATED", "WRITTEN_OFF", "MANUAL_REVIEW"],

  // Escalation can loop back into a fresh contact, or straight to verification if
  // the deductor confirms they have already filed.
  ESCALATED: [
    "APPROVAL_PENDING",
    "VERIFICATION_PENDING",
    "WRITTEN_OFF",
    "MANUAL_REVIEW",
  ],

  RECOVERY_FAILED: ["WRITTEN_OFF", "MANUAL_REVIEW"],

  // A human decides where a parked case goes next.
  MANUAL_REVIEW: [
    "INVESTIGATING",
    "ACTION_REQUIRED",
    "VERIFICATION_PENDING",
    "NO_ACTION_NEEDED",
    "WRITTEN_OFF",
  ],

  // Terminal.
  RECOVERED: [],
  WRITTEN_OFF: [],
  NO_ACTION_NEEDED: [],
};

export const TERMINAL_CASE_STATUSES: readonly CaseStatus[] = CASE_STATUSES.filter(
  (status) => ALLOWED_TRANSITIONS[status].length === 0,
);

/**
 * Statuses only the SYSTEM may enter. Recovery is proven by re-reconciliation,
 * so neither an AI proposal nor a human override can set it directly.
 */
export const SYSTEM_ONLY_STATUSES: readonly CaseStatus[] = ["RECOVERED"];

/** Statuses that mean "a person needs to look at this". */
export const NEEDS_HUMAN_STATUSES: readonly CaseStatus[] = [
  "APPROVAL_PENDING",
  "MANUAL_REVIEW",
  "DISPUTED",
];

export const isTerminal = (status: CaseStatus): boolean =>
  ALLOWED_TRANSITIONS[status].length === 0;

export const nextStates = (status: CaseStatus): readonly CaseStatus[] =>
  ALLOWED_TRANSITIONS[status];

export class IllegalCaseTransitionError extends Error {
  readonly from: CaseStatus;
  readonly to: string;
  readonly reason: string;

  constructor(from: CaseStatus, to: string, reason: string) {
    super(`Illegal case transition ${from} -> ${to}: ${reason}`);
    this.name = "IllegalCaseTransitionError";
    this.from = from;
    this.to = to;
    this.reason = reason;
  }
}

/** Who is asking for the transition. Gates SYSTEM_ONLY_STATUSES. */
export type TransitionActor = "SYSTEM" | "AI" | "HUMAN";

export interface TransitionCheck {
  ok: boolean;
  /** Present only when `ok` is false. */
  reason?: string;
}

/**
 * Pure predicate: is this edge in the map, and is the actor permitted to use it?
 * Unknown target strings are rejected rather than coerced.
 */
export function checkTransition(
  from: CaseStatus,
  to: string,
  actor: TransitionActor = "SYSTEM",
): TransitionCheck {
  if (!isCaseStatus(to)) {
    return { ok: false, reason: `"${to}" is not a known case status` };
  }

  if (from === to) {
    return { ok: false, reason: "a transition must change the status" };
  }

  if (isTerminal(from)) {
    return { ok: false, reason: `${from} is terminal` };
  }

  if (!ALLOWED_TRANSITIONS[from].includes(to)) {
    return {
      ok: false,
      reason: `not reachable from ${from} (allowed: ${ALLOWED_TRANSITIONS[from].join(", ")})`,
    };
  }

  if (SYSTEM_ONLY_STATUSES.includes(to) && actor !== "SYSTEM") {
    return {
      ok: false,
      reason: `${to} may only be set by SYSTEM after verification, not by ${actor}`,
    };
  }

  return { ok: true };
}

export const canTransition = (
  from: CaseStatus,
  to: string,
  actor: TransitionActor = "SYSTEM",
): boolean => checkTransition(from, to, actor).ok;

/** Throws `IllegalCaseTransitionError` when the edge is not permitted. */
export function assertTransition(
  from: CaseStatus,
  to: string,
  actor: TransitionActor = "SYSTEM",
): CaseStatus {
  const result = checkTransition(from, to, actor);
  if (!result.ok) {
    throw new IllegalCaseTransitionError(from, to, result.reason ?? "rejected");
  }
  return to as CaseStatus;
}

export interface ResolvedTransition {
  /** Where the case should actually go. */
  next: CaseStatus;
  /** False when the proposal was rejected and `next` is the fallback. */
  accepted: boolean;
  /** Present when the proposal was rejected. */
  rejectionReason?: string;
}

/**
 * The safe path, used for anything proposed rather than computed — in
 * particular AI triage output in Phase 7.
 *
 * A rejected proposal never throws and never wedges the case: it parks in
 * MANUAL_REVIEW with the reason recorded, so a human decides instead.
 */
export function resolveProposedTransition(
  from: CaseStatus,
  proposed: string,
  actor: TransitionActor = "AI",
): ResolvedTransition {
  const result = checkTransition(from, proposed, actor);
  if (result.ok) {
    return { next: proposed as CaseStatus, accepted: true };
  }

  // If the case is already parked there, leave it — MANUAL_REVIEW -> MANUAL_REVIEW
  // is not a legal edge and re-parking would throw.
  const next =
    from === FALLBACK_CASE_STATUS ||
    !ALLOWED_TRANSITIONS[from].includes(FALLBACK_CASE_STATUS)
      ? from
      : FALLBACK_CASE_STATUS;

  return {
    next,
    accepted: false,
    rejectionReason: result.reason ?? "rejected",
  };
}
