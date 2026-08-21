import { NextResponse } from "next/server";
import { z } from "zod";
import { formatInr } from "@/lib/format";
import {
  CaseNotFoundError,
  VerificationNotPermittedError,
  verifyCase,
} from "@/db/recovery";

export const dynamic = "force-dynamic";
/** A full re-reconciliation. Fast locally, but not instant. */
export const maxDuration = 120;

const CASE_ID = z.string().regex(/^case_[a-z0-9]+_\d{6}$/, "caseId is not a case identifier");

const BodySchema = z
  .object({
    /** 1 = the original statement, 2 = the revised one. */
    statementVersion: z.number().int().min(1).max(2).default(2),
  })
  .strict();

/**
 * Verifies a case by re-running the Phase 2 reconciliation engine over the
 * chosen statement version.
 *
 * This is the only endpoint that can produce RECOVERED, and it cannot do so by
 * being asked: the status comes from the engine's verdict on the revised data.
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
    const outcome = await verifyCase({
      caseId: id.data,
      statementVersion: body.data.statementVersion,
    });

    return NextResponse.json({
      caseId: outcome.caseId,
      verificationId: outcome.verificationId,
      verificationRunId: outcome.verificationRunId,
      statementVersion: outcome.statementVersion,
      verificationStatus: outcome.status,
      code: outcome.code,
      reason: outcome.reason,
      caseStatus: outcome.caseStatus,
      recovered: outcome.status === "VERIFIED_RECOVERED",
      previous: {
        status: outcome.previous.status,
        mismatchType: outcome.previous.mismatchType,
        expected: formatInr(outcome.previous.expectedPaise),
        credited: formatInr(outcome.previous.creditedPaise),
      },
      revised: outcome.revised
        ? {
            outcome: outcome.revised.outcome,
            matchedCreditId: outcome.revised.matchedCreditId,
            matchLevel: outcome.revised.matchLevel,
            confidence: Number(outcome.revised.confidence.toFixed(4)),
            credited: formatInr(outcome.revised.creditedPaise),
            statementVersion: outcome.revised.matchedCreditVersion,
          }
        : null,
      amounts: {
        /** Identified, not recovered. The distinction is the whole point. */
        identifiedGap: formatInr(outcome.amounts.identifiedGapPaise),
        verifiedRecovered: formatInr(outcome.amounts.verifiedRecoveredPaise),
        remaining: formatInr(outcome.amounts.remainingPaise),
        identifiedGapPaise: outcome.amounts.identifiedGapPaise.toString(),
        verifiedRecoveredPaise: outcome.amounts.verifiedRecoveredPaise.toString(),
        remainingPaise: outcome.amounts.remainingPaise.toString(),
      },
      criteria: outcome.criteria,
      evidenceSummary: outcome.evidenceSummary,
      idempotent: outcome.idempotent,
      durationMs: outcome.durationMs,
      note: "Recovery is derived from re-reconciliation. No AI is involved in this decision.",
    });
  } catch (error) {
    if (error instanceof CaseNotFoundError) {
      return NextResponse.json(
        { error: "case_not_found", message: error.message },
        { status: 404 },
      );
    }
    if (error instanceof VerificationNotPermittedError) {
      return NextResponse.json(
        { error: "verification_not_permitted", message: error.message },
        { status: 409 },
      );
    }
    return NextResponse.json(
      {
        error: "verification_failed",
        message: error instanceof Error ? error.message : "Unknown error.",
      },
      { status: 500 },
    );
  }
}
