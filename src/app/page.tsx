import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { CaseTable, shortId } from "@/components/case-table";
import { Amount, Metric } from "@/components/metric";
import { Pipeline } from "@/components/pipeline";
import { Chip } from "@/components/ui/chip";
import { Panel, PanelHeader, PanelState } from "@/components/ui/panel";
import { dashboardData, heroCaseIds } from "@/db/views";
import {
  eventLabel,
  eventTone,
  rootCauseLabel,
  TONE_DOT,
} from "@/lib/labels";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Recovery Dashboard",
};

export default async function DashboardPage() {
  const data = await dashboardData();

  if (!data) {
    return (
      <div className="space-y-5">
        <PageIntro />
        <Panel>
          <PanelState
            title="No reconciliation run yet"
            detail="Seed the synthetic dataset and run a reconciliation, then this dashboard reports on it. Nothing here is ever placeholder data."
            action={
              <code className="rounded border bg-muted px-2 py-1 font-mono text-[11.5px]">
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

  return (
    <div className="space-y-5">
      <PageIntro heroCaseId={heroCaseId} />

      {/* ── KPIs ─────────────────────────────────────────────────────────── */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Metric
          label="Potential Recovery"
          value={kpi.potentialRecovery.compact}
          caveat="Identified as unclaimable. Not recovered."
          detail={
            <span className="text-muted-foreground">
              <Amount value={kpi.potentialRecovery} /> across{" "}
              {kpi.recoveryRate.eligibleCases.toLocaleString("en-IN")} claims
            </span>
          }
        />
        <Metric
          label="Open Recovery Cases"
          value={kpi.openCases.toLocaleString("en-IN")}
          caveat="On the deductor-recovery track, not yet closed."
          detail={
            <Link href="/cases" className="text-brand hover:underline">
              Open the recovery queue →
            </Link>
          }
        />
        <Metric
          label="Verified Recovered"
          value={kpi.recoveredAmount.compact}
          caveat="Proven by re-reconciliation. Never asserted."
          tone={kpi.recoveredAmount.isZero ? "neutral" : "success"}
          emphasis={!kpi.recoveredAmount.isZero}
          detail={
            <span className="text-muted-foreground">
              {kpi.recoveryRate.recoveredCases.toLocaleString("en-IN")} case
              {kpi.recoveryRate.recoveredCases === 1 ? "" : "s"} verified
            </span>
          }
        />
        <Metric
          label="Recovery Rate"
          value={`${kpi.recoveryRate.percent.toFixed(1)}%`}
          caveat="Verified recovered ÷ potential recovery."
          detail={
            <span className="text-muted-foreground">
              {kpi.recoveryRate.recoveredCases.toLocaleString("en-IN")} of{" "}
              {kpi.recoveryRate.eligibleCases.toLocaleString("en-IN")} recoverable
              claims
            </span>
          }
        />
      </div>

      {/* ── Pipeline + breakdown ─────────────────────────────────────────── */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHeader
            title="Recovery pipeline"
            description="Every case, by workflow stage. Amounts are the identified gap at that stage."
          />
          <Pipeline stages={data.pipeline} />
        </Panel>

        <Panel>
          <PanelHeader
            title="Why credits are blocked"
            description="Root cause of the identified gap, from the deterministic engine."
          />
          {data.rootCauses.length === 0 ? (
            <PanelState title="No recovery cases in this run" />
          ) : (
            <ul className="divide-y">
              {data.rootCauses.slice(0, 8).map((cause) => (
                <li
                  key={cause.rootCause ?? "unknown"}
                  className="grid grid-cols-[1fr_auto_auto] items-center gap-4 px-4 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] font-medium">
                      {rootCauseLabel(cause.rootCause)}
                    </div>
                    <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-brand/60"
                        style={{ width: `${Math.max(cause.share, 0.5)}%` }}
                      />
                    </div>
                  </div>
                  <span className="w-12 text-right text-[12px] text-muted-foreground tabular-nums">
                    {cause.count.toLocaleString("en-IN")}
                  </span>
                  <span className="w-24 text-right text-[12.5px] font-medium">
                    <Amount value={cause.amount} compact dashIfZero />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* ── Top opportunities ────────────────────────────────────────────── */}
      <Panel>
        <PanelHeader
          title="Top recovery opportunities"
          description="Ranked by the Phase 3 priority score — financial impact, recovery probability, evidence confidence, urgency and effort."
          action={
            <Link
              href="/cases"
              className="inline-flex items-center gap-1 text-[12px] text-brand hover:underline"
            >
              All cases <ArrowRight className="size-3" aria-hidden />
            </Link>
          }
        />
        <CaseTable
          rows={data.topOpportunities}
          emptyTitle="No recovery cases in this run"
        />
      </Panel>

      {/* ── Activity ─────────────────────────────────────────────────────── */}
      <Panel>
        <PanelHeader
          title="Recent recovery activity"
          description="Case events, newest first. Every line is a recorded action — nothing is inferred."
        />
        {data.activity.length === 0 ? (
          <PanelState
            title="No activity yet"
            detail="Investigate a case, draft a correction request, or verify a recovery, and it appears here."
          />
        ) : (
          <ul className="divide-y">
            {data.activity.map((event) => (
              <li key={event.id} className="flex items-center gap-3 px-4 py-2">
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full",
                    TONE_DOT[eventTone(event.type)],
                  )}
                  aria-hidden
                />
                <span className="w-52 shrink-0 text-[12.5px] font-medium">
                  {eventLabel(event.type)}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
                  {event.summary}
                </span>
                <Chip>{event.actor}</Chip>
                <Link
                  href={`/cases/${event.caseId}`}
                  className="w-20 shrink-0 text-right font-mono text-[11px] text-brand hover:underline"
                >
                  {shortId(event.caseId)}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <p className="text-[11px] text-muted-foreground">
        Reconciliation run <span className="font-mono">{run.id}</span> · as of{" "}
        {run.asOf} · statement v{run.statementVersion} ·{" "}
        {run.ledgerCount.toLocaleString("en-IN")} ledger rows ·{" "}
        {run.creditCount.toLocaleString("en-IN")} Form 26AS rows ·{" "}
        {run.matchedCount.toLocaleString("en-IN")} reconciled
      </p>
    </div>
  );
}

function PageIntro({ heroCaseId }: { heroCaseId?: string }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-[19px] font-semibold tracking-tight">
          Recover TDS credits that exist but cannot be claimed
        </h1>
        <p className="mt-1 max-w-3xl text-[12.5px] leading-relaxed text-muted-foreground">
          The deterministic engine reconciles the TDS receivable ledger against
          Form 26AS and is the source of financial truth. AI investigates why a
          credit is blocked and drafts the correction request. A human approves
          before anyone is contacted. Recovery is proven by re-reconciliation.
        </p>
      </div>
      {heroCaseId ? (
        <Link
          href={`/cases/${heroCaseId}`}
          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-[12.5px] font-medium text-primary-foreground transition-colors hover:bg-primary/85"
        >
          Open the ₹4.26L PAN mismatch
          <ArrowRight className="size-3.5" aria-hidden />
        </Link>
      ) : null}
    </div>
  );
}
