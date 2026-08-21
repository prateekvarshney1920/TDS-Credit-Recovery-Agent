/**
 * The Investigator Agent.
 *
 * One case, one compacted evidence bundle, one structured LLM call, then
 * deterministic guardrails. No tool loop, no multi-agent orchestration, no
 * chain-of-thought, and at most one retry — and only for malformed output.
 *
 * The division of labour is the point: the deterministic engine owns every
 * financial fact and the agent owns the interpretation of them. If the agent's
 * output contradicts the engine, the output is rejected — not the engine.
 */

import type { AiCallRecord, LlmGateway, StructuredCallResult } from "@/agents/gateway";
import { resolveGateway } from "@/agents/gateway";
import {
  CASE_INCLUDE,
  buildEvidenceBundle,
  type EvidenceBundle,
} from "@/agents/investigator/bundle";
import {
  INVESTIGATOR_PROMPT_VERSION,
  INVESTIGATOR_SYSTEM_PROMPT,
  buildUserMessage,
} from "@/agents/investigator/prompt";
import {
  INVESTIGATOR_SCHEMA_VERSION,
  InvestigationResultSchema,
  type InvestigationResult,
} from "@/agents/investigator/schema";
import {
  validateInvestigation,
  type GuardrailVerdict,
} from "@/agents/investigator/guardrails";
import { assertTransition, type CaseStatus } from "@/core/state-machine";
import { prisma } from "@/db/client";

export * from "@/agents/investigator/bundle";
export * from "@/agents/investigator/guardrails";
export * from "@/agents/investigator/schema";
export { INVESTIGATOR_PROMPT_VERSION, INVESTIGATOR_SYSTEM_PROMPT, buildUserMessage };

export type InvestigationStatus = "COMPLETED" | "REVIEW_REQUIRED";

export interface InvestigationOutcome {
  investigationId: string;
  caseId: string;
  status: InvestigationStatus;
  validation: GuardrailVerdict;
  result: InvestigationResult | null;
  /** The case status after the investigation, via the state machine. */
  caseStatus: CaseStatus;
  model: string;
  source: string;
  attempts: number;
  latencyMs: number;
}

export interface InvestigateOptions {
  /** Injected in tests. Defaults to the AI_MODE-selected gateway. */
  gateway?: LlmGateway;
}

/** Pure part: bundle in, validated verdict out. No database, no side effects. */
export async function runInvestigation(
  bundle: EvidenceBundle,
  gateway: LlmGateway,
): Promise<{
  call: StructuredCallResult<InvestigationResult>;
  validation: GuardrailVerdict;
  result: InvestigationResult | null;
}> {
  const call = await gateway.call({
    agent: "INVESTIGATOR",
    caseId: bundle.caseId,
    system: INVESTIGATOR_SYSTEM_PROMPT,
    user: buildUserMessage(bundle),
    schema: InvestigationResultSchema,
    schemaName: "tds_investigation",
    promptVersion: INVESTIGATOR_PROMPT_VERSION,
  });

  if (!call.ok || !call.data) {
    return {
      call,
      validation: {
        passed: false,
        code: "OK",
        reason: call.failureReason ?? "the model produced no usable output",
        notes: [],
      },
      result: null,
    };
  }

  const validation = validateInvestigation(call.data, bundle);
  return { call, validation, result: validation.passed ? call.data : null };
}

/**
 * Investigate one persisted case: load it, build the bundle, call the agent,
 * validate, persist the investigation and record the case event.
 *
 * A rejected investigation is persisted as REVIEW_REQUIRED. It is never reported
 * as a success, and the case is routed to MANUAL_REVIEW so a person picks it up.
 */
