/**
 * The Communication Agent, and the human approval workflow around it.
 *
 * The boundary that matters here is not AI vs deterministic — it is **AI vs
 * human**. The agent may draft. Only an explicit human action moves a case to
 * CONTACTED, and only that action marks anything as sent. There is no code path
 * from a generated draft to a contacted deductor.
 *
 * Runs entirely without a live model: the gateway is whatever AI_MODE selects,
 * and a deterministic responder stands in for the provider.
 */

import { resolveGateway, type LlmGateway } from "@/agents/gateway";
import { APP } from "@/config/app";
import {
  CASE_INCLUDE,
  buildCommunicationBrief,
  type CommunicationBrief,
} from "@/agents/communicator/brief";
import { deterministicDraft } from "@/agents/communicator/fixtures";
import {
  COMMUNICATOR_PROMPT_VERSION,
  COMMUNICATOR_SYSTEM_PROMPT,
  buildCommunicationMessage,
} from "@/agents/communicator/prompt";
import {
  COMMUNICATION_TYPE_BY_ACTION,
  COMMUNICATOR_SCHEMA_VERSION,
  CommunicationDraftSchema,
  type CommunicationDraft,
} from "@/agents/communicator/schema";
import {
  validateCommunication,
  type CommunicationVerdict,
} from "@/agents/communicator/guardrails";
import type { InvestigationResult } from "@/agents/investigator";
import { assertTransition, type CaseStatus } from "@/core/state-machine";
import { prisma } from "@/db/client";

export * from "@/agents/communicator/brief";
export * from "@/agents/communicator/guardrails";
export * from "@/agents/communicator/schema";
export {
  COMMUNICATOR_PROMPT_VERSION,
  COMMUNICATOR_SYSTEM_PROMPT,
  buildCommunicationMessage,
};
export { deterministicDraft };

export type DraftOutcomeKind =
  | "DRAFTED"
  | "NO_EXTERNAL_COMMUNICATION"
  | "REVIEW_REQUIRED";

export interface DraftOutcome {
  kind: DraftOutcomeKind;
  caseId: string;
  /** Null for NO_EXTERNAL_COMMUNICATION — nothing is persisted in that case. */
  communicationId: string | null;
  draft: CommunicationDraft | null;
  validation: CommunicationVerdict;
  caseStatus: CaseStatus;
  /** Why no letter exists, for the two non-drafted outcomes. */
  reason: string;
  model: string;
  source: string;
  attempts: number;
}

export class CaseNotFoundError extends Error {
  constructor(caseId: string) {
    super(`No case with id ${caseId}`);
    this.name = "CaseNotFoundError";
  }
}

export class CommunicationNotFoundError extends Error {
  constructor(id: string) {
    super(`No communication with id ${id}`);
    this.name = "CommunicationNotFoundError";
  }
}

export class ApprovalNotPermittedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApprovalNotPermittedError";
  }
}

const SENDER = { organisation: APP.entity.name, pan: APP.entity.pan };

/** Pure part: brief in, validated draft out. No database, no side effects. */
export async function runCommunicationDraft(
  brief: CommunicationBrief,
  gateway: LlmGateway,
): Promise<{
  draft: CommunicationDraft | null;
  validation: CommunicationVerdict;
  source: string;
  attempts: number;
  model: string;
  rawOutput: string;
  inputHash: string;
}> {
  const call = await gateway.call({
    agent: "COMMUNICATOR",
    caseId: brief.caseId,
    system: COMMUNICATOR_SYSTEM_PROMPT,
    user: buildCommunicationMessage(brief),
    schema: CommunicationDraftSchema,
    schemaName: "tds_communication_draft",
    promptVersion: COMMUNICATOR_PROMPT_VERSION,
  });

  if (!call.ok || !call.data) {
    return {
      draft: null,
      validation: {
        passed: false,
        code: "OK",
        reason: call.failureReason ?? "the model produced no usable draft",
        notes: [],
      },
      source: call.source,
      attempts: call.attempts,
      model: call.model,
      rawOutput: call.rawOutput,
      inputHash: call.inputHash,
    };
  }

  const validation = validateCommunication(call.data, brief);
  return {
    draft: validation.passed ? call.data : null,
    validation,
    source: call.source,
    attempts: call.attempts,
    model: call.model,
    rawOutput: call.rawOutput,
    inputHash: call.inputHash,
  };
}

export interface DraftOptions {
  gateway?: LlmGateway;
  /** Defaults to INITIAL_REQUEST. Follow-ups are Phase 7. */
  kind?: "INITIAL_REQUEST" | "FOLLOWUP_1" | "FOLLOWUP_2" | "ESCALATION" | "CONFIRMATION";
}

