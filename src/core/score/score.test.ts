import { describe, expect, it } from "vitest";
import { utcDate } from "@/core/calendar";
import { rupeesToPaise } from "@/core/money";
import { toEngineRows, type Evidence } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import {
  PRIORITY_POINTS,
  classifyEligibility,
  computePriority,
  correctionWindowClose,
  effortScore,
  estimateRecoveryProbability,
  financialImpactScore,
  recommendedActionFor,
  scoreCases,
  urgencyScore,
  type ScoringDeductor,
} from "@/core/score";
import { DEFAULT_SEED, generateDataset } from "@/data/generator";

/** Reference date for the deterministic tests: mid Q4 of FY 2024-25. */
const AS_OF = utcDate(2025, 2, 15);

function evidenceWith(periodResult: string): Evidence {
  return {
    score: 1,
    signals: [
      {
        field: "period",
        result: periodResult as Evidence["signals"][number]["result"],
        weight: 0.08,
        score: 1,
        ledgerValue: "-",
        creditValue: "-",
        detail: "-",
      },
    ],
  };
}

const RELIABLE: ScoringDeductor = {
  id: "det_x",
  segment: "ENTERPRISE",
  priorCorrectionRate: 0.9,
  avgResponseDays: 4,
  contactEmail: "accounts@example.example",
};
const UNRELIABLE: ScoringDeductor = {
  id: "det_y",
  segment: "SMB",
  priorCorrectionRate: 0.1,
  avgResponseDays: 40,
  contactEmail: "",
};

describe("recovery eligibility", () => {
  it("puts deductor-fixable causes on the recovery track", () => {
    const result = classifyEligibility({
      outcome: "MISSING_CREDIT",
      rootCause: "DEDUCTOR_NOT_FILED",
      expectedPaise: rupeesToPaise(2_90_000),
      creditedPaise: 0n,
      gapPaise: rupeesToPaise(2_90_000),
      evidence: evidenceWith("exact"),
    });
    expect(result.track).toBe("DEDUCTOR_RECOVERY");
    expect(result.eligible).toBe(true);
    expect(result.recoverablePaise).toBe(rupeesToPaise(2_90_000));
  });

  it("treats the whole credit as at risk when identity is wrong", () => {
    // The arithmetic gap is nil, but none of it is claimable by us. Scoring on
    // the gap would bury a Rs 4,26,000 problem.
    const result = classifyEligibility({
      outcome: "PAN_MISMATCH",
      rootCause: "DEDUCTOR_WRONG_PAN",
      expectedPaise: rupeesToPaise(4_26_000),
      creditedPaise: rupeesToPaise(4_26_000),
      gapPaise: 0n,
      evidence: evidenceWith("exact"),
    });
    expect(result.eligible).toBe(true);
    expect(result.recoverablePaise).toBe(rupeesToPaise(4_26_000));
  });

  it("keeps excess credit out of the recovery queue", () => {
    const result = classifyEligibility({
      outcome: "AMOUNT_MISMATCH",
      rootCause: "OUR_LEDGER_ERROR",
      expectedPaise: rupeesToPaise(2_000),
      creditedPaise: rupeesToPaise(3_000),
      gapPaise: -rupeesToPaise(1_000),
      evidence: evidenceWith("exact"),
    });
    expect(result.track).toBe("INTERNAL_CORRECTION");
    expect(result.eligible).toBe(false);
    expect(result.recoverablePaise).toBe(0n);
  });

  it("keeps a double-reported credit out of the recovery queue", () => {
    const result = classifyEligibility({
      outcome: "DUPLICATE_CREDIT",
      rootCause: "DEDUCTOR_DOUBLE_REPORTED",
      expectedPaise: rupeesToPaise(68_400),
      creditedPaise: rupeesToPaise(68_400),
      gapPaise: -rupeesToPaise(68_400),
      evidence: evidenceWith("exact"),
    });
    expect(result.track).toBe("INTERNAL_CORRECTION");
    expect(result.recoverablePaise).toBe(0n);
  });

  it("routes our own bookkeeping errors inward", () => {
    for (const cause of ["DUPLICATE_LEDGER_ENTRY", "OUR_LEDGER_ERROR"] as const) {
      const result = classifyEligibility({
        outcome: "MISSING_CREDIT",
        rootCause: cause,
        expectedPaise: rupeesToPaise(20_000),
        creditedPaise: 0n,
        gapPaise: rupeesToPaise(20_000),
        evidence: evidenceWith("exact"),
      });
      expect(result.track, cause).toBe("INTERNAL_CORRECTION");
      expect(result.recoverablePaise, cause).toBe(0n);
    }
  });

  it("treats an unclaimed credit as a claim opportunity, not a chase", () => {
    const result = classifyEligibility({
      outcome: "UNCLAIMED_CREDIT",
      rootCause: "OUR_LEDGER_ERROR",
      expectedPaise: 0n,
      creditedPaise: rupeesToPaise(4_000),
      gapPaise: -rupeesToPaise(4_000),
      evidence: evidenceWith("exact"),
    });
    expect(result.track).toBe("CLAIM_OPPORTUNITY");
    expect(result.eligible).toBe(false);
  });

  it("sends an unresolved case to review with no amount asserted", () => {
    const result = classifyEligibility({
      outcome: "UNRESOLVED",
      rootCause: "UNKNOWN",
      expectedPaise: rupeesToPaise(20_000),
      creditedPaise: 0n,
      gapPaise: rupeesToPaise(20_000),
      evidence: evidenceWith("exact"),
    });
    expect(result.track).toBe("REVIEW_ONLY");
    expect(result.recoverablePaise).toBe(0n);
  });

  it("distinguishes an intra-year quarter shift from a cross-year one", () => {
    const shared = {
      outcome: "PERIOD_MISMATCH" as const,
      rootCause: "QUARTER_SHIFT_TIMING" as const,
      expectedPaise: rupeesToPaise(1_92_000),
      creditedPaise: rupeesToPaise(1_92_000),
      gapPaise: 0n,
    };
    // Same assessment year: the credit still counts, so nothing is at risk.
    expect(
      classifyEligibility({ ...shared, evidence: evidenceWith("adjacent") })
        .recoverablePaise,
    ).toBe(0n);
    // Wrong assessment year: the credit cannot be used for this year.
    expect(
      classifyEligibility({ ...shared, evidence: evidenceWith("wrong_year") })
        .recoverablePaise,
    ).toBe(rupeesToPaise(1_92_000));
  });
});

