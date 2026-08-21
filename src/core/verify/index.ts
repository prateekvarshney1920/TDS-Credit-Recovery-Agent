/**
 * Verification criteria — the deterministic rule that decides whether a credit
 * has actually been recovered.
 *
 * The invariant this module exists to protect:
 *
 *   RECOVERED is *derived* from re-reconciliation, never asserted.
 *
 * Nothing here looks at a case id, a statement version, a deductor's promise, or
 * an AI confidence. The only input that can produce `VERIFIED_RECOVERED` is the
 * reconciliation engine's own verdict on the *revised* statement: the same
 * engine, the same matching rules, the same vetoes, run again over new data.
 *
 * Pure. No database, no clock, no model. Integer paise throughout.
 */

import type { MatchLevel, MatchOutcome, MismatchType, VerificationStatus } from "@/core/domain";
import type { CaseStatus } from "@/core/state-machine";

/**
 * Case states from which verification may be attempted — i.e. the case really
 * was in a correction workflow.
 *
 * `MANUAL_REVIEW` can reach `VERIFICATION_PENDING` in the state machine, but a
 * parked case is not a correction workflow, so it is deliberately excluded here.
 * A human moves it back into the flow first.
 */
export const VERIFIABLE_FROM_STATUSES: readonly CaseStatus[] = [
  "CORRECTION_EXPECTED",
  "VERIFICATION_PENDING",
  "ESCALATED",
];

export const VERIFICATION_CODES = [
  /** All seven criteria met. The only code that permits RECOVERED. */
  "RECOVERED_FULL_CREDIT_ATTRIBUTED",
  /** The claim is now matched, but for less than the tax we recorded. */
  "SHORTFALL_REMAINS",
  /** The engine still reports a mismatch on the revised statement. */
  "MISMATCH_PERSISTS",
  /** Matched, but the revised statement reports the same claim more than once. */
  "CONTRADICTORY_DUPLICATE",
  /** Not a deductor-recovery case. Nothing to recover from a deductor. */
  "NOT_ON_RECOVERY_TRACK",
  /** The case never went through a correction workflow. */
  "NOT_IN_CORRECTION_WORKFLOW",
  /** No revised statement rows exist for the requested version. */
  "NO_REVISED_DATA",
  /** The case had no unclaimable amount to begin with. */
  "NOTHING_WAS_RECOVERABLE",
] as const;
export type VerificationCode = (typeof VERIFICATION_CODES)[number];

/** The case as the deterministic layers left it, before verification. */
export interface VerificationSubject {
  caseId: string;
  status: CaseStatus;
  recoveryTrack: string | null;
  mismatchType: MismatchType;
  expectedPaise: bigint;
  creditedPaise: bigint;
  /** Phase 3: the TDS this case makes unclaimable. Not the arithmetic gap. */
  recoverablePaise: bigint;
}

/** The same engine's verdict on the same ledger row, over the revised statement. */
export interface RevisedOutcome {
  outcome: MatchOutcome;
  matchedCreditId: string | null;
  matchLevel: MatchLevel | null;
  confidence: number;
  creditedPaise: bigint;
  /** Extra rows reporting the same claim. Non-empty means a new contradiction. */
  duplicateCreditIds: readonly string[];
  /** Statement version the matched row came from, for the evidence trail. */
  matchedCreditVersion: number | null;
}

export interface VerificationCriterion {
  id: number;
  label: string;
  met: boolean;
}

export interface VerificationVerdict {
  status: VerificationStatus;
  code: VerificationCode;
  reason: string;
  /**
   * The credit this verification proved is now claimable, derived as
   * `claimable(revised) - claimable(original)`. Zero unless the status is
   * VERIFIED_RECOVERED — an unfinished correction recovers nothing.
   */
  verifiedRecoveredPaise: bigint;
  /** The same figure, reported even when the case did not fully recover. */
  newlyClaimablePaise: bigint;
  /** Of the original unclaimable amount, what is still outstanding. */
  remainingPaise: bigint;
  criteria: VerificationCriterion[];
}

export interface EligibilityCheck {
  eligible: boolean;
  code: VerificationCode;
  reason: string;
}

/**
 * Is this case a verification candidate at all?
 *
 * Separated out so the orchestrator can refuse *before* re-running the engine
 * or touching the case: an internal duplicate has nothing to verify, and asking
 * anyway would drag it into a recovery workflow it does not belong in.
 */
export function checkEligibility(subject: VerificationSubject): EligibilityCheck {
  if (subject.recoveryTrack !== "DEDUCTOR_RECOVERY") {
    return {
      eligible: false,
      code: "NOT_ON_RECOVERY_TRACK",
      reason: `the case is on the ${subject.recoveryTrack ?? "unassigned"} track, so there is no deductor credit to recover`,
    };
  }
  if (!VERIFIABLE_FROM_STATUSES.includes(subject.status)) {
    return {
      eligible: false,
      code: "NOT_IN_CORRECTION_WORKFLOW",
      reason: `the case is ${subject.status}; verification requires one of ${VERIFIABLE_FROM_STATUSES.join(", ")}`,
    };
  }
  if (subject.recoverablePaise <= 0n) {
    return {
      eligible: false,
      code: "NOTHING_WAS_RECOVERABLE",
      reason: "the case made no credit unclaimable, so there is nothing for verification to prove",
    };
  }
  return { eligible: true, code: "RECOVERED_FULL_CREDIT_ATTRIBUTED", reason: "eligible" };
}

const ZERO = 0n;
const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * How much of the expected TDS was claimable *before* verification.
 *
 * Reuses Phase 3's definition rather than inventing a parallel one:
 * `recoverablePaise` is the portion this case makes unclaimable, so the
 * claimable remainder is what is left of the expected amount.
 */
