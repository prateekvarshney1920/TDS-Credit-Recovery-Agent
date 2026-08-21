import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FakeGateway } from "@/agents/gateway";
import {
  ApprovalNotPermittedError,
  CASE_INCLUDE,
  CaseNotFoundError,
  CommunicationDraftSchema,
  EXTERNAL_REQUEST_ACTIONS,
  approveCommunication,
  buildCommunicationBrief,
  buildCommunicationMessage,
  deterministicDraft,
  draftCommunication,
  rejectCommunication,
  resolveDraftCaseStatus,
  validateCommunication,
  type CommunicationBrief,
  type CommunicationDraft,
} from "@/agents/communicator";
import { utcDate } from "@/core/calendar";
import type { FilingStatus, LedgerEntry, Section, TaxCreditEntry } from "@/core/domain";
import { APP } from "@/config/app";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type ScoringDeductor } from "@/core/score";
import { prisma } from "@/db/client";
import { persistReconciliation, runFingerprint } from "@/db/persist";
import { HERO_CASES } from "@/data/hero-cases";

/**
 * Phase 5 runs with no live model. A FakeGateway replays the deterministic draft
 * for the happy paths and arbitrary output for the guardrail tests, so the whole
 * approval workflow is exercised for free and identically every run.
 */
const AS_OF = utcDate(2025, 2, 15);
const SENDER = { organisation: APP.entity.name, pan: APP.entity.pan };

let runId = "";
/** A non-hero deductor-recovery case, for tests that must not disturb a hero. */
let genericCaseId = "";
const caseIdByKey = new Map<string, string>();
const briefByKey = new Map<string, CommunicationBrief>();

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
  await persistReconciliation({
    runId,
    result,
    scores: scoreCases(result, { asOf: AS_OF, deductors, ledger: engine.ledger }),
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
    caseIdByKey.set(hero.key, row.id);
    briefByKey.set(
      hero.key,
      buildCommunicationBrief({
        row,
        investigation: null,
        kind: "INITIAL_REQUEST",
        sender: SENDER,
      }),
    );
  }

  const generic = await prisma.mismatchCase.findFirst({
    where: {
      runId,
      recoveryTrack: "DEDUCTOR_RECOVERY",
      ledgerId: { notIn: HERO_CASES.map((h) => h.ledgerId) },
      recommendedAction: { in: [...EXTERNAL_REQUEST_ACTIONS] },
    },
    orderBy: { id: "asc" },
  });
  genericCaseId = generic?.id ?? "";
});

afterAll(async () => {
  if (runId) {
    await prisma.communication.deleteMany({ where: { case: { runId } } });
    await prisma.investigation.deleteMany({ where: { case: { runId } } });
    await prisma.aiCall.deleteMany({ where: { case: { runId } } });
    await prisma.caseEvent.deleteMany({ where: { case: { runId } } });
    await prisma.mismatchCase.deleteMany({ where: { runId } });
    await prisma.matchLink.deleteMany({ where: { runId } });
    await prisma.reconRun.deleteMany({ where: { id: runId } });
  }
  await prisma.$disconnect();
});

const briefOf = (key: string) => briefByKey.get(key) as CommunicationBrief;
const caseOf = (key: string) => caseIdByKey.get(key) as string;

/** Gateway that replays the deterministic draft for whatever brief it is given. */
function realisticGateway(brief: CommunicationBrief) {
  return new FakeGateway(() => deterministicDraft(brief));
}
/** Gateway that returns exactly what a test wants, to probe the guardrails. */
const gatewayReturning = (value: unknown) => new FakeGateway(() => value);

/** Move a case to ACTION_REQUIRED, the state a draft is produced from. */
async function toActionRequired(caseId: string): Promise<void> {
  await prisma.mismatchCase.update({
    where: { id: caseId },
    data: { status: "ACTION_REQUIRED" },
  });
}

describe("brief", () => {
  it("was built for every hero case", () => {
    expect(briefByKey.size, "database must be seeded — run `npm run seed`").toBe(
      HERO_CASES.length,
    );
  });

  it("carries no ground truth and no fixture identifiers", () => {
    for (const [key, brief] of briefByKey) {
      const payload = `${JSON.stringify(brief)}\n${buildCommunicationMessage(brief)}`;
      for (const banned of ["gtDefect", "gtLedgerId", "groundTruth", "led_hero", "hero"]) {
        expect(payload.includes(banned), `${key} leaks ${banned}`).toBe(false);
      }
    }
  });

  it("stays compact", () => {
    for (const brief of briefByKey.values()) {
      expect(buildCommunicationMessage(brief).length).toBeLessThan(4_000);
    }
  });
});

