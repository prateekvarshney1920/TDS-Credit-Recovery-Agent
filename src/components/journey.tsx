import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The case journey: DETECT → INVESTIGATE → ACT → VERIFY → RECOVER.
 *
 * The single most useful thing on the workspace, because it answers "how far has
 * this got, and what is left" before any number is read. Completed phases are
 * quietly ticked, the current one is highlighted, and the rest stay muted — so
 * progress is legible without colour doing all the work.
 */
const PHASES: Array<{ label: string; statuses: string[] }> = [
  { label: "Detect", statuses: ["DETECTED"] },
  { label: "Investigate", statuses: ["INVESTIGATING", "ACTION_REQUIRED"] },
  {
    label: "Act",
    statuses: ["APPROVAL_PENDING", "CONTACTED", "AWAITING_RESPONSE", "DISPUTED", "ESCALATED"],
  },
  { label: "Verify", statuses: ["CORRECTION_EXPECTED", "VERIFICATION_PENDING"] },
  { label: "Recover", statuses: ["RECOVERED"] },
];

/** Statuses that sit outside the happy path; the rail shows no position for them. */
const OFF_PATH = new Set([
  "MANUAL_REVIEW",
  "WRITTEN_OFF",
  "NO_ACTION_NEEDED",
  "RECOVERY_FAILED",
]);

export function Journey({ status }: { status: string }) {
  const current = PHASES.findIndex((p) => p.statuses.includes(status));
  const offPath = OFF_PATH.has(status) || current === -1;

  return (
    <ol
      className="flex items-stretch overflow-x-auto [contain:paint]"
      aria-label="Recovery journey"
    >
      {PHASES.map((phase, index) => {
        const done = !offPath && index < current;
        const active = !offPath && index === current;
        const isRecover = phase.label === "Recover";

        return (
          <li
            key={phase.label}
            aria-current={active ? "step" : undefined}
            className={cn(
              "animate-fade flex min-w-0 flex-1 items-center gap-2 px-4 py-2.5",
              index > 0 && "border-l border-border",
              active && (isRecover ? "bg-success-subtle" : "bg-brand-subtle"),
            )}
            style={{ "--delay": `${index * 55}ms` } as React.CSSProperties}
          >
            <span
              className={cn(
                "flex size-[18px] shrink-0 items-center justify-center rounded-full text-[10px] font-semibold transition-colors duration-200",
                done && "bg-success/12 text-success",
                active && !isRecover && "bg-brand text-brand-foreground",
                active && isRecover && "bg-success text-white",
                !done && !active && "bg-secondary text-muted-foreground/60",
              )}
              aria-hidden
            >
              {done || (active && isRecover) ? (
                <Check className="size-3" strokeWidth={3} />
              ) : (
                index + 1
              )}
            </span>
            <span
              className={cn(
                "min-w-0 truncate text-[11.5px]",
                active
                  ? cn("font-semibold", isRecover ? "text-success" : "text-brand")
                  : done
                    ? "font-medium text-foreground/70"
                    : "text-muted-foreground/70",
              )}
            >
              {phase.label}
            </span>
          </li>
        );
      })}

      {offPath ? (
        <li className="flex shrink-0 items-center border-l border-border px-4 py-2.5 text-[11.5px] text-muted-foreground">
          Off the standard path
        </li>
      ) : null}
    </ol>
  );
}