/**
 * Draft a communication for one case.
 *
 * Internal-track cases short-circuit *before* any model call: there is no letter
 * to write, so asking for one and hoping the guardrails catch it would be both
 * wasteful and less safe than not asking.
 */
export async function draftCommunication(
  caseId: string,
  options: DraftOptions = {},
): Promise<DraftOutcome> {
  const gateway = options.gateway ?? resolveGateway();
  const kind = options.kind ?? "INITIAL_REQUEST";

  const row = await prisma.mismatchCase.findUnique({
    where: { id: caseId },
    include: CASE_INCLUDE,
  });
  if (!row) throw new CaseNotFoundError(caseId);

  const currentStatus = row.status as CaseStatus;

  // ── No external communication for internal work ─────────────────────────
  if (row.recoveryTrack !== "DEDUCTOR_RECOVERY") {
    const reason = `case is on the ${row.recoveryTrack ?? "unassigned"} track, so there is nothing to ask a deductor for`;
    await prisma.caseEvent.create({
      data: {
        caseId,
        actor: "SYSTEM",
        type: "STATE_CHANGED",
        summary: `No external communication: ${reason}`,
      },
    });
    return {
      kind: "NO_EXTERNAL_COMMUNICATION",
      caseId,
      communicationId: null,
      draft: null,
      validation: { passed: false, code: "ACTION_NOT_EXTERNALLY_ACTIONABLE", reason, notes: [] },
      caseStatus: currentStatus,
      reason,
      model: gateway.model,
      source: "FALLBACK",
      attempts: 0,
    };
  }

  const investigation = await latestAcceptedInvestigation(caseId);
  const brief = buildCommunicationBrief({
    row,
    investigation,
    kind,
    sender: SENDER,
  });

  let result = await runCommunicationDraft(brief, gateway);
  let generatedBy: "AI" | "TEMPLATE_FALLBACK" = "AI";

  // The gateway could not produce a usable draft — no key, an empty cache, or a
  // refusal. Fall back to the deterministic composition rather than leaving the
  // case unactionable. The fallback is held to exactly the same guardrails, so
  // this widens availability without weakening safety.
  if (!result.draft) {
    const fallback = deterministicDraft(brief);
    if (fallback) {
      const validation = validateCommunication(fallback, brief);
      if (validation.passed) {
        generatedBy = "TEMPLATE_FALLBACK";
        result = {
          ...result,
          draft: fallback,
          validation,
          source: "FALLBACK",
          rawOutput: JSON.stringify(fallback),
        };
      }
    }
  }

  const templateId =
    COMMUNICATION_TYPE_BY_ACTION[brief.requestedAction] ?? "INTERNAL_CORRECTION";

  // A refused draft is still persisted, as REVIEW_REQUIRED. It is never shown as
  // ready for approval, and the approval endpoint refuses it.
  const communication = await prisma.communication.create({
    data: {
      caseId,
      kind,
      templateId,
      subject: result.draft?.subject ?? `[review required] ${brief.requestedAction}`,
      bodyMarkdown: result.draft?.body ?? "",
      requestedAction: result.draft?.requestedAction ?? brief.requestedAction,
      factFencePassed: result.validation.passed,
      generatedBy,
      validationCode: result.validation.code,
      validationReason: result.validation.reason,
      model: result.model,
      promptVersion: COMMUNICATOR_PROMPT_VERSION,
      schemaVersion: COMMUNICATOR_SCHEMA_VERSION,
      source: result.source,
      status: result.validation.passed ? "DRAFT" : "REVIEW_REQUIRED",
      deliveryMode: "SIMULATED",
    },
  });

  await prisma.aiCall.create({
    data: {
      agent: "COMMUNICATOR",
      caseId,
      model: result.model,
      effort: "medium",
      inputHash: result.inputHash,
      inputSummary: `${brief.requestedAction} for ${brief.recipient.organisation}`,
      rawOutput: result.rawOutput,
      parsedOk: result.draft !== null,
      validationNotes: result.validation.passed
        ? result.validation.notes.join("; ") || null
        : `${result.validation.code}: ${result.validation.reason}`,
      confidence: null,
      latencyMs: 0,
      tokensIn: 0,
      tokensOut: 0,
      source: result.source as "LIVE" | "CACHE" | "FALLBACK",
    },
  });

  // A valid draft asks for approval. A refused one parks for review.
  const nextStatus = resolveDraftCaseStatus(currentStatus, result.validation.passed);

  await prisma.caseEvent.create({
    data: {
      caseId,
      actor: "AI",
      type: result.validation.passed ? "DRAFTED" : "STATE_CHANGED",
      summary: result.validation.passed
        ? `Communication drafted: ${result.draft?.requestedAction}, awaiting human approval`
        : `Communication requires review: ${result.validation.reason}`,
      payloadJson: JSON.stringify({
        communicationId: communication.id,
        validationCode: result.validation.code,
        model: result.model,
        source: result.source,
      }),
    },
  });

  if (nextStatus !== currentStatus) {
    await prisma.mismatchCase.update({ where: { id: caseId }, data: { status: nextStatus } });
    await prisma.caseEvent.create({
      data: {
        caseId,
        actor: "SYSTEM",
        type: result.validation.passed ? "APPROVED" : "STATE_CHANGED",
        summary:
          result.validation.passed
            ? `${currentStatus} -> ${nextStatus}: approval requested`
            : `${currentStatus} -> ${nextStatus}`,
      },
    });
  }

  return {
    kind: result.validation.passed ? "DRAFTED" : "REVIEW_REQUIRED",
    caseId,
    communicationId: communication.id,
    draft: result.draft,
    validation: result.validation,
    caseStatus: nextStatus,
    reason: result.validation.reason,
    model: result.model,
    source: result.source,
    attempts: result.attempts,
  };
}

