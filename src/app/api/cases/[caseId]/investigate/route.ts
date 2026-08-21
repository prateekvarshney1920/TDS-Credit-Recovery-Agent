import { NextResponse } from "next/server";
import { z } from "zod";
import { CaseNotFoundError, investigateCase } from "@/agents/investigator";

export const dynamic = "force-dynamic";
/** One structured call to a reasoning model, plus a small transaction. */
export const maxDuration = 120;

const ParamsSchema = z.object({
  caseId: z.string().regex(/^case_[a-z0-9]+_\d{6}$/, "caseId is not a case identifier"),
});

export async function POST(
  _request: Request,
  context: { params: Promise<{ caseId: string }> },
) {
  const params = ParamsSchema.safeParse(await context.params);
  if (!params.success) {
    return NextResponse.json(
      {
        error: "validation_failed",
        issues: params.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 },
    );
  }

  try {
    const outcome = await investigateCase(params.data.caseId);

    // A rejected investigation is reported as such. 200 with an honest
    // REVIEW_REQUIRED beats a 500 — the request worked, the output did not pass.
    return NextResponse.json({
      caseId: outcome.caseId,
      investigationId: outcome.investigationId,
      status: outcome.status,
      caseStatus: outcome.caseStatus,
      validation: {
        code: outcome.validation.code,
        reason: outcome.validation.reason,
        notes: outcome.validation.notes,
      },
      finding: outcome.result?.finding ?? null,
      evidence: outcome.result?.evidence ?? null,
      recovery: outcome.result?.recovery ?? null,
      communication: outcome.result?.communication ?? null,
      uncertainty: outcome.result?.uncertainty ?? null,
      meta: {
        model: outcome.model,
        source: outcome.source,
        attempts: outcome.attempts,
        latencyMs: outcome.latencyMs,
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
        error: "investigation_failed",
        message: error instanceof Error ? error.message : "Unknown error.",
      },
      { status: 500 },
    );
  }
}
