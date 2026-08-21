import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as LIST } from "@/app/api/cases/[caseId]/communications/route";
import { POST as DRAFT } from "@/app/api/cases/[caseId]/communications/draft/route";
import { POST as APPROVE } from "@/app/api/cases/[caseId]/communications/[communicationId]/approve/route";
import { POST as REJECT } from "@/app/api/cases/[caseId]/communications/[communicationId]/reject/route";
import { utcDate } from "@/core/calendar";
import type { FilingStatus, LedgerEntry, Section, TaxCreditEntry } from "@/core/domain";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type ScoringDeductor } from "@/core/score";
import { prisma } from "@/db/client";
import { persistReconciliation, runFingerprint } from "@/db/persist";

/**
 * Exercises the four route handlers directly with Requests, which is all a Next
 * route handler needs.
 *
 * AI_MODE is `cached` in .env and the cache is empty, so the gateway refuses and
 * the deterministic composition takes over. That is the real Phase 5 path with no
 * API key, and it is what these tests assert — including that a draft produced
 * that way is still held to the guardrails and still cannot send itself.
 */
const AS_OF = utcDate(2025, 2, 15);
/** A slice is enough: this suite tests the endpoints, not the engine. */
const SLICE = 400;

let runId = "";
/** A deductor-recovery case, which is the only kind that gets a letter. */
let externalCaseId = "";
/** An internal-track case, which must never get one. */
let internalCaseId = "";

function draft(id: string, body?: unknown): Promise<Response> {
  return DRAFT(
    new Request(`http://localhost/api/cases/${id}/communications/draft`, {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve({ caseId: id }) },
  );
}

function list(id: string): Promise<Response> {
  return LIST(new Request(`http://localhost/api/cases/${id}/communications`), {
    params: Promise.resolve({ caseId: id }),
  });
}

function approve(id: string, commId: string, body: unknown): Promise<Response> {
  return APPROVE(
    new Request(`http://localhost/api/cases/${id}/communications/${commId}/approve`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ caseId: id, communicationId: commId }) },
  );
}

function reject(id: string, commId: string, body: unknown): Promise<Response> {
  return REJECT(
    new Request(`http://localhost/api/cases/${id}/communications/${commId}/reject`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ caseId: id, communicationId: commId }) },
  );
}