describe("H1 — wrong PAN draft", () => {
  const key = "H1";

  it("produces a valid, professional draft", () => {
    const brief = briefOf(key);
    const draft = deterministicDraft(brief) as CommunicationDraft;
    expect(CommunicationDraftSchema.safeParse(draft).success).toBe(true);
    expect(draft.tone).toBe("PROFESSIONAL");
    expect(draft.requiresHumanApproval).toBe(true);
    expect(validateCommunication(draft, brief).passed).toBe(true);
  });

  it("uses the correct action", () => {
    const draft = deterministicDraft(briefOf(key)) as CommunicationDraft;
    expect(draft.requestedAction).toBe("FILE_CORRECTION_STATEMENT_PAN");
  });

  it("names the PAN discrepancy on both sides", () => {
    const brief = briefOf(key);
    const draft = deterministicDraft(brief) as CommunicationDraft;
    const text = `${draft.subject} ${draft.body} ${draft.supportingFacts.join(" ")}`;
    expect(text).toContain(brief.bundle.ledger?.deducteePan as string);
    expect(text).toContain(brief.bundle.taxCredit?.deducteePan as string);
    expect(text.toLowerCase()).toContain("pan");
  });

  it("states the authoritative amount and invents no other figure", () => {
    const brief = briefOf(key);
    const draft = deterministicDraft(brief) as CommunicationDraft;
    // Rs 4,26,000 is at stake, and it must appear.
    expect(brief.bundle.amounts.recoverable).toBe("426000.00");
    expect(draft.body.replace(/,/g, "")).toContain("426000");
    // The fact fence would reject any figure not in the evidence.
    expect(validateCommunication(draft, brief).code).toBe("OK");
  });

  it("requests a PAN correction explicitly", () => {
    const brief = briefOf(key);
    const draft = deterministicDraft(brief) as CommunicationDraft;
    expect(draft.requestedCorrection.toLowerCase()).toContain("correction statement");
    expect(draft.requestedCorrection).toContain(brief.bundle.ledger?.deducteePan as string);
  });

  it("contains no deadline, penalty or threat", () => {
    const draft = deterministicDraft(briefOf(key)) as CommunicationDraft;
    const text = `${draft.subject} ${draft.body} ${draft.requestedCorrection}`.toLowerCase();
    for (const banned of [
      "penalt",
      "deadline",
      "due date",
      "within 7",
      "within 30",
      "legal action",
      "prosecut",
      "immediately",
      "permanently lost",
    ]) {
      expect(text).not.toContain(banned);
    }
  });

  it("is dashboard-length", () => {
    const draft = deterministicDraft(briefOf(key)) as CommunicationDraft;
    const words = draft.body.trim().split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(60);
    expect(words).toBeLessThanOrEqual(200);
  });
});

