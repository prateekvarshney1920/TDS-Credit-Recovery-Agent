import Link from "next/link";
import {
  ArrowRight,
  BadgeCheck,
  FileSearch,
  Mail,
  MessageSquareReply,
  PenLine,
  ShieldCheck,
  ShieldX,
  Wallet,
} from "lucide-react";
import { CaseTable, shortId } from "@/components/case-table";
import { Amount, Metric } from "@/components/metric";
import { Pipeline } from "@/components/pipeline";
import { Chip } from "@/components/ui/chip";
import { Eyebrow, Panel, PanelHeader, PanelState } from "@/components/ui/panel";
import { dashboardData, heroCaseIds } from "@/db/views";
import { eventLabel, eventTone, rootCauseLabel, TONE_TEXT } from "@/lib/labels";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

export const metadata = { title: "Recovery Dashboard" };

/** One icon per event kind, so the activity feed scans without reading. */
const EVENT_ICON: Record<string, typeof Mail> = {
  INVESTIGATED: FileSearch,
  DRAFTED: PenLine,
  APPROVED: ShieldCheck,
  SENT: Mail,
  REJECTED: ShieldX,
  REPLY_RECEIVED: MessageSquareReply,
  CORRECTION_EXPECTED: MessageSquareReply,
  VERIFICATION_STARTED: BadgeCheck,
  VERIFICATION_COMPLETED: BadgeCheck,
  VERIFICATION_FAILED: ShieldX,
  RECOVERED: Wallet,
};

