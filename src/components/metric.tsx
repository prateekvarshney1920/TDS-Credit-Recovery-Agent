import { cn } from "@/lib/utils";
import type { Money } from "@/db/views";
import { Eyebrow } from "@/components/ui/panel";
import { TONE_TEXT, type Tone } from "@/lib/labels";

/**
 * A KPI tile: label, figure, and one line of context.
 *
 * `caveat` is not decoration — it is where the label stays honest. "Potential
 * Recovery" carries "unclaimable credits identified" underneath it, every time,
 * so the figure can never be read as money in the bank.
 */
export function Metric({
  label,
  value,
  caveat,
  detail,
  tone = "neutral",
  emphasis = false,
  delayMs = 0,
}: {
  label: string;
  value: string;
  caveat?: string;
  detail?: React.ReactNode;
  tone?: Tone;
  emphasis?: boolean;
  /** Stagger, so a row of tiles arrives as a sequence rather than a flash. */
  delayMs?: number;
}) {
  return (
    <div
      className={cn(
        "lift animate-rise flex flex-col rounded-xl border border-border bg-surface px-5 py-4 shadow-[var(--shadow-card)]",
        emphasis && "border-success-border bg-success-subtle",
      )}
      style={{ "--delay": `${delayMs}ms` } as React.CSSProperties}
    >
      <Eyebrow>{label}</Eyebrow>
      <div
        className={cn(
          "mt-2 text-[30px] leading-none font-semibold tracking-[-0.02em] tabular-nums",
          tone !== "neutral" && TONE_TEXT[tone],
        )}
      >
        {value}
      </div>
      {caveat ? (
        <div className="mt-2 text-[11.5px] leading-snug text-muted-foreground">
          {caveat}
        </div>
      ) : null}
      {detail ? (
        <div className="mt-auto pt-3 text-[11.5px] leading-snug">{detail}</div>
      ) : null}
    </div>
  );
}

/**
 * A compact figure, for the case summary strip. Same vocabulary as the KPI tile
 * at two-thirds the size, so the two read as one system.
 */
export function MiniMetric({
  label,
  value,
  hint,
  tone = "neutral",
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: Tone;
}) {
  return (
    <div className="min-w-0 px-5 py-3">
      <Eyebrow>{label}</Eyebrow>
      <div
        className={cn(
          "mt-1 truncate text-[15.5px] leading-tight font-semibold tabular-nums",
          tone !== "neutral" && TONE_TEXT[tone],
        )}
      >
        {value}
      </div>
      {hint ? (
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{hint}</div>
      ) : null}
    </div>
  );
}

/**
 * An amount. Always tabular-numeral and right-alignable, and it renders a dash
 * for zero wherever a zero would read as a claim.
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
