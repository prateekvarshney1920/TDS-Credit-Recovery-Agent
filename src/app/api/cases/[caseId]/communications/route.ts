import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/db/client";

export const dynamic = "force-dynamic";

const CASE_ID = z.string().regex(/^case_[a-z0-9]+_\d{6}$/, "caseId is not a case identifier");

/** Everything a case-detail screen needs to render the communication panel. */
export async function GET(
  _request: Request,
  context: { params: Promise<{ caseId: string }> },
) {
  const { caseId } = await context.params;
  const id = CASE_ID.safeParse(caseId);
  if (!id.success) {
    return NextResponse.json(
      { error: "validation_failed", issues: [{ path: "caseId", message: id.error.issues[0]?.message }] },
      { status: 400 },
    );
  }

  const row = await prisma.mismatchCase.findUnique({
    where: { id: id.data },
    select: { id: true, status: true, recoveryTrack: true, recommendedAction: true },
  });
  if (!row) {
    return NextResponse.json({ error: "case_not_found", message: `No case with id ${id.data}` }, { status: 404 });
  }

  const comms = await prisma.communication.findMany({
    where: { caseId: id.data },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({
    caseId: row.id,
    caseStatus: row.status,
    recoveryTrack: row.recoveryTrack,
    recommendedAction: row.recommendedAction,
    communications: comms.map((c) => ({
      id: c.id,
      kind: c.kind,
      type: c.templateId,
      subject: c.subject,
      body: c.editedBody ?? c.bodyMarkdown,
      edited: c.editedBody !== null,
      requestedAction: c.requestedAction,
      status: c.status,
      generatedBy: c.generatedBy,
      guardrailsPassed: c.factFencePassed,
      validation: { code: c.validationCode, reason: c.validationReason },
      /** Only a DRAFT that passed its guardrails can be approved. */
      canApprove: c.status === "DRAFT" && c.factFencePassed && row.status === "APPROVAL_PENDING",
      canReject: c.status === "DRAFT" || c.status === "REVIEW_REQUIRED",
      approvedBy: c.approvedBy,
      approvedAt: c.approvedAt,
      rejectedBy: c.rejectedBy,
      rejectedAt: c.rejectedAt,
      rejectionReason: c.rejectionReason,
      deliveryMode: c.deliveryMode,
      sentAt: c.sentAt,
      createdAt: c.createdAt,
    })),
  });
}
