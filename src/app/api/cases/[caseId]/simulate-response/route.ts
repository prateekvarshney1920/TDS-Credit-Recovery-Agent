import { NextResponse } from "next/server";
import { z } from "zod";
import { DEDUCTOR_RESPONSE_TYPES } from "@/core/domain";
import {
  CaseNotFoundError,
  ResponseNotPermittedError,
  simulateDeductorResponse,
} from "@/db/recovery";

export const dynamic = "force-dynamic";

const CASE_ID = z.string().regex(/^case_[a-z0-9]+_\d{6}$/, "caseId is not a case identifier");

const BodySchema = z
  .object({
    responseType: z.enum(DEDUCTOR_RESPONSE_TYPES),
    /** Optional free text for the timeline. Never parsed for meaning. */
    note: z.string().max(400).optional(),
  })
  .strict();

/**
 * Records a simulated deductor reply.
 *
 * A reply advances the workflow and moves no money. `CORRECTION_FILED` reaches
 * CORRECTION_EXPECTED — not RECOVERED — because a promise to file is not a
 * filing. Only `POST /verify` can prove recovery.
 */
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
    const outcome = await simulateDeductorResponse({
      caseId: id.data,
      responseType: body.data.responseType,
      note: body.data.note,
    });

    return NextResponse.json({
      caseId: outcome.caseId,
      responseType: outcome.responseType,
      previousStatus: outcome.previousStatus,
      caseStatus: outcome.caseStatus,
      recovered: outcome.recovered,
      nextStep: outcome.nextStep,
      note: "Simulated reply. Nothing is recovered until re-reconciliation proves it.",
    });
  } catch (error) {
    if (error instanceof CaseNotFoundError) {
      return NextResponse.json(
        { error: "case_not_found", message: error.message },
        { status: 404 },
      );
    }
    if (error instanceof ResponseNotPermittedError) {
      return NextResponse.json(
        { error: "response_not_permitted", message: error.message },
        { status: 409 },
      );
    }
    return NextResponse.json(
      {
        error: "simulation_failed",
        message: error instanceof Error ? error.message : "Unknown error.",
      },
      { status: 500 },
    );
  }
}
