import { describe, expect, it } from "vitest";
import {
  ALLOWED_TRANSITIONS,
  CASE_STATUSES,
  type CaseStatus,
  FALLBACK_CASE_STATUS,
  IllegalCaseTransitionError,
  INITIAL_CASE_STATUS,
  SYSTEM_ONLY_STATUSES,
  TERMINAL_CASE_STATUSES,
  assertTransition,
  canTransition,
  checkTransition,
  isCaseStatus,
  isTerminal,
  nextStates,
  resolveProposedTransition,
} from "@/core/state-machine";

/** The documented happy path, walked edge by edge. */
const HAPPY_PATH: readonly CaseStatus[] = [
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

describe("map integrity", () => {
  it("has an entry for every status and no orphan keys", () => {
    expect(Object.keys(ALLOWED_TRANSITIONS).sort()).toEqual(
      [...CASE_STATUSES].sort(),
    );
  });

  it("only ever points at known statuses", () => {
    for (const [from, targets] of Object.entries(ALLOWED_TRANSITIONS)) {
      for (const target of targets) {
        expect(isCaseStatus(target), `${from} -> ${target}`).toBe(true);
      }
    }
  });

  it("never lists a self-transition or a duplicate target", () => {
    for (const status of CASE_STATUSES) {
      const targets = ALLOWED_TRANSITIONS[status];
      expect(targets, status).not.toContain(status);
      expect(new Set(targets).size, status).toBe(targets.length);
    }
  });

  it("identifies exactly the three terminal statuses", () => {
    expect([...TERMINAL_CASE_STATUSES].sort()).toEqual([
      "NO_ACTION_NEEDED",
      "RECOVERED",
      "WRITTEN_OFF",
    ]);
  });

  it("can reach every status from the initial status", () => {
    const seen = new Set<CaseStatus>([INITIAL_CASE_STATUS]);
    const queue: CaseStatus[] = [INITIAL_CASE_STATUS];
    while (queue.length > 0) {
      const current = queue.shift() as CaseStatus;
      for (const target of ALLOWED_TRANSITIONS[current]) {
        if (!seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    }
    const unreachable = CASE_STATUSES.filter((s) => !seen.has(s));
    expect(unreachable).toEqual([]);
  });

  it("gives every non-terminal status a route to MANUAL_REVIEW", () => {
    // Without this, a case could get stuck with no safe parking spot.
    for (const status of CASE_STATUSES) {
      if (isTerminal(status) || status === FALLBACK_CASE_STATUS) continue;
      expect(ALLOWED_TRANSITIONS[status], status).toContain(FALLBACK_CASE_STATUS);
    }
  });
});

describe("valid transitions", () => {
  for (let i = 0; i < HAPPY_PATH.length - 1; i += 1) {
    const from = HAPPY_PATH[i] as CaseStatus;
    const to = HAPPY_PATH[i + 1] as CaseStatus;
    it(`allows ${from} -> ${to}`, () => {
      expect(canTransition(from, to)).toBe(true);
      expect(assertTransition(from, to)).toBe(to);
    });
  }

  it("walks the whole happy path end to end", () => {
    let status = HAPPY_PATH[0] as CaseStatus;
    for (const target of HAPPY_PATH.slice(1)) {
      status = assertTransition(status, target);
    }
    expect(status).toBe("RECOVERED");
  });

  it("allows the follow-up loop: awaiting -> draft -> contacted -> awaiting", () => {
    let s: CaseStatus = "AWAITING_RESPONSE";
    s = assertTransition(s, "APPROVAL_PENDING", "HUMAN");
    s = assertTransition(s, "CONTACTED", "HUMAN");
    s = assertTransition(s, "AWAITING_RESPONSE");
    expect(s).toBe("AWAITING_RESPONSE");
  });

  it("allows a rejected draft back to ACTION_REQUIRED", () => {
    expect(canTransition("APPROVAL_PENDING", "ACTION_REQUIRED", "HUMAN")).toBe(true);
  });

  it("allows an internal-only fix to close without contacting anyone", () => {
    expect(canTransition("DETECTED", "NO_ACTION_NEEDED")).toBe(true);
    expect(canTransition("INVESTIGATING", "NO_ACTION_NEEDED")).toBe(true);
  });

  it("allows escalation and verification failure paths", () => {
    expect(canTransition("AWAITING_RESPONSE", "ESCALATED")).toBe(true);
    expect(canTransition("AWAITING_RESPONSE", "DISPUTED")).toBe(true);
    expect(canTransition("VERIFICATION_PENDING", "RECOVERY_FAILED")).toBe(true);
    expect(canTransition("RECOVERY_FAILED", "WRITTEN_OFF", "HUMAN")).toBe(true);
  });
});

describe("invalid transitions", () => {
  const illegal: ReadonlyArray<readonly [CaseStatus, string]> = [
    ["DETECTED", "RECOVERED"],
    ["CONTACTED", "RECOVERED"],
    ["AWAITING_RESPONSE", "RECOVERED"],
    ["CORRECTION_EXPECTED", "RECOVERED"],
    ["RECOVERED", "DETECTED"],
    ["RECOVERED", "VERIFICATION_PENDING"],
    ["WRITTEN_OFF", "ACTION_REQUIRED"],
    ["NO_ACTION_NEEDED", "INVESTIGATING"],
    ["DETECTED", "CONTACTED"],
    ["INVESTIGATING", "CONTACTED"],
    ["ACTION_REQUIRED", "AWAITING_RESPONSE"],
    ["DETECTED", "DETECTED"],
  ];

  for (const [from, to] of illegal) {
    it(`rejects ${from} -> ${to}`, () => {
      expect(canTransition(from, to, "SYSTEM")).toBe(false);
      expect(() => assertTransition(from, to, "SYSTEM")).toThrow(
        IllegalCaseTransitionError,
      );
    });
  }

  it("rejects an unknown target status instead of coercing it", () => {
    expect(canTransition("DETECTED", "TOTALLY_MADE_UP")).toBe(false);
    expect(checkTransition("DETECTED", "TOTALLY_MADE_UP").reason).toContain(
      "not a known case status",
    );
  });

  it("refuses to move out of any terminal status", () => {
    for (const terminal of TERMINAL_CASE_STATUSES) {
      expect(nextStates(terminal)).toEqual([]);
      for (const target of CASE_STATUSES) {
        expect(canTransition(terminal, target), `${terminal} -> ${target}`).toBe(
          false,
        );
      }
    }
  });

  it("carries the offending edge on the thrown error", () => {
    try {
      assertTransition("CONTACTED", "RECOVERED");
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(IllegalCaseTransitionError);
      const e = error as IllegalCaseTransitionError;
      expect(e.from).toBe("CONTACTED");
      expect(e.to).toBe("RECOVERED");
      expect(e.reason).toContain("not reachable");
    }
  });
});

describe("RECOVERED is verification-gated", () => {
  it("is reachable from exactly one status", () => {
    const sources = CASE_STATUSES.filter((s) =>
      ALLOWED_TRANSITIONS[s].includes("RECOVERED"),
    );
    expect(sources).toEqual(["VERIFICATION_PENDING"]);
  });

  it("is declared SYSTEM-only", () => {
    expect(SYSTEM_ONLY_STATUSES).toContain("RECOVERED");
  });

  it("accepts RECOVERED from the system after verification", () => {
    expect(canTransition("VERIFICATION_PENDING", "RECOVERED", "SYSTEM")).toBe(true);
  });

  it("rejects RECOVERED proposed by AI even from the gateway status", () => {
    const result = checkTransition("VERIFICATION_PENDING", "RECOVERED", "AI");
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("only be set by SYSTEM");
  });

  it("rejects RECOVERED asserted by a human", () => {
    expect(canTransition("VERIFICATION_PENDING", "RECOVERED", "HUMAN")).toBe(false);
  });
});

describe("resolveProposedTransition — the AI-facing path", () => {
  it("accepts a legal proposal and returns it unchanged", () => {
    const result = resolveProposedTransition(
      "AWAITING_RESPONSE",
      "CORRECTION_EXPECTED",
      "AI",
    );
    expect(result).toEqual({ next: "CORRECTION_EXPECTED", accepted: true });
  });

  it("parks an AI attempt to declare recovery in MANUAL_REVIEW", () => {
    // The scenario the invariant exists for: a triage agent reads a deductor
    // saying "already fixed" and tries to close the case itself.
    const result = resolveProposedTransition("AWAITING_RESPONSE", "RECOVERED", "AI");
    expect(result.accepted).toBe(false);
    expect(result.next).toBe("MANUAL_REVIEW");
    expect(result.rejectionReason).toBeTruthy();
  });

  it("parks a hallucinated status name rather than throwing", () => {
    const result = resolveProposedTransition("CONTACTED", "MONEY_RECEIVED", "AI");
    expect(result.accepted).toBe(false);
    expect(result.next).toBe("MANUAL_REVIEW");
    expect(result.rejectionReason).toContain("not a known case status");
  });

  it("never throws for any (status, proposal) pair", () => {
    const proposals = [...CASE_STATUSES, "NONSENSE", "", "recovered"];
    for (const from of CASE_STATUSES) {
      for (const proposed of proposals) {
        expect(() => resolveProposedTransition(from, proposed, "AI")).not.toThrow();
      }
    }
  });

  it("leaves a case that is already in MANUAL_REVIEW where it is", () => {
    const result = resolveProposedTransition("MANUAL_REVIEW", "RECOVERED", "AI");
    expect(result.accepted).toBe(false);
    expect(result.next).toBe("MANUAL_REVIEW");
  });

  it("does not move a terminal case when a proposal is rejected", () => {
    const result = resolveProposedTransition("RECOVERED", "DETECTED", "AI");
    expect(result.accepted).toBe(false);
    expect(result.next).toBe("RECOVERED");
  });
});