describe("H2, H3, H4 drafts", () => {
  it("H2 — missing filing asks for the return to be filed", () => {
    const brief = briefOf("H2");
    expect(brief.requestedAction).toBe("FILE_MISSING_TDS_RETURN");
    const draft = deterministicDraft(brief) as CommunicationDraft;
    expect(draft.requestedAction).toBe("FILE_MISSING_TDS_RETURN");
    expect(draft.body.toLowerCase()).toContain("cannot locate");
    expect(validateCommunication(draft, brief).passed).toBe(true);
  });

  it("H3 — short amount cites the authoritative shortfall", () => {
    const brief = briefOf("H3");
    expect(brief.requestedAction).toBe("REQUEST_SHORT_AMOUNT_CORRECTION");
    // Rs 3,80,000 due, Rs 76,000 credited, Rs 3,04,000 at stake.
    expect(brief.bundle.amounts.expected).toBe("380000.00");
    expect(brief.bundle.amounts.credited).toBe("76000.00");
    expect(brief.bundle.amounts.recoverable).toBe("304000.00");

    const draft = deterministicDraft(brief) as CommunicationDraft;
    const text = draft.body.replace(/,/g, "");
    expect(text).toContain("380000");
    expect(text).toContain("76000");
    expect(text).toContain("304000");
    expect(validateCommunication(draft, brief).passed).toBe(true);
  });

  it("H4 — quarter shift asks for verification, not a loss claim", () => {
    const brief = briefOf("H4");
    // Nothing is at risk: the credit sits in the same assessment year.
    expect(brief.bundle.amounts.recoverable).toBe("0.00");
    expect(brief.requestedAction).toBe("VERIFY_NEXT_TAX_STATEMENT");
    // No deductor-facing letter exists for an internal verification step.
    expect(deterministicDraft(brief)).toBeNull();
  });

  it("H4 — a cross-year period shift would ask for a period correction", () => {
    // Same case, but with the action a cross-year shift would produce.
    const brief = { ...briefOf("H4"), requestedAction: "FILE_CORRECTION_STATEMENT_PERIOD" };
    const draft = deterministicDraft(brief) as CommunicationDraft;
    expect(draft.requestedAction).toBe("FILE_CORRECTION_STATEMENT_PERIOD");
    expect(draft.body.toLowerCase()).toContain("period");
  });
});

describe("H5 — internal duplicate produces no external communication", () => {
  it("short-circuits before any model call", async () => {
    const caseId = caseOf("H5");
    const gateway = realisticGateway(briefOf("H5"));
    const outcome = await draftCommunication(caseId, { gateway });

    expect(outcome.kind).toBe("NO_EXTERNAL_COMMUNICATION");
    expect(outcome.communicationId).toBeNull();
    expect(outcome.draft).toBeNull();
    // The point: no letter, and no wasted call.
    expect(gateway.calls).toHaveLength(0);
    expect(outcome.reason).toContain("INTERNAL_CORRECTION");
  });

  it("persists no communication row for it", async () => {
    const caseId = caseOf("H5");
    expect(await prisma.communication.count({ where: { caseId } })).toBe(0);
  });

  it("refuses an internal action even if a draft is somehow produced", () => {
    const brief = { ...briefOf("H5"), requestedAction: "INTERNAL_LEDGER_CORRECTION" };
    const draft = deterministicDraft(briefOf("H1")) as CommunicationDraft;
    const verdict = validateCommunication(draft, brief);
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("ACTION_CONTRADICTS_CASE");
  });
});

