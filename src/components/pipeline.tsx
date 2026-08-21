import Link from "next/link";
import { Amount } from "@/components/metric";
import { cn } from "@/lib/utils";
import type { DashboardData } from "@/db/views";
import { TONE_DOT, statusMeta } from "@/lib/labels";

/**
 * The recovery pipeline.
 *
 * A funnel, not a chart: each stage is a link into the queue filtered to it, so
 * the overview is also the way in. Stages with no cases stay visible and greyed —
 * an operator needs to see that nothing is waiting on approval, not guess.
 */
export function Pipeline({ stages }: { stages: DashboardData["pipeline"] }) {
  const peak = Math.max(1, ...stages.map((s) => s.count));

  return (
    <ol className="divide-y">
      {stages.map((stage) => {
        const meta = statusMeta(stage.status);
        const empty = stage.count === 0;
        const width = Math.round((stage.count / peak) * 100);

        return (
          <li key={stage.status}>
            <Link
              href={`/cases?status=${stage.status}`}
              className={cn(
                "group grid grid-cols-[1fr_auto_auto] items-center gap-4 px-4 py-2 transition-colors hover:bg-muted/50",
                empty && "opacity-55",
              )}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span
                    className={cn("size-1.5 shrink-0 rounded-full", TONE_DOT[meta.tone])}
                    aria-hidden
                  />
                  <span className="truncate text-[12.5px] font-medium">{meta.label}</span>
                </div>
                {/* The bar is scale, not colour: one neutral fill, one accent for recovered. */}
                <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className={cn(
                      "h-full rounded-full",
                      stage.status === "RECOVERED" ? "bg-emerald-600" : "bg-brand/60",
                    )}
                    style={{ width: `${width}%` }}
                  />
                </div>
              </div>
              <span className="w-14 text-right text-[13px] font-semibold tabular-nums">
                {stage.count.toLocaleString("en-IN")}
              </span>
              <span className="w-24 text-right text-[12px] text-muted-foreground">
                <Amount value={stage.amount} compact dashIfZero />
              </span>
            </Link>
          </li>
        );
      })}
    </ol>
  );
}
