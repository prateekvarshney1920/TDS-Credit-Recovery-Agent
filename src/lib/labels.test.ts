import { describe, expect, it } from "vitest";
import { CASE_STATUSES } from "@/core/state-machine";
import {
  MATCH_OUTCOMES,
  RECOVERY_ACTIONS,
  ROOT_CAUSES,
  VERIFICATION_STATUSES,
} from "@/core/domain";
import {
  PIPELINE_STAGES,
  actionLabel,
  eventLabel,
  outcomeLabel,
  priorityBand,
  rootCauseLabel,
  signalMeta,
  statusMeta,
  trackLabel,
  verificationMeta,
} from "@/lib/labels";
import { SIGNAL_RESULTS } from "@/core/match";

/**
 * The display layer, tested for the things that would actually mislead a finance
 * operator: a raw enum leaking onto the screen, or a status coloured as if it
 * meant something it does not.
 */
describe("every closed set has a human label", () => {
  it("covers every case status", () => {
    for (const status of CASE_STATUSES) {
      const meta = statusMeta(status);
      expect(meta.label, status).not.toContain("_");
      expect(meta.label, status).not.toBe(status);
      expect(meta.hint.length, status).toBeGreaterThan(10);
    }
  });

  it("covers every root cause, action, outcome and verification status", () => {
    for (const value of ROOT_CAUSES) {
      expect(rootCauseLabel(value), value).not.toContain("_");
    }
    for (const value of RECOVERY_ACTIONS) {
      expect(actionLabel(value), value).not.toContain("_");
    }
    for (const value of MATCH_OUTCOMES) {
      expect(outcomeLabel(value), value).not.toContain("_");
    }
    for (const value of VERIFICATION_STATUSES) {
      expect(verificationMeta(value).label, value).not.toContain("_");
    }
    for (const value of SIGNAL_RESULTS) {
      expect(signalMeta(value).label, value).not.toContain("_");
    }
  });

  it("labels an unknown value instead of rendering the raw enum", () => {
    expect(statusMeta("SOME_NEW_STATE").label).toBe("Some new state");
    expect(rootCauseLabel("A_NEW_CAUSE")).toBe("A new cause");
    expect(actionLabel(null)).toBe("—");
    expect(trackLabel(null)).toBe("Unassigned");
  });
});

describe("status tone carries meaning", () => {
  it("gives RECOVERED the only success tone among lifecycle ends", () => {
    expect(statusMeta("RECOVERED").tone).toBe("success");
    for (const status of ["WRITTEN_OFF", "RECOVERY_FAILED", "NO_ACTION_NEEDED"]) {
      expect(statusMeta(status).tone, status).not.toBe("success");
    }
  });

  it("marks the states that need a person", () => {
    expect(statusMeta("APPROVAL_PENDING").tone).toBe("warning");
    expect(statusMeta("ACTION_REQUIRED").tone).toBe("attention");
    expect(statusMeta("MANUAL_REVIEW").tone).toBe("warning");
  });

  it("never calls a disagreement a match", () => {
    for (const result of ["different", "missing", "short", "excess", "wrong_year"]) {
      expect(signalMeta(result).tone, result).toBe("attention");
    }
    for (const result of ["exact", "within_tolerance"]) {
      expect(signalMeta(result).tone, result).toBe("success");
    }
    // A near miss is neither: it is why a case exists.
    expect(signalMeta("near_miss").tone).toBe("attention");
    expect(signalMeta("adjacent").tone).toBe("warning");
  });

  it("treats a verification that did not recover as not recovered", () => {
    expect(verificationMeta("VERIFIED_RECOVERED").tone).toBe("success");
    for (const value of ["PARTIALLY_RESOLVED", "NOT_RESOLVED", "NOT_APPLICABLE"]) {
      expect(verificationMeta(value).tone, value).not.toBe("success");
    }
  });
});

describe("the pipeline", () => {
  it("is in workflow order and ends at RECOVERED", () => {
    expect(PIPELINE_STAGES[0]).toBe("DETECTED");
    expect(PIPELINE_STAGES[PIPELINE_STAGES.length - 1]).toBe("RECOVERED");
    for (const stage of PIPELINE_STAGES) {
      expect(CASE_STATUSES).toContain(stage);
    }
  });
});

describe("priority bands", () => {
  it("reserve High for scores that deserve attention", () => {
    expect(priorityBand(93).label).toBe("High");
    expect(priorityBand(70).label).toBe("High");
    expect(priorityBand(69).label).toBe("Medium");
    expect(priorityBand(45).label).toBe("Medium");
    expect(priorityBand(44).label).toBe("Low");
    expect(priorityBand(null).label).toBe("Unscored");
  });
});

describe("event labels", () => {
  it("read as things that happened, not as enum names", () => {
    expect(eventLabel("RECOVERED")).toBe("Credit recovered");
    expect(eventLabel("SENT")).toBe("Deductor contacted");
    expect(eventLabel("VERIFICATION_COMPLETED")).toBe("Verification passed");
    expect(eventLabel("VERIFICATION_FAILED")).not.toContain("_");
  });
});
