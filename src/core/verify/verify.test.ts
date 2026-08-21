import { describe, expect, it } from "vitest";
import {
  VERIFIABLE_FROM_STATUSES,
  checkEligibility,
  claimableAfter,
  claimableBefore,
  evaluateVerification,
  summariseVerification,
  type RevisedOutcome,
  type VerificationSubject,
} from "@/core/verify";
import { CASE_STATUSES } from "@/core/state-machine";

/**
 * The verification rule, tested in isolation from any database.
 *
 * The subject is H1's shape: ₹4,26,000 deducted, ₹4,26,000 deposited, all of it
 * unclaimable because it was reported against one wrong character of PAN.
 */
const H1: VerificationSubject = {
  caseId: "case_test_000001",
  status: "CORRECTION_EXPECTED",
  recoveryTrack: "DEDUCTOR_RECOVERY",
  mismatchType: "PAN_MISMATCH",
  expectedPaise: 42_600_000n,
  creditedPaise: 42_600_000n,
  recoverablePaise: 42_600_000n,
};

/** H3's shape: ₹3,80,000 due, ₹76,000 credited, ₹3,04,000 unclaimable. */
const H3: VerificationSubject = {
  caseId: "case_test_000003",
  status: "CORRECTION_EXPECTED",
  recoveryTrack: "DEDUCTOR_RECOVERY",
  mismatchType: "AMOUNT_MISMATCH",
  expectedPaise: 38_000_000n,
  creditedPaise: 7_600_000n,
  recoverablePaise: 30_400_000n,
};

function matched(creditedPaise: bigint): RevisedOutcome {
  return {
    outcome: "MATCHED",
    matchedCreditId: "tcr_r2_000001",
    matchLevel: "L1_EXACT",
    confidence: 0.97,
    creditedPaise,
    duplicateCreditIds: [],
    matchedCreditVersion: 2,
  };
}

function unchanged(subject: VerificationSubject): RevisedOutcome {
  return {
    outcome: subject.mismatchType,
    matchedCreditId: null,
    matchLevel: null,
    confidence: 0.4,
    creditedPaise: subject.creditedPaise,
    duplicateCreditIds: [],
    matchedCreditVersion: 1,
  };
}

const verify = (subject: VerificationSubject, revised: RevisedOutcome, revisedDataExists = true) =>
  evaluateVerification({ subject, revised, revisedDataExists });

describe("eligibility", () => {
  it("admits only cases that were in a deductor correction workflow", () => {
    for (const status of CASE_STATUSES) {
      const result = checkEligibility({ ...H1, status });
      expect(result.eligible, status).toBe(VERIFIABLE_FROM_STATUSES.includes(status));
    }
  });

  it("refuses a case that is not on the deductor-recovery track", () => {
    for (const track of ["INTERNAL_CORRECTION", "CLAIM_OPPORTUNITY", "REVIEW_ONLY", null]) {
      const result = checkEligibility({ ...H1, recoveryTrack: track });
      expect(result.eligible, String(track)).toBe(false);
      expect(result.code).toBe("NOT_ON_RECOVERY_TRACK");
    }
  });

  it("refuses a case with nothing unclaimable", () => {
    const result = checkEligibility({ ...H1, recoverablePaise: 0n });
    expect(result.eligible).toBe(false);
    expect(result.code).toBe("NOTHING_WAS_RECOVERABLE");
  });

  it("does not treat MANUAL_REVIEW as a correction workflow", () => {
    // The state machine permits MANUAL_REVIEW -> VERIFICATION_PENDING, but a
    // parked case is not a correction in progress. A human unparks it first.
    expect(checkEligibility({ ...H1, status: "MANUAL_REVIEW" }).eligible).toBe(false);
  });
});

describe("recovery is derived, not asserted", () => {
  it("recovers only when the engine itself says MATCHED", () => {
    const verdict = verify(H1, matched(42_600_000n));
    expect(verdict.status).toBe("VERIFIED_RECOVERED");
    expect(verdict.code).toBe("RECOVERED_FULL_CREDIT_ATTRIBUTED");
    expect(verdict.verifiedRecoveredPaise).toBe(42_600_000n);
    expect(verdict.remainingPaise).toBe(0n);
  });

  it("never recovers while the engine still reports a mismatch", () => {
    for (const outcome of [
      "PAN_MISMATCH",
      "TAN_MISMATCH",
      "MISSING_CREDIT",
      "PERIOD_MISMATCH",
      "AMOUNT_MISMATCH",
      "PARTIAL_CREDIT",
      "CHALLAN_UNMATCHED",
      "UNRESOLVED",
      "DUPLICATE_CREDIT",
    ] as const) {
      const verdict = verify(H1, { ...matched(42_600_000n), outcome, matchedCreditId: null });
      expect(verdict.status, outcome).not.toBe("VERIFIED_RECOVERED");
      expect(verdict.verifiedRecoveredPaise, outcome).toBe(0n);
    }
  });

  it("does not recover when the revised statement is short", () => {
    const verdict = verify(H1, { ...matched(20_000_000n) });
    expect(verdict.status).toBe("PARTIALLY_RESOLVED");
    expect(verdict.code).toBe("SHORTFALL_REMAINS");
    expect(verdict.verifiedRecoveredPaise).toBe(0n);
    // The progress is still reported, just not as recovery.
    expect(verdict.newlyClaimablePaise).toBe(20_000_000n);
    expect(verdict.remainingPaise).toBe(42_600_000n);
  });

  it("does not recover when the correction introduces a duplicate", () => {
    const verdict = verify(H1, {
      ...matched(42_600_000n),
      duplicateCreditIds: ["tcr_r2_000002"],
    });
    expect(verdict.status).toBe("NOT_RESOLVED");
    expect(verdict.code).toBe("CONTRADICTORY_DUPLICATE");
    expect(verdict.verifiedRecoveredPaise).toBe(0n);
  });

  it("does not recover without revised data, however good the outcome looks", () => {
    const verdict = verify(H1, matched(42_600_000n), false);
    expect(verdict.status).toBe("NOT_RESOLVED");
    expect(verdict.code).toBe("NO_REVISED_DATA");
  });

  it("reports NOT_APPLICABLE rather than failure for an internal case", () => {
    const verdict = verify(
      { ...H1, recoveryTrack: "INTERNAL_CORRECTION" },
      matched(42_600_000n),
    );
    expect(verdict.status).toBe("NOT_APPLICABLE");
    expect(verdict.code).toBe("NOT_ON_RECOVERY_TRACK");
    expect(verdict.verifiedRecoveredPaise).toBe(0n);
  });

  it("cannot be talked into recovery by the case's own status", () => {
    // Even from VERIFICATION_PENDING — the state the transition is made from —
    // a mismatched outcome recovers nothing.
    const verdict = verify(
      { ...H1, status: "VERIFICATION_PENDING" },
      unchanged(H1),
    );
    expect(verdict.status).toBe("NOT_RESOLVED");
  });
});