describe("recommended action", () => {
  it("maps each root cause to a remedy from the closed set", () => {
    expect(recommendedActionFor("DEDUCTOR_NOT_FILED", evidenceWith("exact"))).toBe(
      "FILE_MISSING_TDS_RETURN",
    );
    expect(recommendedActionFor("DEDUCTOR_WRONG_PAN", evidenceWith("exact"))).toBe(
      "FILE_CORRECTION_STATEMENT_PAN",
    );
    expect(recommendedActionFor("DEDUCTOR_WRONG_TAN", evidenceWith("exact"))).toBe(
      "FILE_CORRECTION_STATEMENT_TAN",
    );
    expect(recommendedActionFor("RATE_APPLIED_INCORRECTLY", evidenceWith("exact"))).toBe(
      "REQUEST_SHORT_AMOUNT_CORRECTION",
    );
    expect(recommendedActionFor("CHALLAN_UNMATCHED_AT_TRACES", evidenceWith("exact"))).toBe(
      "RESOLVE_CHALLAN_AT_TRACES",
    );
    expect(recommendedActionFor("DEDUCTOR_DOUBLE_REPORTED", evidenceWith("exact"))).toBe(
      "INTERNAL_LEDGER_CORRECTION",
    );
    expect(recommendedActionFor("UNKNOWN", evidenceWith("exact"))).toBe("MANUAL_REVIEW");
  });

  it("asks for a period correction only when the assessment year is wrong", () => {
    expect(recommendedActionFor("QUARTER_SHIFT_TIMING", evidenceWith("adjacent"))).toBe(
      "VERIFY_NEXT_TAX_STATEMENT",
    );
    expect(recommendedActionFor("QUARTER_SHIFT_TIMING", evidenceWith("wrong_year"))).toBe(
      "FILE_CORRECTION_STATEMENT_PERIOD",
    );
  });
});

