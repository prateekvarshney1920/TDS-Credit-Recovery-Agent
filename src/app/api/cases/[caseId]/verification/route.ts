import { NextResponse } from "next/server";
import { z } from "zod";
import { formatInr } from "@/lib/format";
import { CaseNotFoundError, listVerifications } from "@/db/recovery";

export const dynamic = "force-dynamic";

const CASE_ID = z.string().regex(/^case_[a-z0-9]+_\d{6}$/, "caseId is not a case identifier");

/** The verification trail for one case, newest first. */
export async function GET(
  _request: Request,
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

  try {
    const { caseRow, verifications } = await listVerifications(id.data);

    return NextResponse.json({
      caseId: caseRow.id,
      caseStatus: caseRow.status,
      recoveryTrack: caseRow.recoveryTrack,
      amounts: {
        identifiedGap: formatInr(caseRow.recoverablePaise),
        verifiedRecovered: formatInr(caseRow.recoveredPaise),
        remaining: formatInr(caseRow.recoverablePaise - caseRow.recoveredPaise),
      },
      verifications: verifications.map((v) => ({
        id: v.id,
        verificationRunId: v.verificationRunId,
        statementVersion: v.statementVersion,
        status: v.status,
        code: v.code,
        reason: v.reason,
        previous: {
          status: v.previousStatus,
          mismatchType: v.previousMismatchType,
          rootCause: v.previousRootCause,
          expected: formatInr(v.expectedPaise),
          credited: formatInr(v.previousCreditedPaise),
        },
        revised: {
          outcome: v.newOutcome,
          matchedCreditId: v.newMatchedCreditId,
          matchLevel: v.newMatchLevel,
          confidence: Number(v.newConfidence.toFixed(4)),
          credited: formatInr(v.newCreditedPaise),
          duplicateCount: v.newDuplicateCount,
        },
        amounts: {
          verifiedRecovered: formatInr(v.verifiedRecoveredPaise),
          newlyClaimable: formatInr(v.newlyClaimablePaise),
          remaining: formatInr(v.remainingPaise),
        },
        criteria: JSON.parse(v.criteriaJson),
        evidenceSummary: v.evidenceSummary,
        actor: v.actor,
        verifiedAt: v.verifiedAt,
      })),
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
        error: "listing_failed",
        message: error instanceof Error ? error.message : "Unknown error.",
      },
      { status: 500 },
    );
  }
}
