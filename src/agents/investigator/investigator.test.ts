import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeGateway, type StructuredCallRequest } from "@/agents/gateway";
import {
  CaseNotFoundError,
  buildEvidenceBundle,
  buildFactAllowList,
  buildUserMessage,
  CASE_INCLUDE,
  investigateCase,
  InvestigationResultSchema,
  resolveNextCaseStatus,
  runInvestigation,
  validateInvestigation,
  type EvidenceBundle,
  type InvestigationResult,
} from "@/agents/investigator";
import { utcDate } from "@/core/calendar";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type ScoringDeductor } from "@/core/score";
import { prisma } from "@/db/client";
import { persistReconciliation, runFingerprint } from "@/db/persist";
import type { FilingStatus, LedgerEntry, Section, TaxCreditEntry } from "@/core/domain";
import { HERO_CASES } from "@/data/hero-cases";

/**
 * The suite never touches a live API. A FakeGateway returns whatever the test
 * needs, so guardrails, persistence and malformed output are all exercised
 * deterministically, for free, at speed.
 *
 * Hero cases are located by their *ledger row*, exactly as the UI will — the
 * investigator has no knowledge of hero identifiers.
 */
const AS_OF = utcDate(2025, 2, 15);

let runId = "";
const heroCaseIdByKey = new Map<string, string>();
const bundleByKey = new Map<string, EvidenceBundle>();

beforeAll(async () => {
  const ledgerRows = await prisma.ledgerEntry.findMany({ orderBy: { id: "asc" } });
  if (ledgerRows.length === 0) return;

  const creditRows = await prisma.taxCreditEntry.findMany({
    where: { version: 1 },
    orderBy: { id: "asc" },
  });
  const deductorRows = await prisma.deductor.findMany({ orderBy: { id: "asc" } });

  const ledger: LedgerEntry[] = ledgerRows.map((r) => ({
    ...r,
    section: r.section as Section,
    quarter: r.quarter as LedgerEntry["quarter"],
    bookStatus: r.bookStatus as LedgerEntry["bookStatus"],
    gtDefect: "CLEAN",
  }));
  const credits: TaxCreditEntry[] = creditRows.map((r) => ({
    ...r,
    section: r.section as Section,
    quarter: r.quarter as TaxCreditEntry["quarter"],
    filingStatus: r.filingStatus as FilingStatus,
    gtDefect: "CLEAN",
    gtLedgerId: null,
  }));

  const engine = toEngineRows({ ledger, credits });
  runId = runFingerprint({
    ledger: engine.ledger,
    credits: engine.credits,
    asOf: AS_OF,
    statementVersion: 1,
  });
  const result = reconcile(engine.ledger, engine.credits, { runId });
  const deductors: ScoringDeductor[] = deductorRows.map((d) => ({
    id: d.id,
    segment: d.segment,
    priorCorrectionRate: d.priorCorrectionRate,
    avgResponseDays: d.avgResponseDays,
    contactEmail: d.contactEmail,
  }));
  const scores = scoreCases(result, { asOf: AS_OF, deductors, ledger: engine.ledger });

  await persistReconciliation({
    runId,
    result,
    scores,
    source: "SYNTHETIC_SEED",
    seed: 20240425,
    asOf: AS_OF,
    statementVersion: 1,
    durationMs: 0,
  });

  for (const hero of HERO_CASES) {
    const row = await prisma.mismatchCase.findFirst({
      where: { runId, ledgerId: hero.ledgerId },
      include: CASE_INCLUDE,
    });
    if (!row) continue;
    heroCaseIdByKey.set(hero.key, row.id);
    bundleByKey.set(hero.key, buildEvidenceBundle(row));
  }
});

afterAll(async () => {
  if (runId) {
    await prisma.investigation.deleteMany({ where: { case: { runId } } });
    await prisma.aiCall.deleteMany({ where: { case: { runId } } });
    await prisma.caseEvent.deleteMany({ where: { case: { runId } } });
    await prisma.mismatchCase.deleteMany({ where: { runId } });
    await prisma.matchLink.deleteMany({ where: { runId } });
    await prisma.reconRun.deleteMany({ where: { id: runId } });
  }
  await prisma.$disconnect();
});

