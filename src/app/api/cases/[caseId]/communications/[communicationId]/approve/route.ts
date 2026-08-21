import { NextResponse } from "next/server";
import { z } from "zod";
import {
  ApprovalNotPermittedError,
  CommunicationNotFoundError,
  approveCommunication,
} from "@/agents/communicator";

export const dynamic = "force-dynamic";

const ParamsSchema = z.object({
  caseId: z.string().regex(/^case_[a-z0-9]+_\d{6}$/, "caseId is not a case identifier"),
  communicationId: z.string().min(8, "communicationId is required"),
});

const BodySchema = z
  .object({
    /** Who is approving. Recorded on the case, so it cannot be anonymous. */
    approvedBy: z.string().min(2, "approvedBy is required").max(120),
    /** Optional human rewrite. No editor here — a replacement body is enough. */
    editedBody: z.string().min(50).max(4000).optional(),
  })
  .strict();

/**
 * The only route that can contact a deductor, and it requires a named human.
 * Delivery is simulated: nothing is emailed anywhere.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ caseId: string; communicationId: string }> },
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
    const outcome = await approveCommunication({
      caseId: params.data.caseId,
      communicationId: params.data.communicationId,
      approvedBy: body.data.approvedBy,
      editedBody: body.data.editedBody,
    });

    return NextResponse.json({
      caseId: outcome.caseId,
      communicationId: outcome.communicationId,
      communicationStatus: outcome.status,
      caseStatus: outcome.caseStatus,
      approvedBy: outcome.approvedBy,
      approvedAt: outcome.approvedAt,
      edited: outcome.edited,
      deliveryMode: outcome.deliveryMode,
      note: "Delivery is simulated. No email was sent.",
    });
  } catch (error) {
    if (error instanceof CommunicationNotFoundError) {
      return NextResponse.json(
        { error: "communication_not_found", message: error.message },
        { status: 404 },
      );
    }
    if (error instanceof ApprovalNotPermittedError) {
      // 409: the request is well-formed, the workflow state forbids it.
      return NextResponse.json(
        { error: "approval_not_permitted", message: error.message },
        { status: 409 },
      );
    }
    return NextResponse.json(
      {
        error: "approval_failed",
        message: error instanceof Error ? error.message : "Unknown error.",
      },
      { status: 500 },
    );
  }
}
