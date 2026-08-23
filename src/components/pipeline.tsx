import Link from "next/link";
import { Amount } from "@/components/metric";
import { cn } from "@/lib/utils";
import type { DashboardData } from "@/db/views";
import { TONE_BAR, TONE_DOT, statusMeta } from "@/lib/labels";

/**
 * The recovery pipeline, as a horizontal process panel.
 *
 * Each stage is a link into the queue filtered to it, so the overview is also
 * the way in. Stages with no cases stay visible and muted — an operator needs to
 * *see* that nothing is waiting on approval, not infer it from an absence.
 */
export function Pipeline({ stages }: { stages: DashboardData["pipeline"] }) {
  const peak = Math.max(1, ...stages.map((s) => s.count));

  return (
    <div className="overflow-x-auto [contain:paint]">
      <ol className="flex min-w-[840px] divide-x divide-border">
        {stages.map((stage) => {
          const meta = statusMeta(stage.status);
          const empty = stage.count === 0;
          const height = Math.max(4, Math.round((stage.count / peak) * 100));

          return (
            <li key={stage.status} className="min-w-0 flex-1">
              <Link
                href={`/cases?status=${stage.status}`}
                className={cn(
                  "group flex h-full flex-col gap-2 px-3 py-3 transition-colors",
                  "focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none focus-visible:ring-inset",
                  empty ? "opacity-60 hover:opacity-100" : "",
                  "hover:bg-surface-sunken",
                )}
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[meta.tone])}
                    aria-hidden
                  />
                  <span className="truncate text-[11px] font-medium text-muted-foreground">
                    {meta.label}
                  </span>
                </div>

                <div className="flex items-end justify-between gap-2">
                  <span className="text-[19px] leading-none font-semibold tabular-nums">
                    {stage.count.toLocaleString("en-IN")}
                  </span>
                  {/* A short column, so relative volume is visible at a glance. */}
                  <span
                    className="flex h-7 w-1.5 items-end overflow-hidden rounded-full bg-secondary"
                    aria-hidden
                  >
                    <span
                      className={cn(
                        "w-full rounded-full",
                        stage.status === "RECOVERED"
                          ? TONE_BAR.success
                          : TONE_BAR.info,
                      )}
                      style={{ height: `${height}%` }}
                    />
                  </span>
                </div>

                <div className="text-[11px] text-muted-foreground tabular-nums">
                  <Amount value={stage.amount} compact dashIfZero />
                </div>
              </Link>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