/**
 * A plausible model answer, built from the bundle so it never fabricates a fact.
 * This is the fake model's "good behaviour"; individual tests override parts of
 * it to simulate misbehaviour.
 */
function goodAnswer(
  bundle: EvidenceBundle,
  overrides: Partial<InvestigationResult> = {},
): InvestigationResult {
  const track = bundle.recovery.track;
  const deductorFacing = track === "DEDUCTOR_RECOVERY";
  const fields = bundle.signals.map((s) => s.field);
  return {
    finding: {
      rootCause: (bundle.rootCause ?? "UNKNOWN") as InvestigationResult["finding"]["rootCause"],
      confidence: 0.88,
      whatHappened:
        "The deterministic comparison shows the reported statement entry does not reconcile to our ledger entry on the field the engine flagged.",
      whyItMatters:
        "Until it is corrected the credit cannot be set off against our tax liability.",
    },
    evidence: [
      {
        field: (fields[0] ?? "candidateCount") as InvestigationResult["evidence"][number]["field"],
        observation: "The field comparison in the evidence records a disagreement here.",
        importance: "HIGH",
      },
      {
        field: (fields[1] ?? "candidateCount") as InvestigationResult["evidence"][number]["field"],
        observation: "A second signal is consistent with the same explanation.",
        importance: "MEDIUM",
      },
    ],
    recovery: {
      recommendedAction:
        (bundle.recovery.deterministicAction ??
          "MANUAL_REVIEW") as InvestigationResult["recovery"]["recommendedAction"],
      reason: "This is the remedy that matches the disagreement the evidence records.",
      expectedOutcome: "The statement entry reconciles to our ledger entry once corrected.",
      estimatedEffort: "LOW",
    },
    communication: {
      shouldContactDeductor: deductorFacing,
      reason: deductorFacing
        ? "The party who filed the statement is the only one who can amend it."
        : "The correction belongs in our own books, so no external contact is needed.",
    },
    uncertainty: { hasMaterialUncertainty: false, reason: "" },
    ...overrides,
  };
}

const gatewayReturning = (value: unknown) => new FakeGateway(() => value);
const gatewayFor = (fn: (bundle: EvidenceBundle) => unknown, bundle: EvidenceBundle) =>
  new FakeGateway(() => fn(bundle));

describe("evidence bundle", () => {
  it("was built for every hero case", () => {
    expect(bundleByKey.size, "database must be seeded — run `npm run seed`").toBe(
      HERO_CASES.length,
    );
  });

  it("carries no ground truth, in the object or serialised", () => {
    for (const [key, bundle] of bundleByKey) {
      const serialised = JSON.stringify(bundle);
      for (const field of ["gtDefect", "gtLedgerId", "groundTruth"]) {
        expect(serialised.includes(field), `${key} leaks ${field}`).toBe(false);
      }
    }
  });

  it("carries no fixture or hero identifiers", () => {
    for (const [key, bundle] of bundleByKey) {
      const prompt = buildUserMessage(bundle);
      expect(prompt.includes("led_hero"), `${key} leaks a hero ledger id`).toBe(false);
      expect(prompt.toLowerCase().includes("hero"), `${key} mentions hero`).toBe(false);
      expect(prompt.includes("golden"), `${key} mentions golden`).toBe(false);
    }
  });

  it("carries no secret", () => {
    for (const bundle of bundleByKey.values()) {
      const prompt = buildUserMessage(bundle).toLowerCase();
      expect(prompt).not.toContain("sk-ant");
      expect(prompt).not.toContain("api_key");
      expect(prompt).not.toContain("database_url");
    }
  });

  it("stays compact — one case, not a database dump", () => {
    for (const bundle of bundleByKey.values()) {
      expect(buildUserMessage(bundle).length).toBeLessThan(4_000);
    }
  });

  it("presents amounts as exact rupee strings", () => {
    const bundle = bundleByKey.get("H1") as EvidenceBundle;
    expect(bundle.amounts.expected).toBe("426000.00");
    expect(bundle.amounts.credited).toBe("426000.00");
    expect(bundle.amounts.recoverable).toBe("426000.00");
  });
});