/** APPROVAL_PENDING on success; MANUAL_REVIEW when the draft was refused. */
export function resolveDraftCaseStatus(
  current: CaseStatus,
  draftAccepted: boolean,
): CaseStatus {
  if (current !== "ACTION_REQUIRED") return current;
  return assertTransition(
    current,
    draftAccepted ? "APPROVAL_PENDING" : "MANUAL_REVIEW",
    "SYSTEM",
  );
}

// ─── Human approval ─────────────────────────────────────────────────────────

export interface ApprovalOutcome {
  caseId: string;
  communicationId: string;
  status: "SENT";
  caseStatus: CaseStatus;
  approvedBy: string;
  approvedAt: Date;
  deliveryMode: "SIMULATED";
  /** True when the approver replaced the drafted body. */
  edited: boolean;
}

/**
 * The only path to CONTACTED.
 *
 * Requires a human identity, a draft that passed the guardrails, and a case in
 * APPROVAL_PENDING. The transition is asserted against the state machine with
 * actor HUMAN, so nothing here can reach RECOVERED either.
 */
export async function approveCommunication(input: {
  caseId: string;
  communicationId: string;
  approvedBy: string;
  /** A human's replacement body. Approving as written leaves this undefined. */
  editedBody?: string;
  /** Injected in tests so the timestamp is deterministic. */
  now?: Date;
}): Promise<ApprovalOutcome> {
  const { caseId, communicationId, approvedBy } = input;
  if (approvedBy.trim().length === 0) {
    throw new ApprovalNotPermittedError("an approver identity is required");
  }

  const communication = await prisma.communication.findUnique({
    where: { id: communicationId },
    include: { case: true },
  });
  if (!communication || communication.caseId !== caseId) {
    throw new CommunicationNotFoundError(communicationId);
  }

  if (communication.status !== "DRAFT") {
    throw new ApprovalNotPermittedError(
      `communication is ${communication.status}; only a DRAFT can be approved`,
    );
  }
  if (!communication.factFencePassed) {
    throw new ApprovalNotPermittedError(
      "the draft did not pass its guardrails and cannot be approved",
    );
  }

  const currentStatus = communication.case.status as CaseStatus;
  if (currentStatus !== "APPROVAL_PENDING") {
    throw new ApprovalNotPermittedError(
      `case is ${currentStatus}; approval requires APPROVAL_PENDING`,
    );
  }

  // Asserted, not assumed. An illegal edge throws before anything is written.
  const contacted = assertTransition(currentStatus, "CONTACTED", "HUMAN");
  const awaiting = assertTransition(contacted, "AWAITING_RESPONSE", "SYSTEM");
  const approvedAt = input.now ?? new Date();
  const edited = typeof input.editedBody === "string" && input.editedBody.trim().length > 0;

  await prisma.$transaction(async (tx) => {
    await tx.communication.update({
      where: { id: communicationId },
      data: {
        status: "SENT",
        editedBody: edited ? (input.editedBody as string) : null,
        approvedBy,
        approvedAt,
        sentAt: approvedAt,
        deliveryMode: "SIMULATED",
      },
    });

    await tx.caseEvent.create({
      data: {
        caseId,
        ts: approvedAt,
        actor: "HUMAN",
        type: "APPROVED",
        summary: `Communication approved by ${approvedBy}${edited ? " with edits" : ""}`,
        payloadJson: JSON.stringify({ communicationId, edited }),
      },
    });

    // Simulated delivery, and only now — after a human said yes.
    await tx.caseEvent.create({
      data: {
        caseId,
        ts: approvedAt,
        actor: "SYSTEM",
        type: "SENT",
        summary: `Deductor contacted (delivery simulated — no email was sent)`,
        payloadJson: JSON.stringify({ communicationId, deliveryMode: "SIMULATED" }),
      },
    });

    await tx.mismatchCase.update({ where: { id: caseId }, data: { status: awaiting } });
    await tx.caseEvent.create({
      data: {
        caseId,
        ts: approvedAt,
        actor: "SYSTEM",
        type: "STATE_CHANGED",
        summary: `${currentStatus} -> ${contacted} -> ${awaiting}`,
      },
    });
  });

  return {
    caseId,
    communicationId,
    status: "SENT",
    caseStatus: awaiting,
    approvedBy,
    approvedAt,
    deliveryMode: "SIMULATED",
    edited,
  };
}

