import Link from "next/link";
import { notFound } from "next/navigation";
import { ChevronRight, Info } from "lucide-react";
import { ActionButton } from "@/components/case-actions";
import { CommunicationPanel } from "@/components/communication-panel";
import {
  EvidenceComparison,
  RecoveryIntelligence,
} from "@/components/evidence-comparison";
import { InvestigationPanel } from "@/components/investigation-panel";
import { Journey } from "@/components/journey";
import { Amount, MiniMetric } from "@/components/metric";
import { Timeline } from "@/components/timeline";
import { VerificationPanel } from "@/components/verification-panel";
import { Chip } from "@/components/ui/chip";
import { Eyebrow, Field, Panel, PanelHeader } from "@/components/ui/panel";
import { APP } from "@/config/app";
import { caseDetail, type CaseDetail } from "@/db/views";
import {
  actionLabel,
  outcomeLabel,
  priorityBand,
  rootCauseLabel,
  statusMeta,
  trackLabel,
} from "@/lib/labels";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

/** Who an approval is recorded against. A single operator in this prototype. */
const APPROVER = "controller@nexora.example";

/** Statuses where re-running the investigator can still change the outcome. */
const RETRIABLE_STATUSES = new Set([
  "DETECTED",
  "INVESTIGATING",
  "ACTION_REQUIRED",
  "MANUAL_REVIEW",
]);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ caseId: string }>;
}) {
  const { caseId } = await params;
  const detail = await caseDetail(caseId);
  if (!detail) return { title: "Case not found" };
  return {
    title: `${rootCauseLabel(detail.rootCause)} · ${detail.amounts.potentialRecovery.compact}`,
  };
}