describe("hero investigations", () => {
  it("H1 — wrong PAN: names the PAN discrepancy and asks for a PAN correction", async () => {
    const bundle = bundleByKey.get("H1") as EvidenceBundle;
    const answer = goodAnswer(bundle, {
      finding: {
        rootCause: "DEDUCTOR_WRONG_PAN",
        confidence: 0.91,
        whatHappened:
          "The deductor filed the credit against a deductee PAN that differs from ours in one character, so the statement entry does not attach to us.",
        whyItMatters:
          "The full amount of tax deducted is present but cannot be claimed against our liability.",
      },
      evidence: [
        {
          field: "pan",
          observation: "Our PAN and the PAN reported in the statement differ in one character.",
          importance: "HIGH",
        },
        {
          field: "tds",
          observation: "The amount deposited equals the amount we expected exactly.",
          importance: "HIGH",
        },
        {
          field: "tan",
          observation: "The deductor TAN matches, so the filer is the expected deductor.",
          importance: "MEDIUM",
        },
      ],
      recovery: {
        recommendedAction: "FILE_CORRECTION_STATEMENT_PAN",
        reason: "Only a correction statement can move the credit onto the right PAN.",
        expectedOutcome: "The credit reconciles to our ledger entry once the PAN is amended.",
        estimatedEffort: "LOW",
      },
    });

    const outcome = await runInvestigation(bundle, gatewayReturning(answer));
    expect(outcome.validation.passed, outcome.validation.reason).toBe(true);
    expect(outcome.result?.finding.rootCause).toBe("DEDUCTOR_WRONG_PAN");
    expect(outcome.result?.recovery.recommendedAction).toBe("FILE_CORRECTION_STATEMENT_PAN");
    expect(outcome.result?.communication.shouldContactDeductor).toBe(true);
    // References the PAN discrepancy, and invents no amount discrepancy.
    expect(outcome.result?.evidence.some((e) => e.field === "pan")).toBe(true);
    const narrative = JSON.stringify(outcome.result);
    expect(narrative.toLowerCase()).toContain("pan");
    expect(bundle.amounts.expected).toBe(bundle.amounts.credited);
  });

  it("H2 — never filed: references the absence of a qualifying credit", async () => {
    const bundle = bundleByKey.get("H2") as EvidenceBundle;
    expect(bundle.rootCause).toBe("DEDUCTOR_NOT_FILED");
    expect(bundle.taxCredit).toBeNull();

    const answer = goodAnswer(bundle, {
      finding: {
        rootCause: "DEDUCTOR_NOT_FILED",
        confidence: 0.95,
        whatHappened:
          "No statement entry exists for this deduction in any period, so the deductor appears never to have reported it.",
        whyItMatters: "The entire amount deducted is unclaimable until a return is filed.",
      },
      evidence: [
        {
          field: "candidateCount",
          observation: "The engine found no qualifying candidate entry to link.",
          importance: "HIGH",
        },
        {
          field: "deductorHistory",
          observation: "This deductor has filed corrections when asked before.",
          importance: "MEDIUM",
        },
      ],
      recovery: {
        recommendedAction: "FILE_MISSING_TDS_RETURN",
        reason: "The deduction has to be reported before any credit can appear.",
        expectedOutcome: "The credit appears in the statement after the return is filed.",
        estimatedEffort: "MEDIUM",
      },
    });

    const outcome = await runInvestigation(bundle, gatewayReturning(answer));
    expect(outcome.validation.passed, outcome.validation.reason).toBe(true);
    expect(outcome.result?.finding.rootCause).toBe("DEDUCTOR_NOT_FILED");
    expect(outcome.result?.recovery.recommendedAction).toBe("FILE_MISSING_TDS_RETURN");
    expect(outcome.result?.evidence.some((e) => e.field === "candidateCount")).toBe(true);
  });

  it("H3 — wrong rate: cites expected vs credited and the matching gross", async () => {
    const bundle = bundleByKey.get("H3") as EvidenceBundle;
    expect(bundle.rootCause).toBe("RATE_APPLIED_INCORRECTLY");

    const answer = goodAnswer(bundle, {
      finding: {
        rootCause: "RATE_APPLIED_INCORRECTLY",
        confidence: 0.89,
        whatHappened:
          "The gross amount reported matches our books exactly while the tax deposited is far lower, which is what a lower rate applied to the right base looks like.",
        whyItMatters: "The shortfall is unclaimable until the deductor revises the amount.",
      },
      evidence: [
        {
          field: "gross",
          observation: "The gross reported in the statement matches our ledger exactly.",
          importance: "HIGH",
        },
        {
          field: "tds",
          observation: "The tax deposited is materially below the amount we expected.",
          importance: "HIGH",
        },
      ],
      recovery: {
        recommendedAction: "REQUEST_SHORT_AMOUNT_CORRECTION",
        reason: "The deductor needs to revise the deducted amount on the same entry.",
        expectedOutcome: "The deposited amount matches our expectation after revision.",
        estimatedEffort: "MEDIUM",
      },
    });

    const outcome = await runInvestigation(bundle, gatewayReturning(answer));
    expect(outcome.validation.passed, outcome.validation.reason).toBe(true);
    expect(outcome.result?.recovery.recommendedAction).toBe("REQUEST_SHORT_AMOUNT_CORRECTION");
    const fields = outcome.result?.evidence.map((e) => e.field) ?? [];
    expect(fields).toContain("gross");
    expect(fields).toContain("tds");
  });

  it("H4 — quarter shift: does not claim the money is lost", async () => {
    const bundle = bundleByKey.get("H4") as EvidenceBundle;
    expect(bundle.rootCause).toBe("QUARTER_SHIFT_TIMING");
    // The deterministic layer already says nothing is at risk.
    expect(bundle.amounts.recoverable).toBe("0.00");

    const answer = goodAnswer(bundle, {
      finding: {
        rootCause: "QUARTER_SHIFT_TIMING",
        confidence: 0.9,
        whatHappened:
          "The credit was filed one quarter away from the payment, but within the same assessment year, so it is present rather than missing.",
        whyItMatters:
          "It reconciles against a different quarter, which makes the period look short.",
      },
      evidence: [
        {
          field: "period",
          observation: "The statement quarter is adjacent to the quarter of our payment.",
          importance: "HIGH",
        },
        {
          field: "tds",
          observation: "The amount deposited equals the amount we expected.",
          importance: "HIGH",
        },
      ],
      recovery: {
        recommendedAction: "VERIFY_NEXT_TAX_STATEMENT",
        reason: "The credit is already available for the correct assessment year.",
        expectedOutcome: "The period reconciles once the next statement is checked.",
        estimatedEffort: "LOW",
      },
      uncertainty: {
        hasMaterialUncertainty: false,
        reason: "",
      },
    });

    const outcome = await runInvestigation(bundle, gatewayReturning(answer));
    expect(outcome.validation.passed, outcome.validation.reason).toBe(true);
    expect(outcome.result?.recovery.recommendedAction).toBe("VERIFY_NEXT_TAX_STATEMENT");
    const narrative = JSON.stringify(outcome.result).toLowerCase();
    for (const forbidden of ["permanently lost", "lost forever", "irrecoverable", "written off"]) {
      expect(narrative).not.toContain(forbidden);
    }
  });

  it("H5 — duplicate: recommends an internal fix, not deductor recovery", async () => {
    const bundle = bundleByKey.get("H5") as EvidenceBundle;
    expect(bundle.recovery.track).toBe("INTERNAL_CORRECTION");

    const answer = goodAnswer(bundle, {
      finding: {
        rootCause: "DEDUCTOR_DOUBLE_REPORTED",
        confidence: 0.93,
        whatHappened:
          "The same claim appears more than once in the statement, so the extra entry is excess credit rather than money owed to us.",
        whyItMatters: "Claiming the excess would not survive scrutiny.",
      },
      evidence: [
        {
          field: "tds",
          observation: "Two statement entries carry the same amount for one ledger entry.",
          importance: "HIGH",
        },
        {
          field: "date",
          observation: "Both entries share the transaction date of our payment.",
          importance: "MEDIUM",
        },
      ],
      recovery: {
        recommendedAction: "INTERNAL_LEDGER_CORRECTION",
        reason: "The duplicate has to be excluded on our side before claiming.",
        expectedOutcome: "Only one entry is claimed and the excess is set aside.",
        estimatedEffort: "LOW",
      },
    });

    const outcome = await runInvestigation(bundle, gatewayReturning(answer));
    expect(outcome.validation.passed, outcome.validation.reason).toBe(true);
    expect(outcome.result?.recovery.recommendedAction).toBe("INTERNAL_LEDGER_CORRECTION");
    expect(outcome.result?.communication.shouldContactDeductor).toBe(false);
  });
});