export function claimableBefore(subject: VerificationSubject): bigint {
  return max(ZERO, subject.expectedPaise - subject.recoverablePaise);
}

/**
 * How much is claimable *after* the revised statement, according to the engine.
 *
 * A credit is only claimable when the engine matched it to our ledger row — that
 * is what "correctly attributable" means, and it is the engine's judgement, not
 * ours. Anything short of MATCHED contributes nothing.
 */
export function claimableAfter(
  subject: VerificationSubject,
  revised: RevisedOutcome,
): bigint {
  if (revised.outcome !== "MATCHED") return ZERO;
  if (revised.duplicateCreditIds.length > 0) return ZERO;
  return min(revised.creditedPaise, subject.expectedPaise);
}

/**
 * The verification rule, in one place.
 *
 * Seven criteria are evaluated here. The eighth — that the transition to
 * RECOVERED is performed by SYSTEM from VERIFICATION_PENDING — is enforced by
 * the state machine in the orchestrator, which asserts the edge rather than
 * assuming it.
 */
export function evaluateVerification(input: {
  subject: VerificationSubject;
  revised: RevisedOutcome;
  /** Whether the requested statement version actually contributed any rows. */
  revisedDataExists: boolean;
}): VerificationVerdict {
  const { subject, revised, revisedDataExists } = input;

  const before = claimableBefore(subject);
  const after = claimableAfter(subject, revised);
  const newlyClaimablePaise = max(ZERO, after - before);

  const onRecoveryTrack = subject.recoveryTrack === "DEDUCTOR_RECOVERY";
  const inCorrectionWorkflow = VERIFIABLE_FROM_STATUSES.includes(subject.status);
  const mismatchResolved = revised.outcome === "MATCHED";
  const creditAttributable = revised.matchedCreditId !== null;
  const amountReconciled = revised.creditedPaise >= subject.expectedPaise;
  const noContradiction = revised.duplicateCreditIds.length === 0;

  const criteria: VerificationCriterion[] = [
    { id: 1, label: "the case was in a deductor correction workflow", met: onRecoveryTrack && inCorrectionWorkflow },
    { id: 2, label: "revised tax-credit data exists", met: revisedDataExists },
    { id: 3, label: "the Phase 2 reconciliation engine re-ran over it", met: true },
    { id: 4, label: "the original mismatch is no longer present", met: mismatchResolved },
    { id: 5, label: "the expected credit is attributable to our PAN", met: creditAttributable },
    { id: 6, label: "the full expected amount is reconciled", met: amountReconciled },
    { id: 7, label: "no contradictory duplicate exists for the claim", met: noContradiction },
    { id: 8, label: "SYSTEM performs the transition from VERIFICATION_PENDING", met: false },
  ];

  const verdict = (
    status: VerificationStatus,
    code: VerificationCode,
    reason: string,
  ): VerificationVerdict => {
    const recovered = status === "VERIFIED_RECOVERED";
    const verifiedRecoveredPaise = recovered ? newlyClaimablePaise : ZERO;
    if (recovered) criteria[7].met = true;
    return {
      status,
      code,
      reason,
      verifiedRecoveredPaise,
      newlyClaimablePaise,
      remainingPaise: max(ZERO, subject.recoverablePaise - verifiedRecoveredPaise),
      criteria,
    };
  };

  // ── Eligibility. A case outside the recovery loop is not "failed", it is
  //    simply not a candidate — H5's internal duplicate is the canonical case.
  const eligibility = checkEligibility(subject);
  if (!eligibility.eligible) {
    return verdict("NOT_APPLICABLE", eligibility.code, eligibility.reason);
  }
  if (!revisedDataExists) {
    return verdict(
      "NOT_RESOLVED",
      "NO_REVISED_DATA",
      "no revised statement rows were available for the requested version",
    );
  }

  // ── The engine's verdict decides everything from here.
  if (!noContradiction) {
    return verdict(
      "NOT_RESOLVED",
      "CONTRADICTORY_DUPLICATE",
      `the revised statement reports this claim ${revised.duplicateCreditIds.length + 1} times, which would not survive scrutiny`,
    );
  }
  if (!mismatchResolved || !creditAttributable) {
    return verdict(
      newlyClaimablePaise > ZERO ? "PARTIALLY_RESOLVED" : "NOT_RESOLVED",
      "MISMATCH_PERSISTS",
      `the engine still reports ${revised.outcome} for this claim on the revised statement`,
    );
  }
  if (!amountReconciled) {
    return verdict(
      newlyClaimablePaise > ZERO ? "PARTIALLY_RESOLVED" : "NOT_RESOLVED",
      "SHORTFALL_REMAINS",
      "the claim is matched but for less than the tax we recorded",
    );
  }

  return verdict(
    "VERIFIED_RECOVERED",
    "RECOVERED_FULL_CREDIT_ATTRIBUTED",
    "the revised statement reconciles to our ledger row in full and the credit is attributable to our PAN",
  );
}

/** One line for the case timeline and the verification record. */
export function summariseVerification(input: {
  subject: VerificationSubject;
  revised: RevisedOutcome;
  verdict: VerificationVerdict;
  statementVersion: number;
}): string {
  const { subject, revised, verdict, statementVersion } = input;
  return [
    `statement v${statementVersion}`,
    `${subject.mismatchType} -> ${revised.outcome}`,
    revised.matchLevel ? `link ${revised.matchLevel} @ ${revised.confidence.toFixed(2)}` : "no link",
    `credited ${subject.creditedPaise} -> ${revised.creditedPaise} paise`,
    `${verdict.code}`,
  ].join(" · ");
}