describe("guardrails", () => {
  const valid = () => deterministicDraft(briefOf("H1")) as CommunicationDraft;

  it("rejects an invented amount", () => {
    const draft = { ...valid(), body: valid().body.replace(/Rs 4,26,000/g, "Rs 9,99,999") };
    const verdict = validateCommunication(draft, briefOf("H1"));
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("FABRICATED_AMOUNT");
  });

  it("rejects an invented PAN", () => {
    const draft = { ...valid(), requestedCorrection: "Please report the credit against PAN ZZZZZ9999Z." };
    const verdict = validateCommunication(draft, briefOf("H1"));
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("FABRICATED_IDENTIFIER");
  });

  it("rejects an invented date", () => {
    const draft = { ...valid(), requestedCorrection: "Please file the correction for 1999-01-01." };
    const verdict = validateCommunication(draft, briefOf("H1"));
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("FABRICATED_DATE");
  });

  it("rejects an invented deadline", () => {
    for (const phrase of [
      "Please respond within 7 days.",
      "The due date for this correction has passed.",
      "Kindly action this immediately.",
    ]) {
      const verdict = validateCommunication({ ...valid(), requestedCorrection: phrase }, briefOf("H1"));
      expect(verdict.passed, phrase).toBe(false);
      expect(verdict.code, phrase).toBe("FABRICATED_DEADLINE");
    }
  });

  it("rejects an unsupported legal claim or threat", () => {
    for (const phrase of [
      "Failure to correct will attract penalties under the Act.",
      "We will escalate to the department if unresolved.",
      "You are required to file this correction under rule 31A.",
      "Otherwise the credit is permanently lost to us.",
    ]) {
      const verdict = validateCommunication({ ...valid(), requestedCorrection: phrase }, briefOf("H1"));
      expect(verdict.passed, phrase).toBe(false);
      expect(verdict.code, phrase).toBe("PROHIBITED_LEGAL_CLAIM");
    }
  });

  it("rejects payment instructions", () => {
    const verdict = validateCommunication(
      { ...valid(), requestedCorrection: "Please remit the amount to our bank account instead." },
      briefOf("H1"),
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("PROHIBITED_PAYMENT_INSTRUCTION");
  });

  it("rejects a draft that does not mark itself as needing approval", () => {
    const verdict = validateCommunication(
      { ...valid(), requiresHumanApproval: false as unknown as true },
      briefOf("H1"),
    );
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("APPROVAL_FLAG_MISSING");
  });

  it("rejects a draft that never states the amount at stake", () => {
    const draft = {
      ...valid(),
      body: valid().body.replace(/Rs 4,26,000/g, "the amount"),
      supportingFacts: ["Our invoice and payment details are on file.", "The PAN reported differs from ours."],
    };
    const verdict = validateCommunication(draft, briefOf("H1"));
    expect(verdict.passed).toBe(false);
    expect(verdict.code).toBe("AMOUNT_NOT_STATED");
  });

  it("rejects an essay and a one-liner at the schema and word gates", () => {
    expect(CommunicationDraftSchema.safeParse({ ...valid(), body: "x".repeat(5_000) }).success).toBe(false);
    const short = { ...valid(), body: "Please correct the PAN on this entry so we can claim it. ".repeat(4) };
    expect(validateCommunication(short, briefOf("H1")).code).toBe("BODY_LENGTH_OUT_OF_RANGE");
  });

  it("rejects an invented action at the schema boundary", () => {
    expect(
      CommunicationDraftSchema.safeParse({ ...valid(), requestedAction: "THREATEN_DEDUCTOR" }).success,
    ).toBe(false);
  });

  it("persists a refused draft as REVIEW_REQUIRED and never as approvable", async () => {
    expect(genericCaseId, "expected a non-hero deductor-recovery case").not.toBe("");
    await toActionRequired(genericCaseId);

    // Garbage from the model, and a brief the fallback cannot compose for, so the
    // only honest outcome is REVIEW_REQUIRED.
    const outcome = await draftCommunication(genericCaseId, {
      gateway: gatewayReturning({ subject: "hi", body: "trust me" }),
      kind: "INITIAL_REQUEST",
    });

    if (outcome.kind === "REVIEW_REQUIRED") {
      const row = await prisma.communication.findUnique({
        where: { id: outcome.communicationId as string },
      });
      expect(row?.status).toBe("REVIEW_REQUIRED");
      expect(row?.factFencePassed).toBe(false);
      expect(row?.sentAt).toBeNull();
      expect(outcome.caseStatus).toBe("MANUAL_REVIEW");

      // And it cannot be approved, however hard a caller tries.
      await expect(
        approveCommunication({
          caseId: genericCaseId,
          communicationId: outcome.communicationId as string,
          approvedBy: "controller@nexora.example",
        }),
      ).rejects.toThrow(ApprovalNotPermittedError);
    } else {
      // The deterministic fallback rescued it — then it must be a clean draft.
      expect(outcome.kind).toBe("DRAFTED");
      expect(outcome.validation.passed).toBe(true);
      expect(outcome.source).toBe("FALLBACK");
    }
  });
});

describe("the approval workflow", () => {
  it("a drafted case asks for approval and is not contacted", async () => {
    const caseId = caseOf("H1");
    await toActionRequired(caseId);

    const outcome = await draftCommunication(caseId, { gateway: realisticGateway(briefOf("H1")) });
    expect(outcome.kind).toBe("DRAFTED");
    expect(outcome.caseStatus).toBe("APPROVAL_PENDING");

    const row = await prisma.mismatchCase.findUnique({ where: { id: caseId } });
    expect(row?.status).toBe("APPROVAL_PENDING");
    expect(row?.status).not.toBe("CONTACTED");

    const comm = await prisma.communication.findUnique({
      where: { id: outcome.communicationId as string },
    });
    expect(comm?.status).toBe("DRAFT");
    expect(comm?.sentAt).toBeNull();
    expect(comm?.approvedBy).toBeNull();
    expect(comm?.deliveryMode).toBe("SIMULATED");

    const events = await prisma.caseEvent.findMany({ where: { caseId } });
    expect(events.some((e) => e.type === "DRAFTED" && e.actor === "AI")).toBe(true);
    // Nothing was sent, because nobody approved anything.
    expect(events.some((e) => e.type === "SENT")).toBe(false);
  });

  it("human approval contacts the deductor and moves to AWAITING_RESPONSE", async () => {
    const caseId = caseOf("H1");
    const comm = await prisma.communication.findFirst({
      where: { caseId, status: "DRAFT" },
      orderBy: { createdAt: "desc" },
    });
    const outcome = await approveCommunication({
      caseId,
      communicationId: comm?.id as string,
      approvedBy: "controller@nexora.example",
    });

    expect(outcome.status).toBe("SENT");
    expect(outcome.caseStatus).toBe("AWAITING_RESPONSE");
    expect(outcome.deliveryMode).toBe("SIMULATED");
    expect(outcome.edited).toBe(false);

    const row = await prisma.communication.findUnique({ where: { id: comm?.id as string } });
    expect(row?.status).toBe("SENT");
    expect(row?.approvedBy).toBe("controller@nexora.example");
    expect(row?.approvedAt).not.toBeNull();
    expect(row?.sentAt).not.toBeNull();

    const events = await prisma.caseEvent.findMany({ where: { caseId } });
    expect(events.some((e) => e.type === "APPROVED" && e.actor === "HUMAN")).toBe(true);
    expect(events.some((e) => e.type === "SENT" && e.summary.includes("simulated"))).toBe(true);

    const caseRow = await prisma.mismatchCase.findUnique({ where: { id: caseId } });
    expect(caseRow?.status).toBe("AWAITING_RESPONSE");
  });

  it("refuses to approve the same communication twice", async () => {
    const caseId = caseOf("H1");
    const comm = await prisma.communication.findFirst({
      where: { caseId, status: "SENT" },
      orderBy: { createdAt: "desc" },
    });
    await expect(
      approveCommunication({
        caseId,
        communicationId: comm?.id as string,
        approvedBy: "controller@nexora.example",
      }),
    ).rejects.toThrow(ApprovalNotPermittedError);
  });

  it("accepts a human-edited body and records that it was edited", async () => {
    const caseId = caseOf("H3");
    await toActionRequired(caseId);
    const drafted = await draftCommunication(caseId, { gateway: realisticGateway(briefOf("H3")) });
    expect(drafted.kind).toBe("DRAFTED");

    const edited = `${(drafted.draft as CommunicationDraft).body}\n\nAdded by the reviewer: happy to discuss on a call.`;
    const outcome = await approveCommunication({
      caseId,
      communicationId: drafted.communicationId as string,
      approvedBy: "controller@nexora.example",
      editedBody: edited,
    });

    expect(outcome.edited).toBe(true);
    const row = await prisma.communication.findUnique({
      where: { id: drafted.communicationId as string },
    });
    expect(row?.editedBody).toBe(edited);
    // The original draft is preserved alongside the edit.
    expect(row?.bodyMarkdown).not.toBe(edited);
  });

  it("rejection does not contact the deductor", async () => {
    const caseId = caseOf("H2");
    await toActionRequired(caseId);

    const drafted = await draftCommunication(caseId, { gateway: realisticGateway(briefOf("H2")) });
    expect(drafted.kind).toBe("DRAFTED");
    expect(drafted.caseStatus).toBe("APPROVAL_PENDING");

    const outcome = await rejectCommunication({
      caseId,
      communicationId: drafted.communicationId as string,
      rejectedBy: "controller@nexora.example",
      reason: "Wording needs to be softer before we send it.",
    });

    expect(outcome.status).toBe("REJECTED");
    // Back for redrafting, and emphatically not contacted.
    expect(outcome.caseStatus).toBe("ACTION_REQUIRED");

    const comm = await prisma.communication.findUnique({
      where: { id: drafted.communicationId as string },
    });
    expect(comm?.status).toBe("REJECTED");
    expect(comm?.sentAt).toBeNull();
    expect(comm?.approvedBy).toBeNull();
    expect(comm?.rejectionReason).toContain("softer");

    const events = await prisma.caseEvent.findMany({ where: { caseId } });
    expect(events.some((e) => e.type === "REJECTED" && e.actor === "HUMAN")).toBe(true);
    expect(events.some((e) => e.type === "SENT")).toBe(false);

    const caseRow = await prisma.mismatchCase.findUnique({ where: { id: caseId } });
    expect(caseRow?.status).toBe("ACTION_REQUIRED");
    expect(caseRow?.status).not.toBe("CONTACTED");
  });

  it("requires an approver identity and a rejection reason", async () => {
    const caseId = caseOf("H2");
    const drafted = await draftCommunication(caseId, { gateway: realisticGateway(briefOf("H2")) });
    expect(drafted.kind).toBe("DRAFTED");

    await expect(
      approveCommunication({
        caseId,
        communicationId: drafted.communicationId as string,
        approvedBy: "  ",
      }),
    ).rejects.toThrow(ApprovalNotPermittedError);

    await expect(
      rejectCommunication({
        caseId,
        communicationId: drafted.communicationId as string,
        rejectedBy: "controller@nexora.example",
        reason: "",
      }),
    ).rejects.toThrow(ApprovalNotPermittedError);
  });

  it("rejects an unknown case or communication", async () => {
    await expect(
      draftCommunication("case_nope_000001", { gateway: gatewayReturning(null) }),
    ).rejects.toThrow(CaseNotFoundError);
    await expect(
      approveCommunication({
        caseId: caseOf("H1"),
        communicationId: "does-not-exist",
        approvedBy: "controller@nexora.example",
      }),
    ).rejects.toThrow();
  });
});

describe("state safety", () => {
  it("an AI draft can only ask for approval, never contact", () => {
    expect(resolveDraftCaseStatus("ACTION_REQUIRED", true)).toBe("APPROVAL_PENDING");
    expect(resolveDraftCaseStatus("ACTION_REQUIRED", false)).toBe("MANUAL_REVIEW");
    // There is no input to this function that yields CONTACTED.
    for (const accepted of [true, false]) {
      expect(resolveDraftCaseStatus("ACTION_REQUIRED", accepted)).not.toBe("CONTACTED");
    }
  });

  it("refuses to approve a case that is not awaiting approval", async () => {
    const caseId = caseOf("H2");
    const comm = await prisma.communication.findFirst({
      where: { caseId, status: "DRAFT" },
      orderBy: { createdAt: "desc" },
    });
    await prisma.mismatchCase.update({ where: { id: caseId }, data: { status: "DETECTED" } });

    await expect(
      approveCommunication({
        caseId,
        communicationId: comm?.id as string,
        approvedBy: "controller@nexora.example",
      }),
    ).rejects.toThrow(/APPROVAL_PENDING/);

    await prisma.mismatchCase.update({ where: { id: caseId }, data: { status: "APPROVAL_PENDING" } });
  });

  it("refuses to approve a draft that failed its guardrails", async () => {
    const caseId = caseOf("H2");
    const comm = await prisma.communication.findFirst({
      where: { caseId, status: "DRAFT" },
      orderBy: { createdAt: "desc" },
    });
    await prisma.communication.update({
      where: { id: comm?.id as string },
      data: { factFencePassed: false },
    });

    await expect(
      approveCommunication({
        caseId,
        communicationId: comm?.id as string,
        approvedBy: "controller@nexora.example",
      }),
    ).rejects.toThrow(/guardrails/);

    await prisma.communication.update({
      where: { id: comm?.id as string },
      data: { factFencePassed: true },
    });
  });

  it("never reaches RECOVERED anywhere in the communication workflow", async () => {
    const cases = await prisma.mismatchCase.findMany({ where: { runId }, select: { status: true } });
    expect(cases.every((c) => c.status !== "RECOVERED")).toBe(true);

    const events = await prisma.caseEvent.findMany({ where: { case: { runId } } });
    expect(events.some((e) => e.type === "RECOVERED")).toBe(false);
  });

  it("keeps financial facts untouched by drafting and approval", async () => {
    const caseId = caseOf("H1");
    const row = await prisma.mismatchCase.findUnique({ where: { id: caseId } });
    expect(row?.expectedPaise).toBe(42_600_000n);
    expect(row?.creditedPaise).toBe(42_600_000n);
    expect(row?.recoverablePaise).toBe(42_600_000n);
    expect(row?.recoveredPaise).toBe(0n);
  });
});
