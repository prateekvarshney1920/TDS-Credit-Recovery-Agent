import { Check } from "lucide-react";
import { Chip } from "@/components/ui/chip";
import { PanelState } from "@/components/ui/panel";
import { cn } from "@/lib/utils";
import type { CaseDetail } from "@/db/views";
import { eventLabel, eventTone, TONE_DOT } from "@/lib/labels";

/**
 * The case trail.
 *
 * Every recorded event, oldest first, with the actor on each line — because the
 * point of this product is that a *human* approved the contact and the SYSTEM
 * derived the recovery, and the trail is where that becomes provable. The most
 * recent event is highlighted as the current position in the workflow.
 */
export function Timeline({ events }: { events: CaseDetail["events"] }) {
  if (events.length === 0) {
    return (
      <PanelState
        title="No events yet"
        detail="Events are recorded as the case moves. Nothing here is inferred after the fact."
      />
    );
  }

  return (
    <ol className="px-5 py-4">
      {events.map((event, index) => {
        const tone = eventTone(event.type);
        const last = index === events.length - 1;
        const current = last;

        return (
          <li
            key={event.id}
            className="animate-fade relative flex gap-3 pb-3.5 last:pb-0"
            style={{ "--delay": `${300 + index * 45}ms` } as React.CSSProperties}
          >
            {/* The rail, drawn per item so the final entry does not trail off. */}
            {!last ? (
              <span
                className="absolute top-4 left-[7px] h-full w-px bg-border"
                aria-hidden
              />
            ) : null}

            <span
              className={cn(
                "relative z-10 mt-0.5 flex size-[15px] shrink-0 items-center justify-center rounded-full",
                current
                  ? "bg-brand ring-4 ring-brand-subtle"
                  : "bg-surface ring-1 ring-border",
              )}
              aria-hidden
            >
              {current ? (
                <span className="size-1.5 rounded-full bg-brand-foreground" />
              ) : tone === "success" ? (
                <Check className="size-2.5 text-success" strokeWidth={3} />
              ) : (
                <span className={cn("size-1.5 rounded-full", TONE_DOT[tone])} />
              )}
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <span
                  className={cn(
                    "text-[12.5px]",
                    current ? "font-semibold" : "font-medium text-foreground/80",
                  )}
                >
                  {eventLabel(event.type)}
                </span>
                <Chip tone={event.actor === "HUMAN" ? "info" : "neutral"}>
                  {event.actor}
                </Chip>
                {current ? <Chip tone="info">Current</Chip> : null}
                <span className="ml-auto font-mono text-[11px] text-muted-foreground tabular-nums">
                  {event.ts.replace("T", " ").slice(0, 16)}
                </span>
              </div>
              <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">
                {event.summary}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