beforeAll(async () => {
  const ledgerRows = await prisma.ledgerEntry.findMany({ orderBy: { id: "asc" }, take: SLICE });
  if (ledgerRows.length === 0) return;

  const tans = [...new Set(ledgerRows.map((r) => r.deductorTanRaw))];
  const creditRows = await prisma.taxCreditEntry.findMany({
    where: { version: 1, deductorTan: { in: tans } },
    orderBy: { id: "asc" },
  });
  const deductorRows = await prisma.deductor.findMany({
    where: { id: { in: [...new Set(ledgerRows.map((r) => r.deductorId))] } },
  });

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

  const external = await prisma.mismatchCase.findFirst({
    where: { runId, recoveryTrack: "DEDUCTOR_RECOVERY" },
    orderBy: { priorityScore: "desc" },
  });
  externalCaseId = external?.id ?? "";
  if (externalCaseId) {
    await prisma.mismatchCase.update({
      where: { id: externalCaseId },
      data: { status: "ACTION_REQUIRED" },
    });
  }

  const internal = await prisma.mismatchCase.findFirst({
    where: { runId, recoveryTrack: { not: "DEDUCTOR_RECOVERY" } },
    orderBy: { id: "asc" },
  });
  internalCaseId = internal?.id ?? "";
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

describe("input validation", () => {
  it("rejects a caseId that is not a case identifier", async () => {
    for (const response of [await draft("not-a-case"), await list("not-a-case")]) {
      expect(response.status).toBe(400);
      const body = await response.json();
      expect(body.error).toBe("validation_failed");
      expect(body.issues[0].path).toBe("caseId");
    }
  });

  it("returns 404 for a well-formed but unknown case", async () => {
    const response = await draft("case_missing_000001");
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("case_not_found");
  });

  it("rejects an unknown field and a bad kind on the draft body", async () => {
    for (const body of [{ kind: "INITIAL_REQUEST", tone: "ANGRY" }, { kind: "THREATEN" }]) {
      const response = await draft(externalCaseId, body);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe("validation_failed");
    }
  });

  it("rejects an anonymous approval and a reasonless rejection", async () => {
    expect(externalCaseId, "database must be seeded and reconciled").not.toBe("");
    const drafted = await (await draft(externalCaseId)).json();

    expect((await approve(externalCaseId, drafted.communicationId, {})).status).toBe(400);
    expect(
      (await reject(externalCaseId, drafted.communicationId, { rejectedBy: "a.reviewer" })).status,
    ).toBe(400);

    // Nothing was sent by a malformed request.
    const row = await prisma.communication.findUnique({
      where: { id: drafted.communicationId },
    });
    expect(row?.sentAt).toBeNull();
  });
});

describe("POST /api/cases/:caseId/communications/draft", () => {
  it("drafts without an API key and demands human approval", async () => {
    const response = await draft(externalCaseId, { kind: "INITIAL_REQUEST" });
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.outcome).toBe("DRAFTED");
    expect(body.requiresHumanApproval).toBe(true);
    expect(body.caseStatus).toBe("APPROVAL_PENDING");
    // Not CONTACTED. Drafting is not contacting.
    expect(body.caseStatus).not.toBe("CONTACTED");
    expect(body.validation.code).toBe("OK");
    expect(body.draft.requiresHumanApproval).toBe(true);
    expect(body.draft.tone).toBe("PROFESSIONAL");
    // No key configured, so the deterministic composition answered.
    expect(body.meta.source).toBe("FALLBACK");
  });

  it("returns NO_EXTERNAL_COMMUNICATION for an internal-track case", async () => {
    expect(internalCaseId, "expected an internal-track case in the slice").not.toBe("");
    const body = await (await draft(internalCaseId)).json();

    expect(body.outcome).toBe("NO_EXTERNAL_COMMUNICATION");
    expect(body.communicationId).toBeNull();
    expect(body.draft).toBeNull();
    expect(body.requiresHumanApproval).toBe(false);
    expect(await prisma.communication.count({ where: { caseId: internalCaseId } })).toBe(0);
  });

  it("returns a payload small enough for a dashboard", async () => {
    const text = await (await draft(externalCaseId)).text();
    expect(text.length).toBeLessThan(4_000);
  });
});

describe("GET /api/cases/:caseId/communications", () => {
  it("lists the drafts with approval affordances", async () => {
    const body = await (await list(externalCaseId)).json();
    expect(body.caseId).toBe(externalCaseId);
    expect(body.caseStatus).toBe("APPROVAL_PENDING");
    expect(body.communications.length).toBeGreaterThan(0);

    const latest = body.communications[0];
    expect(latest.status).toBe("DRAFT");
    expect(latest.guardrailsPassed).toBe(true);
    expect(latest.canApprove).toBe(true);
    expect(latest.canReject).toBe(true);
    expect(latest.sentAt).toBeNull();
    expect(latest.approvedBy).toBeNull();
    expect(latest.deliveryMode).toBe("SIMULATED");
  });
});

describe("the approval endpoints", () => {
  it("rejection leaves the deductor uncontacted", async () => {
    const listed = await (await list(externalCaseId)).json();
    const target = listed.communications.find(
      (c: { status: string }) => c.status === "DRAFT",
    );

    const response = await reject(externalCaseId, target.id, {
      rejectedBy: "controller@nexora.example",
      reason: "Tone needs softening before this goes out.",
    });
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.communicationStatus).toBe("REJECTED");
    expect(body.caseStatus).toBe("ACTION_REQUIRED");
    expect(body.note).toContain("not contacted");

    const events = await prisma.caseEvent.findMany({ where: { caseId: externalCaseId } });
    expect(events.some((e) => e.type === "REJECTED" && e.actor === "HUMAN")).toBe(true);
    expect(events.some((e) => e.type === "SENT")).toBe(false);
  });

  it("approval is the only thing that contacts the deductor", async () => {
    // Redraft, since the previous draft was declined.
    const drafted = await (await draft(externalCaseId)).json();
    expect(drafted.caseStatus).toBe("APPROVAL_PENDING");

    const response = await approve(externalCaseId, drafted.communicationId, {
      approvedBy: "controller@nexora.example",
    });
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.communicationStatus).toBe("SENT");
    expect(body.caseStatus).toBe("AWAITING_RESPONSE");
    expect(body.approvedBy).toBe("controller@nexora.example");
    expect(body.edited).toBe(false);
    expect(body.deliveryMode).toBe("SIMULATED");
    // The endpoint says so out loud, so a demo cannot be misread.
    expect(body.note).toContain("simulated");

    const events = await prisma.caseEvent.findMany({ where: { caseId: externalCaseId } });
    expect(events.some((e) => e.type === "APPROVED" && e.actor === "HUMAN")).toBe(true);
    expect(events.some((e) => e.type === "SENT" && e.actor === "SYSTEM")).toBe(true);
  });

  it("refuses to approve twice, with 409 rather than 500", async () => {
    const listed = await (await list(externalCaseId)).json();
    const sent = listed.communications.find((c: { status: string }) => c.status === "SENT");
    expect(sent.canApprove).toBe(false);

    const response = await approve(externalCaseId, sent.id, {
      approvedBy: "controller@nexora.example",
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toBe("approval_not_permitted");
  });

  it("returns 404 for an unknown communication", async () => {
    const response = await approve(externalCaseId, "comm_does_not_exist", {
      approvedBy: "controller@nexora.example",
    });
    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe("communication_not_found");
  });

  it("never reaches RECOVERED through this workflow", async () => {
    const cases = await prisma.mismatchCase.findMany({
      where: { runId },
      select: { status: true },
    });
    expect(cases.every((c) => c.status !== "RECOVERED")).toBe(true);
  });
});