export async function investigateCase(
  caseId: string,
  options: InvestigateOptions = {},
): Promise<InvestigationOutcome> {
  const gateway = options.gateway ?? resolveGateway();

  const row = await prisma.mismatchCase.findUnique({
    where: { id: caseId },
    include: CASE_INCLUDE,
  });
  if (!row) throw new CaseNotFoundError(caseId);

  const bundle = buildEvidenceBundle(row);
  const { call, validation, result } = await runInvestigation(bundle, gateway);

  const status: InvestigationStatus = validation.passed ? "COMPLETED" : "REVIEW_REQUIRED";

  // The state machine decides where the case goes; this module does not. An
  // internal correction needs no deductor action, so it closes out rather than
  // joining the action queue.
  const nextStatus = resolveNextCaseStatus({
    current: row.status as CaseStatus,
    investigationPassed: validation.passed,
    track: row.recoveryTrack,
  });

  const audit: AiCallRecord = {
    agent: "INVESTIGATOR",
    caseId,
    model: gateway.model,
    effort: "high",
    inputHash: call.inputHash,
    inputSummary: `${bundle.outcome} / ${bundle.rootCause ?? "unclassified"} / track ${bundle.recovery.track ?? "none"}`,
    rawOutput: call.rawOutput,
    parsedOk: call.ok,
    validationNotes: validation.passed
      ? validation.notes.join("; ") || null
      : `${validation.code}: ${validation.reason}`,
    confidence: result?.finding.confidence ?? null,
    latencyMs: Math.round(call.latencyMs),
    tokensIn: call.tokensIn,
    tokensOut: call.tokensOut,
    source: call.source,
  };

  const investigation = await prisma.$transaction(async (tx) => {
    // One investigation row per attempt, so a retry after a rejection is
    // visible rather than overwriting the record of what went wrong.
    const created = await tx.investigation.create({
      data: {
        caseId,
        provider: gateway.mode === "fake" ? "fake" : "anthropic",
        model: gateway.model,
        promptVersion: INVESTIGATOR_PROMPT_VERSION,
        schemaVersion: INVESTIGATOR_SCHEMA_VERSION,
        status,
        validationCode: validation.code,
        validationReason: validation.reason,
        validationNotes: validation.notes.length > 0 ? JSON.stringify(validation.notes) : null,
        resultJson: result ? JSON.stringify(result) : null,
        confidence: result?.finding.confidence ?? null,
        rootCause: result?.finding.rootCause ?? null,
        recommendedAction: result?.recovery.recommendedAction ?? null,
        source: call.source,
        attempts: call.attempts,
        latencyMs: Math.round(call.latencyMs),
        tokensIn: call.tokensIn,
        tokensOut: call.tokensOut,
      },
    });

    await tx.aiCall.create({ data: audit });

    await tx.caseEvent.create({
      data: {
        caseId,
        actor: "AI",
        type: "INVESTIGATED",
        summary: validation.passed
          ? `Investigation completed: ${result?.finding.rootCause}, recommends ${result?.recovery.recommendedAction}`
          : `Investigation requires review: ${validation.reason}`,
        payloadJson: JSON.stringify({
          investigationId: created.id,
          status,
          validationCode: validation.code,
          model: gateway.model,
          source: call.source,
        }),
      },
    });

    if (nextStatus !== row.status) {
      await tx.mismatchCase.update({
        where: { id: caseId },
        data: { status: nextStatus },
      });
      await tx.caseEvent.create({
        data: {
          caseId,
          actor: "SYSTEM",
          type: "STATE_CHANGED",
          summary: `${row.status} -> ${nextStatus}`,
        },
      });
    }

    return created;
  });

  return {
    investigationId: investigation.id,
    caseId,
    status,
    validation,
    result,
    caseStatus: nextStatus,
    model: gateway.model,
    source: call.source,
    attempts: call.attempts,
    latencyMs: Math.round(call.latencyMs),
  };
}

/**
 * Where a case goes after being investigated. Every hop is asserted against the
 * state machine, so an illegal move throws rather than being written.
 *
 * Nothing here can reach RECOVERED — that remains reachable only from
 * VERIFICATION_PENDING, and only for the SYSTEM actor.
 */
export function resolveNextCaseStatus(input: {
  current: CaseStatus;
  investigationPassed: boolean;
  track: string | null;
}): CaseStatus {
  const { current, investigationPassed, track } = input;

  if (current !== "DETECTED" && current !== "INVESTIGATING") return current;

  const target: CaseStatus = !investigationPassed
    ? "MANUAL_REVIEW"
    : track === "DEDUCTOR_RECOVERY"
      ? "ACTION_REQUIRED"
      : "NO_ACTION_NEEDED";

  // DETECTED cannot jump straight to ACTION_REQUIRED; it goes via INVESTIGATING.
  let status: CaseStatus = current;
  if (status === "DETECTED" && target === "ACTION_REQUIRED") {
    status = assertTransition(status, "INVESTIGATING", "SYSTEM");
  }
  return assertTransition(status, target, "SYSTEM");
}

export class CaseNotFoundError extends Error {
  constructor(caseId: string) {
    super(`No case with id ${caseId}`);
    this.name = "CaseNotFoundError";
  }
}
