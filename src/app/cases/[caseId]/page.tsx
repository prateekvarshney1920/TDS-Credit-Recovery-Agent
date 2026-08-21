import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionButton } from "@/components/case-actions";
import { CommunicationPanel } from "@/components/communication-panel";
import {
  EvidenceComparison,
  RecoveryIntelligence,
} from "@/components/evidence-comparison";
import { InvestigationPanel } from "@/components/investigation-panel";
import { Amount } from "@/components/metric";
import { Timeline } from "@/components/timeline";
import { VerificationPanel } from "@/components/verification-panel";
import { Chip } from "@/components/ui/chip";
import { Panel, PanelHeader } from "@/components/ui/panel";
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

  // Which single step comes next. Derived from the persisted status only — the UI
  // proposes the action, the backend decides whether it is permitted.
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
    <div className="space-y-4">
      <Link
        href="/cases"
        className="inline-flex items-center gap-1.5 text-[12px] text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" aria-hidden />
        Recovery queue
      </Link>

      {/* ── Case header ──────────────────────────────────────────────────── */}
      <header
        className={`rounded-lg border px-5 py-4 ${
          recovered ? "border-emerald-600/35 bg-emerald-600/[0.05]" : "bg-card"
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-6">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] tracking-wide text-muted-foreground uppercase">
                TDS recovery case
              </span>
              <span className="font-mono text-[11.5px] text-muted-foreground">
                {detail.id}
              </span>
            </div>
            <h1 className="mt-1 text-[22px] leading-tight font-semibold tracking-tight">
              {rootCauseLabel(detail.rootCause)}
            </h1>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Chip tone={status.tone} dot>
                {status.label}
              </Chip>
              <Chip tone={band.tone}>
                {band.label} priority · {detail.scoring.priorityScore ?? "—"}
              </Chip>
              <Chip>{outcomeLabel(detail.mismatchType)}</Chip>
              <Chip>{trackLabel(detail.recoveryTrack)}</Chip>
            </div>
            <p className="mt-2 max-w-2xl text-[12.5px] leading-relaxed text-muted-foreground">
              {status.hint}
            </p>
          </div>

          <div className="text-right">
            <div className="text-[11px] tracking-wide text-muted-foreground uppercase">
              {recovered ? "Verified recovered" : "Potential recovery"}
            </div>
            <div
              className={`mt-0.5 text-[30px] leading-none font-semibold tracking-tight tabular-nums ${
                recovered ? "text-emerald-700 dark:text-emerald-400" : ""
              }`}
            >
              <Amount
                value={recovered ? detail.amounts.recovered : detail.amounts.potentialRecovery}
              />
            </div>
            <div className="mt-1 text-[11px] text-muted-foreground">
              {recovered
                ? "Proven by re-reconciliation"
                : detail.amounts.potentialRecovery.isZero
                  ? "Nothing unclaimable on this claim"
                  : "Identified as unclaimable — not recovered"}
            </div>
            <div className="mt-2 text-[12px] text-muted-foreground">
              {detail.deductor.name}
            </div>
          </div>
        </div>

        {/* One next step, with its consequence named. */}
        {nextStep ? (
          <div className="mt-4 flex flex-wrap items-center gap-3 border-t pt-3">
            <span className="text-[11.5px] font-medium tracking-wide text-muted-foreground uppercase">
              Next step
            </span>
            <span className="text-[12.5px]">{nextStep.description}</span>
            <div className="ml-auto">
              {nextStep.kind === "investigate" ? investigateAction : null}
              {nextStep.kind === "draft" ? draftAction : null}
              {nextStep.kind === "simulate" ? simulateAction : null}
              {nextStep.kind === "verify" ? verifyAction : null}
              {nextStep.kind === "approve" ? (
                <a
                  href="#communication"
                  className="inline-flex h-8 items-center rounded-lg bg-primary px-2.5 text-[12.5px] font-medium text-primary-foreground transition-colors hover:bg-primary/85"
                >
                  Review the draft
                </a>
              ) : null}
            </div>
          </div>
        ) : null}
      </header>

      {/* ── What happened + evidence ─────────────────────────────────────── */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Panel>
            <PanelHeader
              title="What happened"
              description="The deterministic engine's classification. Authoritative."
            />
            <div className="px-4 py-3.5">
              <p className="text-[13.5px] leading-relaxed">
                {plainFinding(detail)}
              </p>
              {recovered ? (
                <p className="mt-2 text-[12.5px] leading-relaxed text-emerald-700 dark:text-emerald-400">
                  This has since been corrected. Re-reconciliation against the
                  revised statement proved the credit is claimable, and{" "}
                  <Amount value={detail.amounts.recovered} /> is recorded as
                  recovered.
                </p>
              ) : null}
              <dl className="mt-3 grid gap-x-8 gap-y-1 sm:grid-cols-2">
                <Row label="Root cause">{rootCauseLabel(detail.rootCause)}</Row>
                <Row label="Classified by">
                  {detail.rootCauseSource === "RULE" ? "Deterministic rule" : detail.rootCauseSource ?? "—"}
                </Row>
                <Row label="Recommended remedy">{actionLabel(detail.recommendedAction)}</Row>
                <Row label="TDS expected">
                  <Amount value={detail.amounts.expected} />
                </Row>
                <Row label="TDS credited in 26AS">
                  <Amount value={detail.amounts.credited} />
                </Row>
                <Row label={recovered ? "Was unclaimable" : "Unclaimable"}>
                  <Amount value={detail.amounts.potentialRecovery} dashIfZero />
                </Row>
              </dl>
            </div>
          </Panel>

          <Panel>
            <PanelHeader
              title="Evidence"
              description="Our TDS receivable ledger against Form 26AS, field by field."
            />
            <EvidenceComparison detail={detail} />
          </Panel>

          <Panel>
            <PanelHeader
              title="AI Investigator"
              description="An explanation of the deterministic finding, and a recommended remedy. Held to a fact fence."
              action={
                detail.investigation && RETRIABLE_STATUSES.has(detail.status)
                  ? investigateAction
                  : undefined
              }
            />
            <InvestigationPanel detail={detail} investigateAction={investigateAction} />
          </Panel>

          <Panel id="communication">
            <PanelHeader
              title="Correction request"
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

          <Panel id="verification">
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
        <div className="space-y-4">
          <Panel>
            <PanelHeader
              title="Recovery intelligence"
              description="Phase 3 scoring. Displayed, never recomputed here."
            />
            <RecoveryIntelligence detail={detail} />
          </Panel>

          <Panel>
            <PanelHeader title="Deductor" />
            <dl className="px-4 py-3.5">
              <Row label="Name">{detail.deductor.name}</Row>
              <Row label="TAN" mono>
                {detail.deductor.tan}
              </Row>
              <Row label="Contact">{detail.deductor.contactName}</Row>
              <Row label="Email" mono>
                {detail.deductor.contactEmail}
              </Row>
              <Row label="Segment">{detail.deductor.segment}</Row>
              <Row label="Sector">{detail.deductor.sector}</Row>
              <Row label="Prior correction rate">
                {Math.round(detail.deductor.priorCorrectionRate * 100)}%
              </Row>
              <Row label="Typical response">
                {detail.deductor.avgResponseDays} days
              </Row>
            </dl>
          </Panel>

          <Panel>
            <PanelHeader
              title="Recovery timeline"
              description="Every recorded action, with its actor."
            />
            <Timeline events={detail.events} />
          </Panel>
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">
        {APP.entity.name} · PAN{" "}
        <span className="font-mono">{APP.entity.pan}</span> · Amounts are exact
        integer paise from the deterministic engine, formatted for display only.
      </p>
    </div>
  );
}

function Row({
  label,
  children,
  mono = false,
}: {
  label: string;
  children: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd
        className={`max-w-[60%] truncate text-right text-[12.5px] tabular-nums ${
          mono ? "font-mono text-[12px]" : ""
        }`}
      >
        {children}
      </dd>
    </div>
  );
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
      return `The credit appears in Form 26AS against a different period from the payment. ${detail.amounts.potentialRecovery.isZero ? "It remains claimable in the same assessment year, so nothing is at risk." : `${gap} cannot be set off for the correct year.`}`;
    case "DUPLICATE_CREDIT":
      return `The same deduction is reported more than once in Form 26AS. The excess would not survive scrutiny if claimed, so this is corrected in our own books rather than chased.`;
    case "CHALLAN_UNMATCHED":
      return `The entry is present in Form 26AS but its challan is unmatched at TRACES, so ${gap} is not yet in a usable booking state.`;
    case "UNRESOLVED":
      return `A plausible counterpart exists in Form 26AS but the engine could not link it safely, so ${expected} is reported as unresolved rather than claimed or written off.`;
    default:
      return `The engine classified this claim as ${outcomeLabel(detail.mismatchType).toLowerCase()}, leaving ${gap} unclaimable.`;
  }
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
        description: "A draft is ready. A named human must approve it before the deductor is contacted.",
      };
    case "CONTACTED":
    case "AWAITING_RESPONSE":
      return {
        kind: "simulate",
        description: "Record the deductor's reply.",
      };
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
