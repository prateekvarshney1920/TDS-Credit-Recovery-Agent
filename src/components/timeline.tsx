import { Chip } from "@/components/ui/chip";
import { PanelState } from "@/components/ui/panel";
import { cn } from "@/lib/utils";
import type { CaseDetail } from "@/db/views";
import { eventLabel, eventTone, TONE_DOT } from "@/lib/labels";

/**
 * The case trail.
 *
 * Every recorded event, oldest first, with the actor on each line — because the
 * point of this product is that a human approved the contact and the SYSTEM
 * derived the recovery, and the trail is where that is provable.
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
    <ol className="px-4 py-3">
      {events.map((event, index) => {
        const tone = eventTone(event.type);
        const last = index === events.length - 1;

        return (
          <li key={event.id} className="relative flex gap-3 pb-3 last:pb-0">
            {/* The rail. Drawn per-item so the last item does not trail off. */}
            {!last ? (
              <span
                className="absolute top-3.5 left-[3px] h-full w-px bg-border"
                aria-hidden
              />
            ) : null}
            <span
              className={cn(
                "relative z-10 mt-1.5 size-[7px] shrink-0 rounded-full ring-2 ring-card",
                TONE_DOT[tone],
              )}
              aria-hidden
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-[12.5px] font-medium">
                  {eventLabel(event.type)}
                </span>
                <Chip tone={event.actor === "HUMAN" ? "info" : "neutral"}>
                  {event.actor}
                </Chip>
                <span className="ml-auto font-mono text-[11px] text-muted-foreground">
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