describe("the recovered amount", () => {
  it("is the difference between what was claimable before and after", () => {
    // H1: nothing was claimable, all of it now is.
    expect(claimableBefore(H1)).toBe(0n);
    expect(claimableAfter(H1, matched(42_600_000n))).toBe(42_600_000n);
    expect(verify(H1, matched(42_600_000n)).verifiedRecoveredPaise).toBe(42_600_000n);

    // H3: ₹76,000 was already claimable, so only the shortfall is recovered.
    expect(claimableBefore(H3)).toBe(7_600_000n);
    expect(claimableAfter(H3, matched(38_000_000n))).toBe(38_000_000n);
    expect(verify(H3, matched(38_000_000n)).verifiedRecoveredPaise).toBe(30_400_000n);
  });

  it("is never more than the case identified as unclaimable", () => {
    // A deductor who over-reports does not hand us extra recovery.
    const verdict = verify(H3, matched(90_000_000n));
    expect(verdict.status).toBe("VERIFIED_RECOVERED");
    expect(verdict.verifiedRecoveredPaise).toBe(30_400_000n);
    expect(verdict.verifiedRecoveredPaise).toBeLessThanOrEqual(H3.recoverablePaise);
  });

  it("is zero for every non-recovered verdict", () => {
    const cases: Array<[string, RevisedOutcome]> = [
      ["short", matched(1_000_000n)],
      ["duplicated", { ...matched(42_600_000n), duplicateCreditIds: ["x"] }],
      ["unchanged", unchanged(H1)],
    ];
    for (const [label, revised] of cases) {
      expect(verify(H1, revised).verifiedRecoveredPaise, label).toBe(0n);
    }
  });

  it("is an exact integer paise figure, never floating point", () => {
    const verdict = verify(H3, matched(38_000_000n));
    expect(typeof verdict.verifiedRecoveredPaise).toBe("bigint");
    expect(typeof verdict.remainingPaise).toBe("bigint");
    expect(verdict.verifiedRecoveredPaise + verdict.remainingPaise).toBe(H3.recoverablePaise);
  });
});

describe("the eight criteria", () => {
  it("are all met exactly when the case recovers", () => {
    const verdict = verify(H1, matched(42_600_000n));
    expect(verdict.criteria).toHaveLength(8);
    expect(verdict.criteria.every((c) => c.met)).toBe(true);
  });

  it("record which one failed", () => {
    const short = verify(H1, matched(1_000n));
    expect(short.criteria.find((c) => c.id === 6)?.met).toBe(false);
    expect(short.criteria.find((c) => c.id === 4)?.met).toBe(true);

    const dup = verify(H1, { ...matched(42_600_000n), duplicateCreditIds: ["x"] });
    expect(dup.criteria.find((c) => c.id === 7)?.met).toBe(false);

    const noData = verify(H1, matched(42_600_000n), false);
    expect(noData.criteria.find((c) => c.id === 2)?.met).toBe(false);
  });

  it("never mark the SYSTEM transition as met unless the case recovered", () => {
    for (const revised of [unchanged(H1), matched(1_000n)]) {
      expect(verify(H1, revised).criteria[7].met).toBe(false);
    }
  });
});

describe("the evidence summary", () => {
  it("names the before, the after and the deciding code", () => {
    const revised = matched(42_600_000n);
    const verdict = verify(H1, revised);
    const summary = summariseVerification({
      subject: H1,
      revised,
      verdict,
      statementVersion: 2,
    });
    expect(summary).toContain("statement v2");
    expect(summary).toContain("PAN_MISMATCH -> MATCHED");
    expect(summary).toContain("L1_EXACT");
    expect(summary).toContain("RECOVERED_FULL_CREDIT_ATTRIBUTED");
  });
});
