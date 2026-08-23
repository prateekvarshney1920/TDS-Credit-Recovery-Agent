import Link from "next/link";
import { Amount } from "@/components/metric";
import { Eyebrow } from "@/components/ui/panel";
import { cn } from "@/lib/utils";
import type { DashboardData } from "@/db/views";
import { TONE_DOT, statusMeta } from "@/lib/labels";

/**
 * The recovery pipeline, as the journey it is.
 *
 * Grouped into the five phases the product is about — detect, investigate, act,
 * verify, recover — because "where are my cases?" is a question about the phase,
 * not about the enum. Each stage links into the queue filtered to it, so the
 * overview is also the way in, and empty stages stay visible: an operator needs
 * to *see* that nothing is waiting on approval, not infer it from an absence.
 */
export function Pipeline({
  phases,
  peakCount,
}: {
  phases: DashboardData["phases"];
  /** The largest stage count in the run, so bar widths share one scale. */
  peakCount: number;
}) {
  const peak = Math.max(1, peakCount);

  return (
    <div className="overflow-x-auto [contain:paint]">
      <ol className="flex min-w-[880px]">
        {phases.map((phase, phaseIndex) => {
          const members = phase.stages;
          const total = phase.total;
          const isRecover = phase.label === "Recover";

          return (
            <li
              key={phase.label}
              className={cn(
                "min-w-0 flex-1 px-5 py-4",
                phaseIndex > 0 && "border-l border-border",
              )}
            >
              <div className="flex items-baseline justify-between gap-2">
                <Eyebrow
                  className={cn(isRecover && total > 0 && "text-success/80")}
                >
                  {phase.label}
                </Eyebrow>
                <span
                  className={cn(
                    "text-[19px] leading-none font-semibold tabular-nums",
                    isRecover && total > 0 && "text-success",
                  )}
                >
                  {total.toLocaleString("en-IN")}
                </span>
              </div>

              {/* One bar per stage inside the phase, so detail is not lost. */}
              <ul className="mt-3 space-y-1.5">
                {members.map((stage, index) => {
                  const meta = statusMeta(stage.status);
                  const width = Math.max(2, Math.round((stage.count / peak) * 100));
                  const empty = stage.count === 0;

                  return (
                    <li key={stage.status}>
                      <Link
                        href={`/cases?status=${stage.status}`}
                        className={cn(
                          "group block rounded-md px-1.5 py-1 -mx-1.5 transition-colors duration-150",
                          "focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
                          "hover:bg-surface-sunken",
                          empty && "opacity-55 hover:opacity-100",
                        )}
                      >
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              TONE_DOT[meta.tone],
                            )}
                            aria-hidden
                          />
                          <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                            {meta.label}
                          </span>
                          <span className="shrink-0 text-[11px] font-medium tabular-nums">
                            {stage.count.toLocaleString("en-IN")}
                          </span>
                        </div>
                        <span
                          className="mt-1 block h-[3px] w-full overflow-hidden rounded-full bg-secondary"
                          aria-hidden
                        >
                          <span
                            className={cn(
                              "animate-bar block h-full rounded-full",
                              isRecover ? "bg-success" : "bg-brand/60",
                            )}
                            style={{
                              width: `${width}%`,
                              "--delay": `${phaseIndex * 60 + index * 40}ms`,
                            } as React.CSSProperties}
                          />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>

              <div className="mt-2.5 text-[11px] text-muted-foreground tabular-nums">
                <Amount value={phase.amount} compact dashIfZero />
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
