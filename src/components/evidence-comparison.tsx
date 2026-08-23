import { Check, Minus, X } from "lucide-react";
import { Amount } from "@/components/metric";
import { Chip } from "@/components/ui/chip";
import { Eyebrow, Field, PanelBody, PanelState } from "@/components/ui/panel";
import { cn } from "@/lib/utils";
import type { CaseDetail, EvidenceSignalView } from "@/db/views";
import { signalFieldLabel, signalMeta, trackLabel, TONE_TEXT } from "@/lib/labels";

/**
 * The authoritative evidence: our ledger against Form 26AS, field by field.
 *
 * Two things the layout must make unmissable — which side a value came from, and
 * which field disagrees. Hence two labelled columns and a verdict per row, with
 * an icon and a word alongside the colour so the status never depends on colour
 * alone. Matched rows stay quiet; the mismatch is the only thing that shouts.
 */
export function EvidenceComparison({ detail }: { detail: CaseDetail }) {
  const { ledger, taxCredit, evidence } = detail;

  /**
   * The engine's own verdict per field.
   *
   * The rows defer to this rather than diffing the two displayed strings:
   * "Q3 · FY 2024-25" and "Q3 · AY 2025-26" are the *same* period, and a naive
   * comparison would report a mismatch the engine never found.
   */
  const verdictByField = new Map(evidence.map((signal) => [signal.field, signal]));

  if (!ledger) {
    return (
      <PanelState
        title="No ledger row on this case"
        detail="This case was opened against a Form 26AS entry with no counterpart in our books."
      />
    );
  }

  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-3 border-b border-border bg-surface-sunken px-4 py-2">
        <Eyebrow>Field</Eyebrow>
        <Eyebrow className="text-foreground/70">Our ledger</Eyebrow>
        <Eyebrow className="text-foreground/70">Form 26AS</Eyebrow>
        <Eyebrow className="text-right">Status</Eyebrow>
      </div>

      <ul className="divide-y divide-border/70">
        <Row
          label="Deductee PAN"
          ledgerValue={ledger.deducteePan}
          creditValue={taxCredit?.deducteePan ?? null}
          signal={verdictByField.get("pan")}
          mono
        />
        <Row
          label="Deductor TAN"
          ledgerValue={ledger.deductorTan}
          creditValue={taxCredit?.deductorTan ?? null}
          signal={verdictByField.get("tan")}
          mono
        />
        <Row
          label="TDS amount"
          ledgerValue={ledger.tdsExpected.display}
          creditValue={taxCredit?.tdsCredited.display ?? null}
          signal={verdictByField.get("tds")}
          emphasis
        />
        <Row
          label="Gross amount"
          ledgerValue={ledger.gross.display}
          creditValue={taxCredit?.grossReported.display ?? null}
          signal={verdictByField.get("gross")}
        />
        <Row
          label="Transaction date"
          ledgerValue={ledger.paymentDate}
          creditValue={taxCredit?.creditDate ?? null}
          signal={verdictByField.get("date")}
          mono
        />
        <Row
          label="Period"
          ledgerValue={`Q${ledger.quarter} · FY ${ledger.financialYear}`}
          creditValue={
            taxCredit ? `Q${taxCredit.quarter} · AY ${taxCredit.assessmentYear}` : null
          }
          signal={verdictByField.get("period")}
        />
        <Row
          label="Section"
          ledgerValue={ledger.section}
          creditValue={taxCredit?.section ?? null}
          signal={verdictByField.get("section")}
          mono
        />
        <Row
          label="Filing status"
          ledgerValue="—"
          creditValue={taxCredit?.filingStatus ?? null}
          mono
          neutral
        />
      </ul>

      {evidence.length > 0 ? (
        <details className="border-t border-border">
          <summary className="cursor-pointer px-4 py-2 text-[11.5px] text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
            Engine signals · {evidence.length} fields compared
          </summary>
          <ul className="divide-y divide-border/70 border-t border-border">
            {evidence.map((signal) => {
              const meta = signalMeta(signal.result);
              return (
                <li
                  key={`${signal.field}-${signal.result}`}
                  className="grid grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)_auto] items-baseline gap-3 px-4 py-1.5"
                >
                  <span className="text-[12px] font-medium">
                    {signalFieldLabel(signal.field)}
                  </span>
                  <span className="text-[12px] text-muted-foreground">
                    {signal.detail}
                  </span>
                  <Chip tone={meta.tone}>{meta.label}</Chip>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}

      {/* Reference identifiers, kept out of the comparison so they don't compete. */}
      <PanelBody className="grid gap-x-8 gap-y-0 border-t border-border bg-surface-sunken sm:grid-cols-2">
        <Field label="Transaction reference" mono>
          {ledger.txnRef}
        </Field>
        <Field label="Invoice" mono>
          {ledger.invoiceNo}
        </Field>
        <Field label="TDS rate applied">{(ledger.tdsRateBps / 100).toFixed(2)}%</Field>
        <Field label="26AS statement reference" mono>
          {taxCredit?.statementId ?? "—"}
        </Field>
      </PanelBody>
    </>
  );
}

function Row({
  label,
  ledgerValue,
  creditValue,
  signal,
  mono = false,
  neutral = false,
  emphasis = false,
}: {
  label: string;
  ledgerValue: string;
  creditValue: string | null;
  signal?: EvidenceSignalView;
  mono?: boolean;
  neutral?: boolean;
  /** The money row, given slightly heavier type. */
  emphasis?: boolean;
}) {
  const missing = creditValue === null;

  // The engine's verdict wins wherever it has one; a string diff is only the
  // fallback for fields it did not score, or when there was no candidate at all.
  const engine = signal ? signalMeta(signal.result) : null;
  const agrees = !missing && creditValue === ledgerValue;
  const disagrees = engine
    ? engine.tone === "attention" || engine.tone === "warning"
    : !missing && !agrees;

  const tone = neutral || missing
    ? "neutral"
    : engine
      ? engine.tone
      : agrees
        ? "success"
        : "attention";

  const verdict = neutral
    ? null
    : missing
      ? "Not reported"
      : engine
        ? engine.label
        : agrees
          ? "Match"
          : "Mismatch";

  // Icon + word + colour: three cues, so none of them is load-bearing alone.
  const Icon = neutral || missing ? Minus : disagrees ? X : Check;

  return (
    <li
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-baseline gap-3 px-4 py-2",
        disagrees && !neutral && "bg-danger-subtle/40",
      )}
    >
      <span className="text-[12px] text-muted-foreground">{label}</span>
      <span
        className={cn(
          "tabular-nums",
          mono ? "font-mono text-[12px]" : "text-[12.5px]",
          emphasis && "text-[13px] font-semibold",
        )}
      >
        {ledgerValue}
      </span>
      <span
        className={cn(
          "tabular-nums",
          mono ? "font-mono text-[12px]" : "text-[12.5px]",
          emphasis && "text-[13px] font-semibold",
          missing && "text-muted-foreground italic",
          !missing && !neutral && disagrees && `font-semibold ${TONE_TEXT.attention}`,
        )}
      >
        {creditValue ?? "not reported"}
      </span>
      <span className="flex items-center justify-end">
        {verdict ? (
          <Chip tone={tone}>
            <Icon className="size-3" aria-hidden />
            {verdict}
          </Chip>
        ) : null}
      </span>
    </li>
  );
}

/** Recovery intelligence: the Phase 3 numbers, displayed and never recomputed. */
export function RecoveryIntelligence({ detail }: { detail: CaseDetail }) {
  const { scoring, amounts } = detail;
  const total = scoring.priorityScore ?? 0;

  return (
    <PanelBody className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Eyebrow>Recovery probability</Eyebrow>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-[22px] leading-none font-semibold tabular-nums">
              {scoring.recoveryProbability === null
                ? "—"
                : `${Math.round(scoring.recoveryProbability * 100)}%`}
            </span>
            {scoring.recoveryConfidence !== null ? (
              <span className="text-[11.5px] text-muted-foreground">
                confidence {Math.round(scoring.recoveryConfidence * 100)}%
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
            A prototype estimate from deductor history and case shape — not a
            statistically validated production probability.
          </p>
        </div>

        <div>
          <Eyebrow>Priority score</Eyebrow>
          <div className="mt-1 text-[22px] leading-none font-semibold tabular-nums">
            {scoring.priorityScore ?? "—"}
            <span className="text-[13px] font-normal text-muted-foreground"> / 100</span>
          </div>
          <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
            Five integer factors that sum to exactly the total.
          </p>
        </div>
      </div>

      {scoring.priorityFactors.length > 0 ? (
        <div>
          {/* A stacked bar makes "sums to the total" visible rather than claimed. */}
          <div
            className="flex h-1.5 w-full overflow-hidden rounded-full bg-secondary"
            aria-hidden
          >
            {scoring.priorityFactors.map((factor, index) => (
              <div
                key={factor.key}
                className={cn("h-full", index % 2 === 0 ? "bg-brand/70" : "bg-brand/40")}
                style={{ width: `${total > 0 ? (factor.value / total) * 100 : 0}%` }}
                title={`${factor.key}: ${factor.value}`}
              />
            ))}
          </div>
          <ul className="mt-2 space-y-0.5">
            {scoring.priorityExplanation.map((line) => (
              <li
                key={line}
                className="flex gap-2 text-[11.5px] leading-snug text-muted-foreground"
              >
                <span aria-hidden>·</span>
                <span>{line}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <dl className="grid gap-x-8 border-t border-border pt-2 sm:grid-cols-2">
        <Field label="Recovery track">{trackLabel(detail.recoveryTrack)}</Field>
        <Field label="Recoverable">
          <Amount value={amounts.potentialRecovery} dashIfZero />
        </Field>
        <Field label="Case age">{detail.ageDays} days</Field>
        <Field label="Match confidence">
          {(detail.matchConfidence * 100).toFixed(1)}%
        </Field>
      </dl>

      {detail.eligibilityReason ? (
        <p className="rounded border border-border bg-surface-sunken px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
          {detail.eligibilityReason}
        </p>
      ) : null}
    </PanelBody>
  );
}