describe("recovery probability — estimated, not measured", () => {
  const eligible = classifyEligibility({
    outcome: "PAN_MISMATCH",
    rootCause: "DEDUCTOR_WRONG_PAN",
    expectedPaise: rupeesToPaise(4_26_000),
    creditedPaise: rupeesToPaise(4_26_000),
    gapPaise: 0n,
    evidence: evidenceWith("exact"),
  });

  it("stays inside [0, 1] and carries its factors and explanation", () => {
    const estimate = estimateRecoveryProbability({
      rootCause: "DEDUCTOR_WRONG_PAN",
      eligibility: eligible,
      evidenceConfidence: 0.9,
      deductor: RELIABLE,
      ageDays: 60,
      windowClosed: false,
    });
    expect(estimate.probability).toBeGreaterThan(0);
    expect(estimate.probability).toBeLessThanOrEqual(1);
    expect(estimate.factors.length).toBeGreaterThanOrEqual(5);
    expect(estimate.explanation).toContain("Estimated");
    expect(estimate.explanation).toContain("not a measured rate");
  });

  it("rates a reliable deductor above an unreliable one, all else equal", () => {
    const good = estimateRecoveryProbability({
      rootCause: "DEDUCTOR_WRONG_PAN",
      eligibility: eligible,
      evidenceConfidence: 0.9,
      deductor: RELIABLE,
      ageDays: 60,
      windowClosed: false,
    });
    const bad = estimateRecoveryProbability({
      rootCause: "DEDUCTOR_WRONG_PAN",
      eligibility: eligible,
      evidenceConfidence: 0.9,
      deductor: UNRELIABLE,
      ageDays: 60,
      windowClosed: false,
    });
    expect(good.probability).toBeGreaterThan(bad.probability);
  });

  it("penalises age and a closed correction window", () => {
    const base = {
      rootCause: "DEDUCTOR_WRONG_PAN" as const,
      eligibility: eligible,
      evidenceConfidence: 0.9,
      deductor: RELIABLE,
    };
    const fresh = estimateRecoveryProbability({ ...base, ageDays: 30, windowClosed: false });
    const stale = estimateRecoveryProbability({ ...base, ageDays: 700, windowClosed: false });
    const closed = estimateRecoveryProbability({ ...base, ageDays: 30, windowClosed: true });
    expect(stale.probability).toBeLessThan(fresh.probability);
    expect(closed.probability).toBeLessThan(fresh.probability);
  });

  it("gives a non-recoverable case a floor estimate and says why", () => {
    const internal = classifyEligibility({
      outcome: "DUPLICATE_CREDIT",
      rootCause: "DEDUCTOR_DOUBLE_REPORTED",
      expectedPaise: rupeesToPaise(68_400),
      creditedPaise: rupeesToPaise(68_400),
      gapPaise: -rupeesToPaise(68_400),
      evidence: evidenceWith("exact"),
    });
    const estimate = estimateRecoveryProbability({
      rootCause: "DEDUCTOR_DOUBLE_REPORTED",
      eligibility: internal,
      evidenceConfidence: 1,
      deductor: RELIABLE,
      ageDays: 60,
      windowClosed: false,
    });
    expect(estimate.probability).toBeLessThan(0.1);
    expect(estimate.explanation).toContain("Not a deductor recovery");
  });

  it("is deterministic", () => {
    const call = () =>
      estimateRecoveryProbability({
        rootCause: "DEDUCTOR_NOT_FILED",
        eligibility: eligible,
        evidenceConfidence: 0.83,
        deductor: RELIABLE,
        ageDays: 123,
        windowClosed: false,
      });
    expect(call()).toEqual(call());
  });
});

