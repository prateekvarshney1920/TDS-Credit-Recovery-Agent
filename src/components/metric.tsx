import { cn } from "@/lib/utils";
import type { Money } from "@/db/views";
import { TONE_TEXT, type Tone } from "@/lib/labels";

/**
 * A KPI tile.
 *
 * `caveat` is not decoration — it is where the label stays honest. "Potential
 * Recovery" carries "identified, not recovered" underneath it, every time.
 */
export function Metric({
  label,
  value,
  caveat,
  detail,
  tone = "neutral",
  emphasis = false,
}: {
  label: string;
  value: string;
  caveat?: string;
  detail?: React.ReactNode;
  tone?: Tone;
  emphasis?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-1 rounded-lg border bg-card px-4 py-3.5",
        emphasis && "border-emerald-600/30 bg-emerald-600/[0.04]",
      )}
    >
      <span className="text-[11.5px] font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
      <div
        className={cn(
          "text-[26px] leading-none font-semibold tracking-tight tabular-nums",
          tone !== "neutral" && TONE_TEXT[tone],
        )}
      >
        {value}
      </div>
      {caveat ? (
        <div className="text-[11px] leading-snug text-muted-foreground">{caveat}</div>
      ) : null}
      {detail ? <div className="mt-0.5 text-[11.5px]">{detail}</div> : null}
    </div>
  );
}

/**
 * An amount. Always tabular-numeral and right-alignable, and it renders a dash
 * for zero rather than "₹0" wherever a zero would read as a claim.
 */
export function Amount({
  value,
  compact = false,
  dashIfZero = false,
  className,
}: {
  value: Money;
  compact?: boolean;
  dashIfZero?: boolean;
  className?: string;
}) {
  if (dashIfZero && value.isZero) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <span className={cn("tabular-nums whitespace-nowrap", className)}>
      {compact ? value.compact : value.display}
    </span>
  );
}
