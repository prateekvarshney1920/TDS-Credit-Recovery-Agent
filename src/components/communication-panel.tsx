import { CircleAlert, Mail, ShieldAlert, ShieldCheck } from "lucide-react";
import { CommunicationActions } from "@/components/case-actions";
import { Chip } from "@/components/ui/chip";
import { Eyebrow, Field, PanelBody, PanelState } from "@/components/ui/panel";
import type { CommunicationView } from "@/db/views";
import { actionLabel, type Tone } from "@/lib/labels";

const COMM_STATUS: Record<string, { label: string; tone: Tone }> = {
  DRAFT: { label: "Awaiting approval", tone: "warning" },
  SENT: { label: "Sent", tone: "success" },
  APPROVED: { label: "Approved", tone: "success" },
  REJECTED: { label: "Rejected", tone: "attention" },
  REVIEW_REQUIRED: { label: "Requires revision", tone: "attention" },
};

/**
 * The correction request.
 *
 * Laid out as the workflow artifact it is — a letter with a header block and a
 * body — rather than as a form or a mail client. The approval controls come from
 * the backend's own `canApprove` / `canReject`, so the UI never offers an action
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
        title="Internal correction — not a deductor recovery"
        detail="The correction belongs in our own books, so there is no deductor to ask. No letter is drafted, and none can be sent."
      />
    );
  }

  const [latest, ...history] = communications;
  const status = COMM_STATUS[latest.status] ?? {
    label: latest.status,
    tone: "neutral" as Tone,
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface-sunken px-4 py-2">
        <Mail className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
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
          Delivery simulated — no email was sent.
        </span>
      </div>

      <PanelBody className="space-y-3">
        {/* The letter, as a document. */}
        <article className="overflow-hidden rounded border border-border">
          <header className="border-b border-border bg-surface-sunken px-3.5 py-2.5">
            <dl className="grid gap-x-8 gap-y-0 sm:grid-cols-2">
              <Field label="To">
                {latest.recipient.name}{" "}
                <span className="font-mono text-[11.5px] text-muted-foreground">
                  &lt;{latest.recipient.email}&gt;
                </span>
              </Field>
              <Field label="Requested action">
                {actionLabel(latest.requestedAction)}
              </Field>
            </dl>
            <div className="mt-2 border-t border-border pt-2">
              <Eyebrow>Subject</Eyebrow>
              <div className="mt-0.5 text-[13px] font-semibold">{latest.subject}</div>
            </div>
          </header>
          <p className="px-3.5 py-3.5 text-[12.5px] leading-relaxed whitespace-pre-wrap">
            {latest.body}
          </p>
        </article>

        {!latest.guardrailsPassed && latest.validationReason ? (
          <p className="flex items-start gap-2 rounded border border-danger-border bg-danger-subtle px-3 py-2 text-[12px] leading-relaxed text-danger">
            <ShieldAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>{latest.validationReason} This draft cannot be approved.</span>
          </p>
        ) : null}

        {latest.canApprove ? (
          <p className="flex items-start gap-2 rounded border border-warning-border bg-warning-subtle px-3 py-2 text-[12px] leading-relaxed text-warning">
            <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            <span>
              <strong className="font-semibold">Human approval required.</strong>{" "}
              Approval is required before any external communication. Nothing has
              been sent.
            </span>
          </p>
        ) : null}

        {latest.status === "SENT" ? (
          <dl className="grid gap-x-8 rounded border border-success-border bg-success-subtle px-3.5 py-2.5 sm:grid-cols-2">
            <Field label="Approved by" mono>
              {latest.approvedBy ?? "—"}
            </Field>
            <Field label="Approved at" mono>
              {formatStamp(latest.approvedAt)}
            </Field>
            <Field label="Delivery" mono>
              {latest.deliveryMode}
            </Field>
            <Field label="Contacted at" mono>
              {formatStamp(latest.sentAt)}
            </Field>
          </dl>
        ) : null}

        {latest.status === "REJECTED" ? (
          <dl className="grid gap-x-8 rounded border border-danger-border bg-danger-subtle px-3.5 py-2.5 sm:grid-cols-2">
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
          <details className="rounded border border-border bg-surface-sunken px-3 py-2">
            <summary className="cursor-pointer text-[12px] text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
              {history.length} earlier draft{history.length === 1 ? "" : "s"}
            </summary>
            <ul className="mt-2 space-y-1.5">
              {history.map((item) => (
                <li key={item.id} className="flex items-center gap-2 text-[11.5px]">
                  <Chip tone={COMM_STATUS[item.status]?.tone ?? "neutral"}>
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