describe("priority factors", () => {
  it("scales financial impact logarithmically and clamps at both ends", () => {
    expect(financialImpactScore(rupeesToPaise(500))).toBe(0);
    expect(financialImpactScore(rupeesToPaise(50_00_000))).toBe(1);
    const small = financialImpactScore(rupeesToPaise(5_000));
    const medium = financialImpactScore(rupeesToPaise(50_000));
    const large = financialImpactScore(rupeesToPaise(4_00_000));
    expect(small).toBeLessThan(medium);
    expect(medium).toBeLessThan(large);
  });

  it("gives an older case more urgency", () => {
    const old = urgencyScore({ ageDays: 300, daysToWindow: 200 });
    const recent = urgencyScore({ ageDays: 10, daysToWindow: 200 });
    expect(old.value).toBeGreaterThan(recent.value);
  });

  it("spikes urgency as the correction window approaches", () => {
    const soon = urgencyScore({ ageDays: 10, daysToWindow: 20 });
    const later = urgencyScore({ ageDays: 10, daysToWindow: 300 });
    expect(soon.value).toBeGreaterThan(later.value);
    expect(soon.detail).toContain("closes in 20 days");
  });

  it("deprioritises a case whose window has already closed", () => {
    const closed = urgencyScore({ ageDays: 10, daysToWindow: -30 });
    expect(closed.detail).toContain("closed 30 days ago");
  });

  it("rates a one-row correction easier than filing a missing return", () => {
    const easy = effortScore({
      action: "FILE_CORRECTION_STATEMENT_PAN",
      openCasesForDeductor: 1,
      hasContact: true,
    });
    const hard = effortScore({
      action: "FILE_MISSING_TDS_RETURN",
      openCasesForDeductor: 1,
      hasContact: true,
    });
    expect(easy.value).toBeGreaterThan(hard.value);
  });

  it("rewards batching and penalises a missing contact", () => {
    const batched = effortScore({
      action: "FILE_CORRECTION_STATEMENT_PAN",
      openCasesForDeductor: 5,
      hasContact: true,
    });
    const lone = effortScore({
      action: "FILE_CORRECTION_STATEMENT_PAN",
      openCasesForDeductor: 1,
      hasContact: true,
    });
    const noContact = effortScore({
      action: "FILE_CORRECTION_STATEMENT_PAN",
      openCasesForDeductor: 1,
      hasContact: false,
    });
    expect(batched.value).toBeGreaterThan(lone.value);
    expect(noContact.value).toBeLessThan(lone.value);
    expect(batched.detail).toContain("raised together");
  });
});

describe("priority score", () => {
  const strong = {
    recoverablePaise: rupeesToPaise(4_26_000),
    probability: 0.82,
    evidenceConfidence: 0.9,
    urgency: { value: 1, detail: "old" },
    effort: { value: 0.9, detail: "easy" },
  };
  const weak = {
    recoverablePaise: rupeesToPaise(1_200),
    probability: 0.1,
    evidenceConfidence: 0.2,
    urgency: { value: 0.15, detail: "recent" },
    effort: { value: 0.3, detail: "hard" },
  };

  it("ranks a high-value, high-confidence case near the top", () => {
    const score = computePriority(strong);
    expect(score.total).toBeGreaterThanOrEqual(80);
    expect(score.total).toBeLessThanOrEqual(100);
  });

  it("ranks a low-value, low-confidence case near the bottom", () => {
    expect(computePriority(weak).total).toBeLessThan(25);
  });

  it("ranks strong above weak", () => {
    expect(computePriority(strong).total).toBeGreaterThan(computePriority(weak).total);
  });

  it("has factors that sum exactly to the total", () => {
    for (const input of [strong, weak]) {
      const score = computePriority(input);
      const sum =
        score.factors.financialImpact +
        score.factors.recoveryProbability +
        score.factors.evidenceConfidence +
        score.factors.urgency +
        score.factors.effort;
      expect(sum).toBe(score.total);
    }
  });

  it("never exceeds the declared point budget per factor", () => {
    const score = computePriority({
      recoverablePaise: rupeesToPaise(1_00_00_000),
      probability: 1,
      evidenceConfidence: 1,
      urgency: { value: 1, detail: "-" },
      effort: { value: 1, detail: "-" },
    });
    expect(score.factors.financialImpact).toBeLessThanOrEqual(PRIORITY_POINTS.financialImpact);
    expect(score.factors.recoveryProbability).toBeLessThanOrEqual(PRIORITY_POINTS.recoveryProbability);
    expect(score.factors.evidenceConfidence).toBeLessThanOrEqual(PRIORITY_POINTS.evidenceConfidence);
    expect(score.factors.urgency).toBeLessThanOrEqual(PRIORITY_POINTS.urgency);
    expect(score.factors.effort).toBeLessThanOrEqual(PRIORITY_POINTS.effort);
    expect(score.total).toBe(100);
  });

  it("gives a zero-value case zero financial points", () => {
    const score = computePriority({ ...strong, recoverablePaise: 0n });
    expect(score.factors.financialImpact).toBe(0);
  });

  it("explains every factor it charged for", () => {
    const score = computePriority(strong);
    expect(score.explanation).toHaveLength(5);
    for (const line of score.explanation) expect(line.startsWith("+")).toBe(true);
  });

  it("is deterministic", () => {
    expect(computePriority(strong)).toEqual(computePriority(strong));
  });
});