export default async function DashboardPage() {
  const data = await dashboardData();

  if (!data) {
    return (
      <div className="space-y-5">
        <PageHeader />
        <Panel>
          <PanelState
            title="No reconciliation run yet"
            detail="Seed the synthetic dataset and run a reconciliation. This dashboard only ever reports persisted results — nothing here is placeholder data."
            action={
              <code className="rounded border border-border bg-surface-sunken px-2 py-1 font-mono text-[11.5px]">
                npm run seed && curl -X POST localhost:3000/api/reconcile
              </code>
            }
          />
        </Panel>
      </div>
    );
  }

  const { kpi, run } = data;
  const heroes = await heroCaseIds();
  const heroCaseId = heroes["led_hero_01"];
  const inFlight = data.pipeline
    .filter((s) => s.status !== "DETECTED" && s.status !== "RECOVERED")
    .reduce((total, s) => total + s.count, 0);
  // Cases blocked on a person: the one figure that belongs beside the title.
  const awaitingHuman = data.pipeline
    .filter((s) => s.status === "APPROVAL_PENDING")
    .reduce((total, s) => total + s.count, 0);

  return (
    <div className="space-y-6">
      <PageHeader run={run} heroCaseId={heroCaseId} pending={awaitingHuman} />

      {/* ── KPIs ─────────────────────────────────────────────────────────── */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Metric
          label="Potential Recovery"
          delayMs={0}
          value={kpi.potentialRecovery.compact}
          caveat="Unclaimable credits identified"
          detail={
            <span className="text-muted-foreground">
              <Amount value={kpi.potentialRecovery} /> across{" "}
              {kpi.recoveryRate.eligibleCases.toLocaleString("en-IN")} claims
            </span>
          }
        />
        <Metric
          label="Open Recovery Cases"
          delayMs={60}
          value={kpi.openCases.toLocaleString("en-IN")}
          caveat="Eligible for the recovery workflow"
          detail={
            <Link
              href="/cases"
              className="inline-flex items-center gap-1 text-brand hover:underline"
            >
              Open the recovery queue
              <ArrowRight className="size-3" aria-hidden />
            </Link>
          }
        />
        <Metric
          label="Verified Recovered"
          delayMs={120}
          value={kpi.recoveredAmount.compact}
          caveat="Verified through re-reconciliation"
          tone={kpi.recoveredAmount.isZero ? "neutral" : "success"}
          emphasis={!kpi.recoveredAmount.isZero}
          detail={
            <span className="text-muted-foreground">
              {kpi.recoveryRate.recoveredCases.toLocaleString("en-IN")} case
              {kpi.recoveryRate.recoveredCases === 1 ? "" : "s"} proven
            </span>
          }
        />
        <Metric
          label="Recovery Rate"
          delayMs={180}
          value={`${kpi.recoveryRate.percent.toFixed(1)}%`}
          caveat="Verified recovered ÷ potential recovery"
          detail={
            <span className="text-muted-foreground">
              {inFlight.toLocaleString("en-IN")} case
              {inFlight === 1 ? "" : "s"} in flight ·{" "}
              {kpi.recoveryRate.recoveredCases.toLocaleString("en-IN")} of{" "}
              {kpi.recoveryRate.eligibleCases.toLocaleString("en-IN")} recovered
            </span>
          }
        />
      </div>

      {/* ── Pipeline ─────────────────────────────────────────────────────── */}
      <Panel
        className="animate-rise"
        style={{ "--delay": "240ms" } as React.CSSProperties}
      >
        <PanelHeader
          title="Recovery pipeline"
          description="Every case by workflow stage. Amounts are the identified gap held at that stage."
        />
        <Pipeline
            phases={data.phases}
            peakCount={Math.max(...data.pipeline.map((s) => s.count), 1)}
          />
      </Panel>

      {/* ── Opportunities + breakdown ────────────────────────────────────── */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)]">
        <Panel
          lift
          className="animate-rise min-w-0"
          style={{ "--delay": "300ms" } as React.CSSProperties}
        >
          <PanelHeader
            title="Top recovery opportunities"
            description="Highest-priority cases by recovery potential and evidence strength."
            action={
              <Link
                href="/cases"
                className="inline-flex items-center gap-1 rounded px-1 text-[12px] text-brand hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
              >
                All cases
                <ArrowRight className="size-3" aria-hidden />
              </Link>
            }
          />
          <CaseTable
            rows={data.topOpportunities}
            showDeductor
            highlightFirst
            emptyTitle="No recovery cases in this run"
          />
        </Panel>

        <Panel
          lift
          className="animate-rise min-w-0"
          style={{ "--delay": "340ms" } as React.CSSProperties}
        >
          <PanelHeader
            title="Why credits are blocked"
            description="Root cause of the identified gap, from the deterministic engine."
          />
          {data.rootCauses.length === 0 ? (
            <PanelState title="No recovery cases in this run" />
          ) : (
            <ul className="divide-y divide-border/70">
              {data.rootCauses.slice(0, 7).map((cause, index) => (
                <li key={cause.rootCause ?? "unknown"} className="px-5 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-[12.5px] font-medium">
                      {rootCauseLabel(cause.rootCause)}
                    </span>
                    <span className="shrink-0 text-[12.5px] font-semibold tabular-nums">
                      <Amount value={cause.amount} compact dashIfZero />
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <span
                      className="h-1 flex-1 overflow-hidden rounded-full bg-secondary"
                      aria-hidden
                    >
                      <span
                        className="animate-bar block h-full rounded-full bg-brand/55"
                        style={{
                          width: `${Math.max(cause.share, 0.75)}%`,
                          "--delay": `${380 + index * 45}ms`,
                        } as React.CSSProperties}
                      />
                    </span>
                    <span className="w-24 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
                      {cause.count.toLocaleString("en-IN")} ·{" "}
                      {cause.share.toFixed(1)}%
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* ── Activity ─────────────────────────────────────────────────────── */}
      <Panel
        className="animate-rise"
        style={{ "--delay": "380ms" } as React.CSSProperties}
      >
        <PanelHeader
          title="Recent recovery activity"
          description="Recorded case events, newest first. Nothing here is inferred after the fact."
        />
        {data.activity.length === 0 ? (
          <PanelState
            title="No activity yet"
            detail="Investigate a case, draft a correction request, or verify a recovery, and it appears here."
          />
        ) : (
          <ul className="divide-y divide-border/70">
            {data.activity.map((event, index) => {
              const tone = eventTone(event.type);
              const Icon = EVENT_ICON[event.type] ?? FileSearch;
              return (
                <li
                  key={event.id}
                  className="animate-fade flex items-center gap-3 px-5 py-2.5"
                  style={{ "--delay": `${400 + index * 30}ms` } as React.CSSProperties}
                >
                  <span
                    className={cn(
                      "flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-sunken",
                      TONE_TEXT[tone],
                    )}
                    aria-hidden
                  >
                    <Icon className="size-3.5" />
                  </span>
                  <span className="w-48 shrink-0 text-[12.5px] font-medium">
                    {eventLabel(event.type)}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
                    {event.summary}
                  </span>
                  <Chip>{event.actor}</Chip>
                  <Link
                    href={`/cases/${event.caseId}`}
                    className="w-16 shrink-0 rounded text-right font-mono text-[11px] text-brand hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  >
                    {shortId(event.caseId)}
                  </Link>
                  <span className="hidden w-28 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums lg:block">
                    {event.ts.replace("T", " ").slice(0, 16)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <p className="text-[11px] text-muted-foreground">
        Reconciliation run <span className="font-mono">{run.id}</span> · statement
        v{run.statementVersion} · {run.ledgerCount.toLocaleString("en-IN")} ledger
        rows · {run.creditCount.toLocaleString("en-IN")} Form 26AS rows ·{" "}
        {run.matchedCount.toLocaleString("en-IN")} reconciled
      </p>
    </div>
  );
}

function PageHeader({
  run,
  heroCaseId,
  pending = 0,
}: {
  run?: { asOf: string; caseCount: number };
  heroCaseId?: string;
  /** Cases sitting on a human. The one number worth putting beside the title. */
  pending?: number;
}) {
  return (
    <div className="animate-rise flex flex-wrap items-start justify-between gap-5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-[18px] font-semibold tracking-tight">
            Identify, prioritise and recover blocked TDS credits
          </h2>
          {pending > 0 ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-warning-border bg-warning-subtle px-2.5 py-0.5 text-[11px] font-medium text-warning">
              <span className="size-1.5 rounded-full bg-warning" aria-hidden />
              {pending.toLocaleString("en-IN")} awaiting a human
            </span>
          ) : null}
        </div>
        <p className="mt-1 max-w-3xl text-[12.5px] leading-relaxed text-muted-foreground">
          The deterministic engine reconciles the TDS receivable ledger against
          Form 26AS and is the source of financial truth. AI explains why a
          credit is blocked and drafts the correction request. A human approves
          before anyone is contacted. Recovery is proven by re-reconciliation.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {run ? (
          <div className="text-right">
            <Eyebrow>Last reconciliation</Eyebrow>
            <div className="mt-0.5 text-[12.5px] tabular-nums">
              as of {run.asOf}
            </div>
            <div className="text-[11px] text-muted-foreground tabular-nums">
              {run.caseCount.toLocaleString("en-IN")} cases opened
            </div>
          </div>
        ) : null}
        {heroCaseId ? (
          <Link
            href={`/cases/${heroCaseId}`}
            className="inline-flex items-center gap-1.5 rounded bg-brand px-3 py-2 text-[12.5px] font-medium text-brand-foreground transition-colors hover:bg-brand/90 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-offset-2 focus-visible:outline-none"
          >
            Open the ₹4.26L PAN mismatch
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        ) : null}
      </div>
    </div>
  );
}
