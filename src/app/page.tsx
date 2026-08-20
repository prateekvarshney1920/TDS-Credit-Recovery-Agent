import { CircleCheck, CircleDashed, CircleX, Database } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { APP } from "@/config/app";
import { env, hasAnthropicKey } from "@/config/env";
import { checkDatabase } from "@/db/health";
import { formatInr, formatInrCompact, formatPeriod, maskPan } from "@/lib/format";

export const dynamic = "force-dynamic";

const TABLES = [
  "Deductor",
  "LedgerEntry",
  "TaxCreditEntry",
  "MatchLink",
  "MismatchCase",
  "Communication",
  "CaseEvent",
  "AiCall",
  "ReconRun",
] as const;

const PHASES = [
  { n: 0, name: "Foundation", detail: "Repo, app shell, Prisma + SQLite, health check", done: true },
  { n: 1, name: "Domain + dataset", detail: "Domain types, state machine, deterministic generator", done: false },
  { n: 2, name: "Reconciliation engine", detail: "Normalisation, L1–L4 matching, accuracy harness", done: false },
  { n: 3, name: "Recovery scoring", detail: "Recovery probability, five-factor priority score", done: false },
  { n: 4, name: "AI investigation", detail: "AI gateway, tool-using Investigator", done: false },
  { n: 5, name: "Communication", detail: "Templates, drafting, fact fence, approval gate", done: false },
  { n: 6, name: "Operator UI", detail: "Dashboard, workspace, queue, case detail", done: false },
  { n: 7, name: "Closed loop", detail: "Reply triage, revised 26AS, recovery verification", done: false },
] as const;

function StatusRow({
  label,
  ok,
  value,
  pending = false,
}: {
  label: string;
  ok: boolean;
  value: string;
  pending?: boolean;
}) {
  const Icon = pending ? CircleDashed : ok ? CircleCheck : CircleX;
  const tone = pending
    ? "text-muted-foreground"
    : ok
      ? "text-emerald-600 dark:text-emerald-500"
      : "text-destructive";

  return (
    <div className="flex items-center gap-3 py-2 text-sm">
      <Icon className={`size-4 shrink-0 ${tone}`} aria-hidden />
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{label}</span>
      <span className="font-mono text-[12px] tabular-nums">{value}</span>
    </div>
  );
}

export default async function Page() {
  const database = await checkDatabase();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Dashboard</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Placeholder route. The executive dashboard is built in Phase 6 — this
            page exists to prove the foundation is wired end to end.
          </p>
        </div>
        <Badge variant="outline" className="font-mono">
          Phase 0 · Foundation
        </Badge>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">Foundation checks</CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <div className="divide-y">
              <StatusRow label="Next.js App Router" ok value="15.5" />
              <StatusRow label="TypeScript strict mode" ok value="enabled" />
              <StatusRow label="Tailwind + shadcn/ui" ok value="v4" />
              <StatusRow
                label="SQLite via Prisma"
                ok={database.ok}
                value={database.ok ? `${database.latencyMs} ms` : "unreachable"}
              />
              <StatusRow
                label="Anthropic API key"
                ok={hasAnthropicKey}
                pending={!hasAnthropicKey}
                value={hasAnthropicKey ? "configured" : "Phase 4"}
              />
              <StatusRow label="AI mode" ok pending value={env.AI_MODE} />
            </div>
            {!database.ok ? (
              <p className="mt-3 rounded border border-destructive/40 bg-destructive/5 p-2 text-[12px] text-destructive">
                {database.error} — run <span className="font-mono">npm run db:push</span>.
              </p>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <Database className="size-4 text-muted-foreground" aria-hidden />
              Schema ({TABLES.length} tables)
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-0">
            <ul className="grid grid-cols-2 gap-x-4 gap-y-1.5">
              {TABLES.map((t) => (
                <li key={t} className="font-mono text-[12px] text-muted-foreground">
                  {t}
                </li>
              ))}
            </ul>
            <Separator className="my-3" />
            <p className="text-[12px] text-muted-foreground">
              Empty by design. The deterministic generator lands in Phase 1.
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-sm font-medium">
              Display conventions
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 pt-0 text-sm">
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-muted-foreground">Indian grouping</span>
              <span className="font-mono tabular-nums">{formatInr(42_600_000n)}</span>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-muted-foreground">Compact</span>
              <span className="font-mono tabular-nums">
                {formatInrCompact(2_400_000_000n)}
              </span>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-muted-foreground">Masked PAN</span>
              <span className="font-mono">{maskPan(APP.entity.pan)}</span>
            </div>
            <div className="flex items-baseline justify-between gap-4">
              <span className="text-muted-foreground">Period</span>
              <span className="font-mono">
                {formatPeriod(APP.entity.financialYear, 3)}
              </span>
            </div>
            <Separator className="my-3" />
            <p className="text-[12px] text-muted-foreground">
              Amounts are integer paise end to end. Rupees exist only here, at the
              display boundary.
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-medium">Build progress</CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <ol className="divide-y">
            {PHASES.map((p) => (
              <li key={p.n} className="flex items-center gap-3 py-2">
                {p.done ? (
                  <CircleCheck
                    className="size-4 shrink-0 text-emerald-600 dark:text-emerald-500"
                    aria-hidden
                  />
                ) : (
                  <CircleDashed
                    className="size-4 shrink-0 text-muted-foreground/50"
                    aria-hidden
                  />
                )}
                <span className="w-14 shrink-0 font-mono text-[12px] text-muted-foreground tabular-nums">
                  P{p.n}
                </span>
                <span
                  className={
                    p.done ? "w-40 shrink-0 text-sm font-medium" : "w-40 shrink-0 text-sm"
                  }
                >
                  {p.name}
                </span>
                <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
                  {p.detail}
                </span>
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
    </div>
  );
}