export default async function CasePage({
  params,
}: {
  params: Promise<{ caseId: string }>;
}) {
  const { caseId } = await params;
  const detail = await caseDetail(caseId);
  if (!detail) notFound();

  const status = statusMeta(detail.status);
  const band = priorityBand(detail.scoring.priorityScore);
  const recovered = detail.status === "RECOVERED";
  const onRecoveryTrack = detail.recoveryTrack === "DEDUCTOR_RECOVERY";
  const nextStep = nextStepFor(detail.status, onRecoveryTrack);

  const investigateAction = (
    <ActionButton
      label="Run investigation"
      url={`/api/cases/${caseId}/investigate`}
      variant="outline"
      size="sm"
    />
  );
  const draftAction = (
    <ActionButton
      label="Draft correction request"
      url={`/api/cases/${caseId}/communications/draft`}
      body={{ kind: "INITIAL_REQUEST" }}
      variant="outline"
      size="sm"
    />
  );
  const simulateAction = (
    <ActionButton
      label="Simulate: deductor filed the correction"
      url={`/api/cases/${caseId}/simulate-response`}
      body={{ responseType: "CORRECTION_FILED" }}
      confirm="Records a simulated reply. Nothing is recovered until re-reconciliation proves it."
      variant="outline"
      size="sm"
    />
  );
  const verifyAction = (
    <ActionButton
      label="Verify against revised Form 26AS"
      url={`/api/cases/${caseId}/verify`}
      body={{ statementVersion: 2 }}
      confirm="Re-runs the reconciliation engine over the revised statement. This is the only thing that can mark the case recovered."
      variant="outline"
      size="sm"
    />
  );

  return (
    <div className="space-y-5">
      {/* ── Breadcrumb ───────────────────────────────────────────────────── */}
      <nav aria-label="Breadcrumb" className="flex items-center gap-1 text-[12px]">
        <Link
          href="/cases"
          className="rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          Recovery Queue
        </Link>
        <ChevronRight className="size-3 text-muted-foreground/50" aria-hidden />
        <span className="font-mono text-muted-foreground">{shortCaseRef(detail.id)}</span>
      </nav>

      {/* ── Case header ──────────────────────────────────────────────────── */}
      <Panel
        className={cn(
          "animate-rise",
          recovered && "border-success-border bg-success-subtle/40",
        )}
      >
        <div className="flex flex-wrap items-start justify-between gap-6 px-6 py-5">
          <div className="min-w-0">
            <Eyebrow>TDS recovery case</Eyebrow>
            <h2 className="mt-1.5 text-[22px] leading-tight font-semibold tracking-[-0.01em]">
              {rootCauseLabel(detail.rootCause)}
            </h2>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <Chip tone={status.tone} dot>
                {status.label}
              </Chip>
              <Chip tone={band.tone}>
                {band.label} priority · {detail.scoring.priorityScore ?? "—"}
              </Chip>
              <Chip>{outcomeLabel(detail.mismatchType)}</Chip>
              <Chip tone={onRecoveryTrack ? "neutral" : "info"}>
                {trackLabel(detail.recoveryTrack)}
              </Chip>
            </div>
            <p className="mt-2 flex items-start gap-1.5 max-w-2xl text-[12.5px] leading-relaxed text-muted-foreground">
              <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              {status.hint}
            </p>
          </div>

          <div className="text-right">
            <Eyebrow className={recovered ? "text-success/80" : undefined}>
              {recovered ? "Verified recovered" : "Potential recovery"}
            </Eyebrow>
            <div
              className={cn(
                "mt-1.5 text-[32px] leading-none font-semibold tracking-[-0.02em] tabular-nums",
                recovered && "animate-settle text-success",
              )}
            >
              <Amount
                value={
                  recovered ? detail.amounts.recovered : detail.amounts.potentialRecovery
                }
              />
            </div>
            <div className="mt-1.5 text-[11px] text-muted-foreground">
              {recovered
                ? "Verified through deterministic re-reconciliation"
                : detail.amounts.potentialRecovery.isZero
                  ? "Nothing unclaimable on this claim"
                  : "Identified as unclaimable — not recovered"}
            </div>
            <div className="mt-2 text-[12px] font-medium">{detail.deductor.name}</div>
          </div>
        </div>

        {/* ── The journey. What has happened, and what is left. ─────────── */}
        <div className="border-t border-border">
          <Journey status={detail.status} />
        </div>

        {/* ── Summary strip ─────────────────────────────────────────────── */}
        <div className="grid grid-cols-2 divide-x divide-y divide-border border-t border-border sm:grid-cols-3 sm:divide-y-0 lg:grid-cols-5">
          {/* The hero figure above already states potential recovery, so the
              strip leads with the two deterministic amounts behind it. */}
          <MiniMetric
            label="TDS expected"
            value={<Amount value={detail.amounts.expected} />}
            hint="Per our ledger"
          />
          <MiniMetric
            label="TDS credited"
            value={<Amount value={detail.amounts.credited} dashIfZero />}
            hint="Per Form 26AS"
          />
          <MiniMetric
            label="Recovery probability"
            value={
              detail.scoring.recoveryProbability === null
                ? "—"
                : `${Math.round(detail.scoring.recoveryProbability * 100)}%`
            }
            hint="Prototype estimate"
          />
          <MiniMetric
            label="Priority score"
            value={`${detail.scoring.priorityScore ?? "—"} / 100`}
            hint={`${band.label} band · ${detail.ageDays} days old`}
          />
          <MiniMetric
            label="Verified recovered"
            value={<Amount value={detail.amounts.recovered} dashIfZero />}
            hint={recovered ? "Proven by re-reconciliation" : "Not yet proven"}
            tone={recovered ? "success" : "neutral"}
          />
        </div>

        {/* One next step, with its consequence named. */}
        {nextStep ? (
          <div className="flex flex-wrap items-center gap-3 border-t border-border bg-surface-sunken px-6 py-3.5">
            <Eyebrow>Next step</Eyebrow>
            <span className="text-[12.5px]">{nextStep.description}</span>
            <div className="ml-auto">
              {nextStep.kind === "investigate" ? investigateAction : null}
              {nextStep.kind === "draft" ? draftAction : null}
              {nextStep.kind === "simulate" ? simulateAction : null}
              {nextStep.kind === "verify" ? verifyAction : null}
              {nextStep.kind === "approve" ? (
                <a
                  href="#communication"
                  className="inline-flex h-8 items-center rounded bg-brand px-3 text-[12.5px] font-medium text-brand-foreground transition-colors hover:bg-brand/90 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-offset-2 focus-visible:outline-none"
                >
                  Review the draft
                </a>
              ) : null}
            </div>
          </div>
        ) : null}
      </Panel>

      {/* ── Workspace ────────────────────────────────────────────────────── */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-5">
          <Panel
            lift
            className="animate-rise"
            style={{ "--delay": "120ms" } as React.CSSProperties}
          >
            <PanelHeader
              title="What happened"
              description="The deterministic engine's classification. Authoritative."
            />
            <div className="px-4 py-3.5">
              <p className="text-[13.5px] leading-relaxed">{plainFinding(detail)}</p>
              {recovered ? (
                <p className="mt-2 text-[12.5px] leading-relaxed text-success">
                  This has since been corrected. Re-reconciliation against the
                  revised statement proved the credit is claimable, and{" "}
                  <Amount value={detail.amounts.recovered} /> is recorded as
                  recovered.
                </p>
              ) : null}
              <dl className="mt-3 grid gap-x-8 gap-y-0 border-t border-border pt-2 sm:grid-cols-2">
                <Field label="Root cause">{rootCauseLabel(detail.rootCause)}</Field>
                <Field label="Classified by">
                  {detail.rootCauseSource === "RULE"
                    ? "Deterministic rule"
                    : (detail.rootCauseSource ?? "—")}
                </Field>
                <Field label="Recommended remedy">
                  {actionLabel(detail.recommendedAction)}
                </Field>
                <Field label="TDS expected">
                  <Amount value={detail.amounts.expected} />
                </Field>
                <Field label="TDS credited in 26AS">
                  <Amount value={detail.amounts.credited} />
                </Field>
                <Field label={recovered ? "Was unclaimable" : "Unclaimable"}>
                  <Amount value={detail.amounts.potentialRecovery} dashIfZero />
                </Field>
              </dl>
            </div>
          </Panel>

          <Panel
            lift
            className="animate-rise"
            style={{ "--delay": "180ms" } as React.CSSProperties}
          >
            <PanelHeader
              title="Evidence comparison"
              description="Our TDS receivable ledger against Form 26AS, field by field."
            />
            <EvidenceComparison detail={detail} />
          </Panel>

          <Panel
            lift
            className="animate-rise"
            style={{ "--delay": "240ms" } as React.CSSProperties}
          >
            <PanelHeader
              title="AI investigation"
              description="An explanation of the deterministic finding and a recommended remedy, held to a fact fence."
              action={
                detail.investigation && RETRIABLE_STATUSES.has(detail.status)
                  ? investigateAction
                  : undefined
              }
            />
            <InvestigationPanel detail={detail} investigateAction={investigateAction} />
          </Panel>

          <Panel
            id="communication"
            lift
            className="animate-rise scroll-mt-24"
            style={{ "--delay": "300ms" } as React.CSSProperties}
          >
            <PanelHeader
              title="Recovery communication"
              description="Drafted for a human to approve. Approval is the only path to contacting a deductor."
              action={needsDraft(detail) ? draftAction : undefined}
            />
            <CommunicationPanel
              caseId={caseId}
              communications={detail.communications}
              approver={APPROVER}
              draftAction={needsDraft(detail) ? draftAction : undefined}
              onRecoveryTrack={onRecoveryTrack}
            />
          </Panel>

          <Panel
            id="verification"
            lift
            className="animate-rise scroll-mt-24"
            style={{ "--delay": "360ms" } as React.CSSProperties}
          >
            <PanelHeader
              title="Recovery verification"
              description="Re-reconciliation against the revised statement. The only thing that can mark a case recovered."
            />
            <VerificationPanel
              detail={detail}
              verifyAction={verifyAction}
              simulateAction={nextStep?.kind === "simulate" ? undefined : simulateAction}
            />
          </Panel>
        </div>

        {/* ── Sidebar ──────────────────────────────────────────────────── */}
        <div className="min-w-0 space-y-5">
          <Panel
            lift
            className="animate-rise"
            style={{ "--delay": "160ms" } as React.CSSProperties}
          >
            <PanelHeader
              title="Recovery intelligence"
              description="Phase 3 scoring. Displayed, never recomputed here."
            />
            <RecoveryIntelligence detail={detail} />
          </Panel>

          <Panel
            lift
            className="animate-rise"
            style={{ "--delay": "220ms" } as React.CSSProperties}
          >
            <PanelHeader title="Deductor" />
            <dl className="px-4 py-3.5">
              <Field label="Name">{detail.deductor.name}</Field>
              <Field label="TAN" mono>
                {detail.deductor.tan}
              </Field>
              <Field label="Contact">{detail.deductor.contactName}</Field>
              <Field label="Email" mono>
                {detail.deductor.contactEmail}
              </Field>
              <Field label="Segment">{detail.deductor.segment}</Field>
              <Field label="Sector">{detail.deductor.sector}</Field>
              <Field label="Prior correction rate">
                {Math.round(detail.deductor.priorCorrectionRate * 100)}%
              </Field>
              <Field label="Typical response">
                {detail.deductor.avgResponseDays} days
              </Field>
            </dl>
          </Panel>

          <Panel
            lift
            className="animate-rise"
            style={{ "--delay": "280ms" } as React.CSSProperties}
          >
            <PanelHeader
              title="Recovery timeline"
              description="Every recorded action, with its actor."
            />
            <Timeline events={detail.events} />
          </Panel>
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        {APP.entity.name} · PAN <span className="font-mono">{APP.entity.pan}</span> ·
        Case <span className="font-mono">{detail.id}</span> · Amounts are exact
        integer paise from the deterministic engine, formatted for display only.
      </p>
    </div>
  );
}

function shortCaseRef(id: string): string {
  const parts = id.split("_");
  return parts.length >= 3 ? `Case #${parts[parts.length - 1]}` : id;
}

/**
 * Whether a fresh draft is the useful thing to offer.
 *
 * Not when one is already awaiting approval or already sent — a second "draft"
 * button there invites an operator to bypass the approval they are looking at.
 */
function needsDraft(detail: CaseDetail): boolean {
  if (detail.recoveryTrack !== "DEDUCTOR_RECOVERY") return false;
  const latest = detail.communications[0];
  if (!latest) return true;
  return latest.status === "REJECTED" || latest.status === "REVIEW_REQUIRED";
}

/**
 * A one-sentence statement of the deterministic finding.
 *
 * Composed from the case's own persisted fields, so it stays true without a model
 * and without inventing a number.
 */
function plainFinding(detail: CaseDetail): string {
  const gap = detail.amounts.potentialRecovery.display;
  const expected = detail.amounts.expected.display;
  const credited = detail.amounts.credited.display;

  switch (detail.mismatchType) {
    case "PAN_MISMATCH":
      return `The TDS credit exists in Form 26AS but is reported against a different PAN, so ${gap} of tax deducted on our payment cannot be claimed by us.`;
    case "MISSING_CREDIT":
      return `${expected} of TDS was deducted on our payment, but no corresponding entry appears in Form 26AS — so none of it is claimable.`;
    case "PARTIAL_CREDIT":
    case "AMOUNT_MISMATCH":
      return `Form 26AS reports ${credited} against a deduction of ${expected}, leaving ${gap} that we cannot claim.`;
    case "TAN_MISMATCH":
      return `The credit is reported under a different TAN from the one we have on record, so ${gap} does not reconcile to our ledger entry.`;
    case "PERIOD_MISMATCH":
      return `The credit appears in Form 26AS against a different period from the payment. ${
        detail.amounts.potentialRecovery.isZero
          ? "It remains claimable in the same assessment year, so nothing is at risk."
          : `${gap} cannot be set off for the correct year.`
      }`;
    case "DUPLICATE_CREDIT":
      return `The same deduction is reported more than once in Form 26AS. The excess would not survive scrutiny if claimed, so this is corrected in our own books rather than chased with the deductor.`;
    case "CHALLAN_UNMATCHED":
      return `The entry is present in Form 26AS but its challan is unmatched at TRACES, so ${gap} is not yet in a usable booking state.`;
    case "UNRESOLVED":
      return `A plausible counterpart exists in Form 26AS but the engine could not link it safely, so ${expected} is reported as unresolved rather than claimed or written off.`;
    default:
      return `The engine classified this claim as ${outcomeLabel(detail.mismatchType).toLowerCase()}, leaving ${gap} unclaimable.`;
  }
}

/** The single next step for a case, by status. The backend still has the final say. */
function nextStepFor(
  status: string,
  onRecoveryTrack: boolean,
): {
  kind: "investigate" | "draft" | "approve" | "simulate" | "verify";
  description: string;
} | null {
  if (!onRecoveryTrack) return null;
  switch (status) {
    case "DETECTED":
    case "INVESTIGATING":
      return {
        kind: "investigate",
        description: "Explain the finding and confirm the remedy.",
      };
    case "ACTION_REQUIRED":
      return {
        kind: "draft",
        description: "Draft the correction request for approval.",
      };
    case "APPROVAL_PENDING":
      return {
        kind: "approve",
        description:
          "A draft is ready. A named human must approve it before the deductor is contacted.",
      };
    case "CONTACTED":
    case "AWAITING_RESPONSE":
      return { kind: "simulate", description: "Record the deductor's reply." };
    case "CORRECTION_EXPECTED":
    case "VERIFICATION_PENDING":
      return {
        kind: "verify",
        description: "Re-reconcile against the revised Form 26AS to prove recovery.",
      };
    default:
      return null;
  }
}