export interface RejectionOutcome {
  caseId: string;
  communicationId: string;
  status: "REJECTED";
  caseStatus: CaseStatus;
  rejectedBy: string;
  reason: string;
}

/**
 * Decline a draft. Nothing is sent, and the case returns to ACTION_REQUIRED so a
 * fresh draft can be produced.
 */
export async function rejectCommunication(input: {
  caseId: string;
  communicationId: string;
  rejectedBy: string;
  reason: string;
  now?: Date;
}): Promise<RejectionOutcome> {
  const { caseId, communicationId, rejectedBy, reason } = input;
  if (rejectedBy.trim().length === 0) {
    throw new ApprovalNotPermittedError("a reviewer identity is required");
  }
  if (reason.trim().length < 3) {
    throw new ApprovalNotPermittedError("a rejection reason is required");
  }

  const communication = await prisma.communication.findUnique({
    where: { id: communicationId },
    include: { case: true },
  });
  if (!communication || communication.caseId !== caseId) {
    throw new CommunicationNotFoundError(communicationId);
  }
  if (communication.status === "SENT") {
    throw new ApprovalNotPermittedError("this communication has already been sent");
  }

  const currentStatus = communication.case.status as CaseStatus;
  const rejectedAt = input.now ?? new Date();

  // Back to ACTION_REQUIRED when the case was awaiting approval; otherwise the
  // case stays where it is. Either way the deductor is not contacted.
  const nextStatus =
    currentStatus === "APPROVAL_PENDING"
      ? assertTransition(currentStatus, "ACTION_REQUIRED", "HUMAN")
      : currentStatus;

  await prisma.$transaction(async (tx) => {
    await tx.communication.update({
      where: { id: communicationId },
      data: {
        status: "REJECTED",
        rejectedBy,
        rejectedAt,
        rejectionReason: reason,
      },
    });

    await tx.caseEvent.create({
      data: {
        caseId,
        ts: rejectedAt,
        actor: "HUMAN",
        type: "REJECTED",
        summary: `Communication rejected by ${rejectedBy}: ${reason}`,
        payloadJson: JSON.stringify({ communicationId }),
      },
    });

    if (nextStatus !== currentStatus) {
      await tx.mismatchCase.update({ where: { id: caseId }, data: { status: nextStatus } });
      await tx.caseEvent.create({
        data: {
          caseId,
          ts: rejectedAt,
          actor: "SYSTEM",
          type: "STATE_CHANGED",
          summary: `${currentStatus} -> ${nextStatus}`,
        },
      });
    }
  });

  return {
    caseId,
    communicationId,
    status: "REJECTED",
    caseStatus: nextStatus,
    rejectedBy,
    reason,
  };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/** The most recent accepted investigation for a case, if any. */
export async function latestAcceptedInvestigation(
  caseId: string,
): Promise<InvestigationResult | null> {
  const row = await prisma.investigation.findFirst({
    where: { caseId, status: "COMPLETED", resultJson: { not: null } },
    orderBy: { createdAt: "desc" },
  });
  if (!row?.resultJson) return null;
  try {
    return JSON.parse(row.resultJson) as InvestigationResult;
  } catch {
    return null;
  }
}

/**
 * A gateway that replays the deterministic drafts. This is what makes Phase 5
 * work with no API: it satisfies the same `LlmGateway` interface the live
 * provider does, so the production code path is unchanged.
 */
export function deterministicCommunicationResponder(brief: CommunicationBrief) {
  return () => deterministicDraft(brief);
}
