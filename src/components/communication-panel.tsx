import { Mail, ShieldCheck, ShieldAlert } from "lucide-react";
import { CommunicationActions } from "@/components/case-actions";
import { Chip } from "@/components/ui/chip";
import { Field, PanelBody, PanelState } from "@/components/ui/panel";
import type { CommunicationView } from "@/db/views";
import { actionLabel } from "@/lib/labels";

const COMM_STATUS: Record<string, { label: string; tone: "neutral" | "info" | "warning" | "attention" | "success" }> = {
  DRAFT: { label: "Draft — awaiting approval", tone: "warning" },
  SENT: { label: "Sent", tone: "success" },
  APPROVED: { label: "Approved", tone: "success" },
  REJECTED: { label: "Rejected", tone: "attention" },
  REVIEW_REQUIRED: { label: "Requires revision", tone: "attention" },
};

/**
 * The correction request.
 *
 * Rendered as the letter it is, not as a form. The approval controls come from
 * the backend's own `canApprove` / `canReject` — the UI never offers an action
 * the workflow forbids, and the simulated-delivery notice is never hidden.
 */
export function CommunicationPanel({
  caseId,
  communications,
  approver,
  draftAction,
  onRecoveryTrack = true,
}: {
  caseId: string;
  communications: CommunicationView[];
  approver: string;
  draftAction?: React.ReactNode;
  /** False for an internal correction: there is nobody to write to. */
  onRecoveryTrack?: boolean;
}) {
  if (communications.length === 0) {
    return onRecoveryTrack ? (
      <PanelState
        title="No correction request drafted yet"
        detail="Drafting produces a letter for a human to approve. Nothing is sent by drafting it."
        action={draftAction}
      />
    ) : (
      <PanelState
        title="No external communication for this case"
        detail="The correction belongs in our own books, so there is no deductor to ask. No letter is drafted, and none can be sent."
      />
    );
  }

  const [latest, ...history] = communications;
  const status = COMM_STATUS[latest.status] ?? { label: latest.status, tone: "neutral" as const };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-4 py-2">
        <Mail className="size-3.5 text-muted-foreground" aria-hidden />
        <Chip tone={status.tone} dot>
          {status.label}
        </Chip>
        {latest.guardrailsPassed ? (
          <Chip tone="success">
            <ShieldCheck className="size-3" aria-hidden />
            Guardrails passed
          </Chip>
        ) : (
          <Chip tone="attention">
            <ShieldAlert className="size-3" aria-hidden />
            {latest.validationCode ?? "Guardrails failed"}
          </Chip>
        )}
        <Chip>{latest.generatedBy === "AI" ? "AI drafted" : "Template drafted"}</Chip>
        {latest.edited ? <Chip tone="info">Edited by reviewer</Chip> : null}
        <span className="ml-auto text-[11px] text-muted-foreground">
          Delivery simulated — no email sent.
        </span>
      </div>

      <PanelBody className="space-y-3">
        <dl className="grid gap-x-8 sm:grid-cols-2">
          <Field label="To">
            {latest.recipient.name}{" "}
            <span className="font-mono text-[11.5px] text-muted-foreground">
              &lt;{latest.recipient.email}&gt;
            </span>
          </Field>
          <Field label="Requested action">{actionLabel(latest.requestedAction)}</Field>
        </dl>

        <div className="rounded-md border bg-background">
          <div className="border-b px-3 py-2">
            <div className="text-[11px] tracking-wide text-muted-foreground uppercase">
              Subject
            </div>
            <div className="mt-0.5 text-[13px] font-medium">{latest.subject}</div>
          </div>
          <p className="px-3 py-3 text-[12.5px] leading-relaxed whitespace-pre-wrap">
            {latest.body}
          </p>
        </div>

        {!latest.guardrailsPassed && latest.validationReason ? (
          <p className="rounded border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12px] leading-relaxed text-destructive">
            {latest.validationReason} This draft cannot be approved.
          </p>
        ) : null}

        {latest.status === "SENT" ? (
          <dl className="grid gap-x-8 rounded border bg-emerald-600/[0.05] px-3 py-2 sm:grid-cols-2">
            <Field label="Approved by" mono>
              {latest.approvedBy ?? "—"}
            </Field>
            <Field label="Approved at" mono>
              {formatStamp(latest.approvedAt)}
            </Field>
            <Field label="Delivery mode" mono>
              {latest.deliveryMode}
            </Field>
            <Field label="Contacted at" mono>
              {formatStamp(latest.sentAt)}
            </Field>
          </dl>
        ) : null}

        {latest.status === "REJECTED" ? (
          <dl className="grid gap-x-8 rounded border border-destructive/25 bg-destructive/5 px-3 py-2 sm:grid-cols-2">
            <Field label="Rejected by" mono>
              {latest.rejectedBy ?? "—"}
            </Field>
            <Field label="Rejected at" mono>
              {formatStamp(latest.rejectedAt)}
            </Field>
            <div className="sm:col-span-2">
              <Field label="Reason">{latest.rejectionReason ?? "—"}</Field>
            </div>
          </dl>
        ) : null}

        {history.length > 0 ? (
          <details className="rounded border bg-muted/30 px-3 py-2">
            <summary className="cursor-pointer text-[12px] text-muted-foreground">
              {history.length} earlier draft{history.length === 1 ? "" : "s"}
            </summary>
            <ul className="mt-2 space-y-1.5">
              {history.map((item) => (
                <li key={item.id} className="flex items-center gap-2 text-[11.5px]">
                  <Chip tone={(COMM_STATUS[item.status]?.tone) ?? "neutral"}>
                    {COMM_STATUS[item.status]?.label ?? item.status}
                  </Chip>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {item.subject}
                  </span>
                  <span className="shrink-0 font-mono text-muted-foreground">
                    {formatStamp(item.createdAt)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </PanelBody>

      <CommunicationActions
        caseId={caseId}
        communicationId={latest.id}
        canApprove={latest.canApprove}
        canReject={latest.canReject}
        approver={approver}
      />
    </>
  );
}

function formatStamp(value: string | null): string {
  if (!value) return "—";
  return value.replace("T", " ").slice(0, 16);
}
