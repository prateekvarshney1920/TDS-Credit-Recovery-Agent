"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Every consequential action in the product, driven from one place.
 *
 * The rule this component exists to respect: **the UI decides nothing.** It
 * posts to the existing API routes and re-reads the server state. It never
 * computes a status, an amount, or an eligibility — if the backend refuses, the
 * refusal is what the operator sees.
 */

interface ActionResult {
  ok: boolean;
  message: string;
}

async function post(url: string, body?: unknown): Promise<ActionResult> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    const data = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      return {
        ok: false,
        message:
          typeof data.message === "string"
            ? data.message
            : `Request failed (${response.status})`,
      };
    }
    return { ok: true, message: summarise(data) };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Network error",
    };
  }
}

/** A one-line, backend-sourced confirmation. Never a message we invented. */
function summarise(data: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof data.caseStatus === "string") parts.push(`Status: ${data.caseStatus}`);
  if (typeof data.verificationStatus === "string") {
    parts.push(String(data.verificationStatus));
  }
  if (typeof data.outcome === "string") parts.push(String(data.outcome));
  if (typeof data.reason === "string" && data.reason) parts.push(String(data.reason));
  if (typeof data.note === "string") parts.push(String(data.note));
  return parts.join(" · ") || "Done";
}

/**
 * A button that runs one API call, then refreshes the server components. Any
 * `confirm` copy is shown inline before the call — a consequential action should
 * name its consequence.
 */
export function ActionButton({
  label,
  url,
  body,
  confirm,
  variant = "default",
  size = "default",
  disabled = false,
  className,
  onDone,
}: {
  label: string;
  url: string;
  body?: unknown;
  confirm?: string;
  variant?: "default" | "outline" | "destructive" | "secondary" | "ghost";
  size?: "default" | "sm";
  disabled?: boolean;
  className?: string;
  onDone?: (result: ActionResult) => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [running, setRunning] = useState(false);
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<ActionResult | null>(null);

  const busy = running || pending;

  async function run() {
    setAsking(false);
    setRunning(true);
    setResult(null);
    const outcome = await post(url, body);
    setResult(outcome);
    onDone?.(outcome);
    setRunning(false);
    if (outcome.ok) startTransition(() => router.refresh());
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {asking ? (
          <>
            <span className="text-[12px] text-muted-foreground">{confirm}</span>
            <Button
              size={size}
              variant={variant}
              className={className}
              onClick={run}
              disabled={busy}
            >
              Confirm
            </Button>
            <Button size={size} variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button
            size={size}
            variant={variant}
            className={className}
            disabled={disabled || busy}
            onClick={() => (confirm ? setAsking(true) : run())}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
            {label}
          </Button>
        )}
      </div>

      {result ? (
        <p
          className={cn(
            "flex items-start gap-1.5 text-[11.5px] leading-snug",
            result.ok ? "text-muted-foreground" : "text-destructive",
          )}
          role="status"
        >
          {result.ok ? null : (
            <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
          )}
          {result.message}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Approve or reject a draft.
 *
 * `canApprove` / `canReject` come from the backend. The buttons are not rendered
 * at all when the workflow forbids the action — a disabled approve button still
 * suggests approval is a thing that could happen here.
 */
export function CommunicationActions({
  caseId,
  communicationId,
  canApprove,
  canReject,
  approver,
}: {
  caseId: string;
  communicationId: string;
  canApprove: boolean;
  canReject: boolean;
  approver: string;
}) {
  const router = useRouter();
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!canApprove && !canReject) return null;

  async function reject() {
    if (reason.trim().length < 3) {
      setError("A short reason is required, so the audit trail says why.");
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await post(
      `/api/cases/${caseId}/communications/${communicationId}/reject`,
      { rejectedBy: approver, reason: reason.trim() },
    );
    setBusy(false);
    if (!outcome.ok) {
      setError(outcome.message);
      return;
    }
    setRejecting(false);
    setReason("");
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3 border-t border-border bg-surface-sunken px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        {canApprove ? (
          <ActionButton
            label="Approve & contact deductor"
            url={`/api/cases/${caseId}/communications/${communicationId}/approve`}
            body={{ approvedBy: approver }}
            confirm="This marks the case as contacted. Delivery is simulated — no email is sent."
            className="bg-brand text-brand-foreground hover:bg-brand/90"
          />
        ) : null}

        {canReject && !rejecting ? (
          <Button variant="outline" onClick={() => setRejecting(true)}>
            Reject draft
          </Button>
        ) : null}
      </div>

      {rejecting ? (
        <div className="flex flex-col gap-2">
          <label className="text-[11.5px] text-muted-foreground" htmlFor="reject-reason">
            Why is this draft not ready? Recorded on the case.
          </label>
          <textarea
            id="reject-reason"
            rows={2}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="e.g. tone needs softening before this goes out"
            className="w-full max-w-xl rounded border border-input bg-surface px-2 py-1.5 text-[12.5px] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25"
          />
          <div className="flex items-center gap-2">
            <Button variant="destructive" onClick={reject} disabled={busy}>
              {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              Reject and return for redraft
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setRejecting(false);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {error ? (
        <p className="flex items-start gap-1.5 text-[11.5px] text-destructive" role="alert">
          <AlertTriangle className="mt-px size-3.5 shrink-0" aria-hidden />
          {error}
        </p>
      ) : null}

      <p className="text-[11px] text-muted-foreground">
        Approving is the only action that contacts a deductor, and it is recorded
        against <span className="font-mono">{approver}</span>.
      </p>
    </div>
  );
}
