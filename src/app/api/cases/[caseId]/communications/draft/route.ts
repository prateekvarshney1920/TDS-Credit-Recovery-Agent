import { NextResponse } from "next/server";
import { z } from "zod";
import { CaseNotFoundError, draftCommunication } from "@/agents/communicator";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const CASE_ID = z
  .string()
  .regex(/^case_[a-z0-9]+_\d{6}$/, "caseId is not a case identifier");

const BodySchema = z
  .object({
    kind: z
      .enum(["INITIAL_REQUEST", "FOLLOWUP_1", "FOLLOWUP_2", "ESCALATION", "CONFIRMATION"])
      .default("INITIAL_REQUEST"),
  })
  .strict();

export async function POST(
  request: Request,
  context: { params: Promise<{ caseId: string }> },
) {
  const { caseId } = await context.params;
  const id = CASE_ID.safeParse(caseId);
  if (!id.success) {
    return NextResponse.json(
      {
        error: "validation_failed",
        issues: [{ path: "caseId", message: id.error.issues[0]?.message }],
      },
      { status: 400 },
    );
  }

  let raw: unknown = {};
  try {
    const text = await request.text();
    raw = text.trim().length === 0 ? {} : JSON.parse(text);
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "Request body is not valid JSON." },
      { status: 400 },
    );
  }

  const body = BodySchema.safeParse(raw);
  if (!body.success) {
    return NextResponse.json(
      {
        error: "validation_failed",
        issues: body.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 },
    );
  }

  try {
    const outcome = await draftCommunication(id.data, { kind: body.data.kind });
    return NextResponse.json({
      caseId: outcome.caseId,
      outcome: outcome.kind,
      communicationId: outcome.communicationId,
      caseStatus: outcome.caseStatus,
      /** A draft is never self-approving; the UI must render an approval control. */
      requiresHumanApproval: outcome.kind === "DRAFTED",
      draft: outcome.draft,
      validation: {
        code: outcome.validation.code,
        reason: outcome.validation.reason,
        notes: outcome.validation.notes,
      },
      meta: {
        model: outcome.model,
        source: outcome.source,
        attempts: outcome.attempts,
      },
    });
  } catch (error) {
    if (error instanceof CaseNotFoundError) {
      return NextResponse.json(
        { error: "case_not_found", message: error.message },
        { status: 404 },
      );
    }
    return NextResponse.json(
      {
        error: "draft_failed",
        message: error instanceof Error ? error.message : "Unknown error.",
      },
      { status: 500 },
    );
  }
}