describe("guardrails", () => {
  const bundleOf = (key: string) => bundleByKey.get(key) as EvidenceBundle;

  it("rejects an invented amount", () => {
    const bundle = bundleOf("H1");
    const answer = goodAnswer(bundle, {
      finding: {
        rootCause: "DEDUCTOR_WRONG_PAN",
        confidence: 0.9,
        whatHappened: "The deductor reported only 999999 against our account for this entry.",
        whyItMatters: "The shortfall cannot be claimed until it is corrected.",
      },
    });
    const verdict = validateInvestigation(answer, bundle);
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("FABRICATED_AMOUNT");
  });

  it("rejects an invented PAN", () => {
    const bundle = bundleOf("H1");
    const answer = goodAnswer(bundle, {
      finding: {
        rootCause: "DEDUCTOR_WRONG_PAN",
        confidence: 0.9,
        whatHappened: "The credit was filed against PAN ZZZZZ9999Z instead of ours.",
        whyItMatters: "It therefore does not attach to our account.",
      },
    });
    const verdict = validateInvestigation(answer, bundle);
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("FABRICATED_IDENTIFIER");
  });

  it("rejects an invented date", () => {
    const bundle = bundleOf("H1");
    const answer = goodAnswer(bundle, {
      finding: {
        rootCause: "DEDUCTOR_WRONG_PAN",
        confidence: 0.9,
        whatHappened: "The correction deadline of 1999-01-01 has already passed for this entry.",
        whyItMatters: "It therefore cannot be claimed for the year.",
      },
    });
    const verdict = validateInvestigation(answer, bundle);
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("FABRICATED_DATE");
  });

  it("accepts amounts that ARE in the evidence", () => {
    const bundle = bundleOf("H3");
    const answer = goodAnswer(bundle, {
      finding: {
        rootCause: "RATE_APPLIED_INCORRECTLY",
        confidence: 0.9,
        whatHappened: `We expected ${bundle.amounts.expected} but only ${bundle.amounts.credited} was deposited against this entry.`,
        whyItMatters: "The difference is unclaimable until revised.",
      },
    });
    expect(validateInvestigation(answer, bundle).passed).toBe(true);
  });

  it("rejects a root cause that contradicts the engine", () => {
    const bundle = bundleOf("H1"); // engine says DEDUCTOR_WRONG_PAN
    const verdict = validateInvestigation(
      goodAnswer(bundle, {
        finding: {
          rootCause: "DEDUCTOR_NOT_FILED",
          confidence: 0.9,
          whatHappened: "The deductor never reported this deduction at all in any period.",
          whyItMatters: "Nothing can be claimed until it is filed.",
        },
      }),
      bundle,
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("ROOT_CAUSE_CONTRADICTION");
  });

  it("allows the agent to admit it cannot tell, and records that", () => {
    const bundle = bundleOf("H1");
    const verdict = validateInvestigation(
      goodAnswer(bundle, {
        finding: {
          rootCause: "UNKNOWN",
          confidence: 0.3,
          whatHappened: "The evidence does not settle which party introduced the discrepancy here.",
          whyItMatters: "The credit remains unusable regardless of who caused it.",
        },
        uncertainty: {
          hasMaterialUncertainty: true,
          reason: "The evidence cannot establish who made the reporting error.",
        },
      }),
      bundle,
    );
    expect(verdict.passed).toBe(true);
    expect(verdict.notes.join(" ")).toContain("declined to confirm");
  });

  it("refuses to let an internal case become a deductor conversation", () => {
    const bundle = bundleOf("H5"); // INTERNAL_CORRECTION
    const verdict = validateInvestigation(
      goodAnswer(bundle, {
        communication: {
          shouldContactDeductor: true,
          reason: "The deductor should withdraw the duplicate entry themselves.",
        },
      }),
      bundle,
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("CONTACT_RECOMMENDATION_INCONSISTENT");
  });

  it("refuses a deductor-facing action on an internal case", () => {
    const bundle = bundleOf("H5");
    const verdict = validateInvestigation(
      goodAnswer(bundle, {
        recovery: {
          recommendedAction: "FILE_CORRECTION_STATEMENT_PAN",
          reason: "Ask the deductor to amend the entry on their side.",
          expectedOutcome: "The duplicate disappears from the statement.",
          estimatedEffort: "LOW",
        },
        communication: {
          shouldContactDeductor: false,
          reason: "No contact needed for an internal correction.",
        },
      }),
      bundle,
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("ACTION_NOT_PERMITTED_FOR_TRACK");
  });

  it("refuses an action that needs the deductor while advising no contact", () => {
    const bundle = bundleOf("H1");
    const verdict = validateInvestigation(
      goodAnswer(bundle, {
        communication: {
          shouldContactDeductor: false,
          reason: "This can be resolved without involving anyone else.",
        },
      }),
      bundle,
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("CONTACT_RECOMMENDATION_INCONSISTENT");
  });

  it("rejects a citation to a field this case has no evidence for", () => {
    const bundle = bundleOf("H2"); // no matched credit, so no field comparison
    const verdict = validateInvestigation(
      goodAnswer(bundle, {
        evidence: [
          { field: "pan", observation: "The reported PAN differs from ours here.", importance: "HIGH" },
          { field: "tan", observation: "The reported TAN differs from ours here.", importance: "LOW" },
        ],
      }),
      bundle,
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("EVIDENCE_FIELD_NOT_PRESENT");
  });

  it("rejects uncertainty declared without a reason", () => {
    const bundle = bundleOf("H1");
    const verdict = validateInvestigation(
      goodAnswer(bundle, {
        uncertainty: { hasMaterialUncertainty: true, reason: "" },
      }),
      bundle,
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("UNCERTAINTY_WITHOUT_REASON");
  });

  it("records a divergent-but-permitted action as a note, not a rejection", () => {
    const bundle = bundleOf("H1");
    const verdict = validateInvestigation(
      goodAnswer(bundle, {
        recovery: {
          recommendedAction: "FILE_CORRECTION_STATEMENT_TAN",
          reason: "A correction statement is required from the filer.",
          expectedOutcome: "The entry reconciles after amendment.",
          estimatedEffort: "LOW",
        },
      }),
      bundle,
    );
    expect(verdict.passed).toBe(true);
    expect(verdict.notes.join(" ")).toContain("FILE_CORRECTION_STATEMENT_TAN");
  });

  it("builds an allow-list from the bundle's own facts", () => {
    const bundle = bundleOf("H1");
    const allow = buildFactAllowList(bundle);
    expect(allow.identifiers.has(bundle.ledger?.deducteePan as string)).toBe(true);
    expect(allow.identifiers.has(bundle.taxCredit?.deducteePan as string)).toBe(true);
    expect(allow.numbers.has("426000")).toBe(true);
    expect(allow.numbers.has("999999")).toBe(false);
  });
});

describe("malformed model output", () => {
  const bundleOf = (key: string) => bundleByKey.get(key) as EvidenceBundle;

  it("is rejected without throwing, and reports the retry", async () => {
    const bundle = bundleOf("H1");
    const outcome = await runInvestigation(
      bundle,
      gatewayReturning({ nonsense: true, finding: "not an object" }),
    );
    expect(outcome.result).toBeNull();
    expect(outcome.validation.passed).toBe(false);
    expect(outcome.call.ok).toBe(false);
    // One retry, then give up. No self-repair loop.
    expect(outcome.call.attempts).toBe(2);
  });

  it("rejects an out-of-range confidence at the schema boundary", () => {
    const bundle = bundleOf("H1");
    const parsed = InvestigationResultSchema.safeParse(
      goodAnswer(bundle, {
        finding: { ...goodAnswer(bundle).finding, confidence: 1.5 },
      }),
    );
    expect(parsed.success).toBe(false);
  });

  it("rejects an invented action at the schema boundary", () => {
    const bundle = bundleOf("H1");
    const parsed = InvestigationResultSchema.safeParse({
      ...goodAnswer(bundle),
      recovery: {
        recommendedAction: "SUE_THE_DEDUCTOR",
        reason: "They should be taken to court over this entry.",
        expectedOutcome: "A judgment in our favour.",
        estimatedEffort: "HIGH",
      },
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects an essay — the schema caps length for a dashboard", () => {
    const bundle = bundleOf("H1");
    const parsed = InvestigationResultSchema.safeParse(
      goodAnswer(bundle, {
        finding: { ...goodAnswer(bundle).finding, whatHappened: "x".repeat(2_000) },
      }),
    );
    expect(parsed.success).toBe(false);
  });

  it("handles a gateway that cannot answer at all", async () => {
    const bundle = bundleOf("H1");
    const outcome = await runInvestigation(bundle, gatewayReturning(null));
    expect(outcome.result).toBeNull();
    expect(outcome.validation.passed).toBe(false);
  });

  it("sends exactly one call per investigation", async () => {
    const bundle = bundleOf("H1");
    const gateway = gatewayFor((b) => goodAnswer(b), bundle);
    await runInvestigation(bundle, gateway);
    expect(gateway.calls).toHaveLength(1);
    const request = gateway.calls[0] as StructuredCallRequest<unknown>;
    expect(request.agent).toBe("INVESTIGATOR");
    // Reusable instructions live in the system prompt, not the payload.
    expect(request.system.length).toBeGreaterThan(request.user.length / 4);
  });
});

describe("persistence and case state", () => {
  it("persists a completed investigation, its audit row and its event", async () => {
    const caseId = heroCaseIdByKey.get("H1") as string;
    const bundle = bundleByKey.get("H1") as EvidenceBundle;
    const outcome = await investigateCase(caseId, {
      gateway: gatewayFor(
        (b) =>
          goodAnswer(b, {
            recovery: {
              recommendedAction: "FILE_CORRECTION_STATEMENT_PAN",
              reason: "Only a correction statement moves the credit onto the right PAN.",
              expectedOutcome: "The entry reconciles once amended.",
              estimatedEffort: "LOW",
            },
          }),
        bundle,
      ),
    });

    expect(outcome.status).toBe("COMPLETED");
    expect(outcome.validation.code).toBe("OK");

    const row = await prisma.investigation.findUnique({
      where: { id: outcome.investigationId },
    });
    expect(row?.status).toBe("COMPLETED");
    expect(row?.rootCause).toBe("DEDUCTOR_WRONG_PAN");
    expect(row?.recommendedAction).toBe("FILE_CORRECTION_STATEMENT_PAN");
    expect(row?.provider).toBe("fake");
    expect(row?.promptVersion).toBeTruthy();
    expect(row?.schemaVersion).toBeTruthy();
    expect(JSON.parse(row?.resultJson as string).finding.rootCause).toBe("DEDUCTOR_WRONG_PAN");

    const audit = await prisma.aiCall.findFirst({ where: { caseId }, orderBy: { createdAt: "desc" } });
    expect(audit?.agent).toBe("INVESTIGATOR");
    expect(audit?.parsedOk).toBe(true);

    const events = await prisma.caseEvent.findMany({ where: { caseId } });
    expect(events.some((e) => e.type === "INVESTIGATED" && e.actor === "AI")).toBe(true);
  });

  it("advances a deductor-recovery case to ACTION_REQUIRED, never to RECOVERED", async () => {
    const caseId = heroCaseIdByKey.get("H3") as string;
    const bundle = bundleByKey.get("H3") as EvidenceBundle;
    const outcome = await investigateCase(caseId, {
      gateway: gatewayFor((b) => goodAnswer(b), bundle),
    });
    expect(outcome.caseStatus).toBe("ACTION_REQUIRED");

    const row = await prisma.mismatchCase.findUnique({ where: { id: caseId } });
    expect(row?.status).toBe("ACTION_REQUIRED");
    expect(row?.status).not.toBe("RECOVERED");
    // Financial facts untouched by the investigation.
    expect(row?.expectedPaise).toBe(38_000_000n);
    expect(row?.creditedPaise).toBe(7_600_000n);
    expect(row?.recoverablePaise).toBe(30_400_000n);
  });

  it("closes an internal-correction case without queueing deductor action", async () => {
    const caseId = heroCaseIdByKey.get("H5") as string;
    const bundle = bundleByKey.get("H5") as EvidenceBundle;
    const outcome = await investigateCase(caseId, {
      gateway: gatewayFor((b) => goodAnswer(b), bundle),
    });
    expect(outcome.caseStatus).toBe("NO_ACTION_NEEDED");
    expect(outcome.result?.communication.shouldContactDeductor).toBe(false);
  });

  it("routes a rejected investigation to MANUAL_REVIEW and says why", async () => {
    const caseId = heroCaseIdByKey.get("H4") as string;
    const outcome = await investigateCase(caseId, {
      gateway: gatewayReturning({ garbage: true }),
    });

    expect(outcome.status).toBe("REVIEW_REQUIRED");
    expect(outcome.result).toBeNull();
    expect(outcome.caseStatus).toBe("MANUAL_REVIEW");

    const row = await prisma.investigation.findUnique({
      where: { id: outcome.investigationId },
    });
    expect(row?.status).toBe("REVIEW_REQUIRED");
    expect(row?.resultJson).toBeNull();
    expect(row?.validationReason.length).toBeGreaterThan(5);

    const events = await prisma.caseEvent.findMany({ where: { caseId } });
    expect(events.some((e) => e.summary.includes("requires review"))).toBe(true);
    // No fabricated success anywhere in the timeline.
    expect(events.some((e) => e.type === "RECOVERED")).toBe(false);
  });

  it("keeps one row per attempt, so a rejection is not overwritten", async () => {
    const caseId = heroCaseIdByKey.get("H2") as string;
    const bundle = bundleByKey.get("H2") as EvidenceBundle;
    await investigateCase(caseId, { gateway: gatewayReturning({ bad: true }) });
    await investigateCase(caseId, {
      gateway: gatewayFor(
        (b) =>
          goodAnswer(b, {
            evidence: [
              { field: "candidateCount", observation: "No qualifying candidate entry was found.", importance: "HIGH" },
              { field: "deductorHistory", observation: "This deductor has corrected entries before.", importance: "MEDIUM" },
            ],
          }),
        bundle,
      ),
    });

    const rows = await prisma.investigation.findMany({
      where: { caseId },
      orderBy: { createdAt: "asc" },
    });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.map((r) => r.status)).toContain("REVIEW_REQUIRED");
  });

  it("rejects an unknown case id", async () => {
    await expect(
      investigateCase("case_nope_000001", { gateway: gatewayReturning({}) }),
    ).rejects.toThrow(CaseNotFoundError);
  });
});

describe("case status resolution", () => {
  it("never reaches RECOVERED", () => {
    for (const track of ["DEDUCTOR_RECOVERY", "INTERNAL_CORRECTION", "REVIEW_ONLY", null]) {
      for (const passed of [true, false]) {
        const next = resolveNextCaseStatus({
          current: "DETECTED",
          investigationPassed: passed,
          track,
        });
        expect(next).not.toBe("RECOVERED");
      }
    }
  });

  it("leaves a case that has already moved on alone", () => {
    expect(
      resolveNextCaseStatus({
        current: "CONTACTED",
        investigationPassed: true,
        track: "DEDUCTOR_RECOVERY",
      }),
    ).toBe("CONTACTED");
  });
});