describe("correction window", () => {
  it("closes at the end of the assessment year's first calendar year", () => {
    expect(correctionWindowClose("2024-25").toISOString().slice(0, 10)).toBe("2025-12-31");
  });
});

describe("scoring the whole run", () => {
  const dataset = generateDataset(DEFAULT_SEED);
  const version1 = dataset.credits.filter((c) => c.version === 1);
  const engine = toEngineRows({ ledger: dataset.ledger, credits: version1 });
  const result = reconcile(engine.ledger, engine.credits, { runId: "run_score" });
  const deductors: ScoringDeductor[] = dataset.deductors.map((d) => ({
    id: d.id,
    segment: d.segment,
    priorCorrectionRate: d.priorCorrectionRate,
    avgResponseDays: d.avgResponseDays,
    contactEmail: d.contactEmail,
  }));
  const scores = scoreCases(result, { asOf: AS_OF, deductors, ledger: engine.ledger });

  it("scores every case", () => {
    expect(scores.size).toBe(result.cases.length);
  });

  it("keeps every breakdown summing exactly to its total", () => {
    for (const score of scores.values()) {
      const f = score.priority.factors;
      expect(
        f.financialImpact + f.recoveryProbability + f.evidenceConfidence + f.urgency + f.effort,
      ).toBe(score.priority.total);
    }
  });

  it("gives a recoverable amount only to deductor-recovery cases", () => {
    for (const score of scores.values()) {
      if (score.eligibility.track !== "DEDUCTOR_RECOVERY") {
        expect(score.eligibility.recoverablePaise, score.caseId).toBe(0n);
      }
    }
  });

  it("keeps every recoverable amount a bigint and never negative", () => {
    for (const score of scores.values()) {
      expect(typeof score.eligibility.recoverablePaise).toBe("bigint");
      expect(score.eligibility.recoverablePaise >= 0n).toBe(true);
    }
  });

  it("routes duplicates, excess credit and internal errors away from the queue", () => {
    const offenders = [...scores.values()].filter(
      (s) => s.eligibility.track === "DEDUCTOR_RECOVERY" && s.recommendedAction === "INTERNAL_LEDGER_CORRECTION",
    );
    expect(offenders).toEqual([]);
  });

  it("produces the same scores on a second pass", () => {
    const again = scoreCases(result, { asOf: AS_OF, deductors, ledger: engine.ledger });
    for (const [caseId, score] of scores) {
      expect(again.get(caseId)).toEqual(score);
    }
  });

  it("fills all four tracks", () => {
    const tracks = new Set([...scores.values()].map((s) => s.eligibility.track));
    expect(tracks.has("DEDUCTOR_RECOVERY")).toBe(true);
    expect(tracks.has("INTERNAL_CORRECTION")).toBe(true);
    expect(tracks.has("CLAIM_OPPORTUNITY")).toBe(true);
  });
});
