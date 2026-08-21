import { Amount } from "@/components/metric";
import { Chip } from "@/components/ui/chip";
import { Field, PanelBody, PanelState } from "@/components/ui/panel";
import { cn } from "@/lib/utils";
import type { CaseDetail, EvidenceSignalView } from "@/db/views";
import { signalFieldLabel, signalMeta, trackLabel, TONE_TEXT } from "@/lib/labels";

/**
 * The authoritative evidence: our ledger against Form 26AS, field by field.
 *
 * Two things the layout has to make unmissable — which side a value came from,
 * and which fields disagree. Hence the two labelled columns and a verdict chip
 * per row, rather than a diff the reader has to decode.
 */
export function EvidenceComparison({ detail }: { detail: CaseDetail }) {
  const { ledger, taxCredit, evidence } = detail;

  /**
   * The engine's own verdict per field, keyed by its signal name.
   *
   * The comparison rows defer to this rather than comparing the two displayed
   * strings: "Q3 · FY 2024-25" and "Q3 · AY 2025-26" are the *same* period, and a
   * naive string diff would report a mismatch the engine never found.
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
      {/* Header rail naming the two sources. Everything below inherits it. */}
      <div className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-3 border-b bg-muted/30 px-4 py-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
        <span>Field</span>
        <span>Our ledger</span>
        <span>Form 26AS</span>
        <span className="text-right">Verdict</span>
      </div>

      <ul className="divide-y">
        {/* The identity and amount rows, straight from the persisted rows. */}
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

      {/* The engine's own per-signal verdicts, when a candidate was compared. */}
      {evidence.length > 0 ? (
        <div className="border-t">
          <div className="border-b bg-muted/30 px-4 py-2 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
            Engine signals · {evidence.length} compared
          </div>
          <ul className="divide-y">
            {evidence.map((signal) => {
              const meta = signalMeta(signal.result);
              return (
                <li
                  key={`${signal.field}-${signal.result}`}
                  className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,2fr)_auto] items-baseline gap-3 px-4 py-1.5"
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
        </div>
      ) : null}

      {/* Reference identifiers, kept out of the comparison so they don't compete. */}
      <PanelBody className="grid gap-x-8 gap-y-0 border-t bg-muted/20 sm:grid-cols-2">
        <Field label="Transaction reference" mono>
          {ledger.txnRef}
        </Field>
        <Field label="Invoice" mono>
          {ledger.invoiceNo}
        </Field>
        <Field label="TDS rate applied">
          {(ledger.tdsRateBps / 100).toFixed(2)}%
        </Field>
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
}: {
  label: string;
  ledgerValue: string;
  creditValue: string | null;
  signal?: EvidenceSignalView;
  mono?: boolean;
  neutral?: boolean;
}) {
  const missing = creditValue === null;

  // The engine's verdict wins wherever it has one; a string diff is only the
  // fallback for fields it did not score (or when there is no candidate at all).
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

  return (
    <li className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-baseline gap-3 px-4 py-2">
      <span className="text-[12px] text-muted-foreground">{label}</span>
      <span className={cn("text-[12.5px] tabular-nums", mono && "font-mono text-[12px]")}>
        {ledgerValue}
      </span>
      <span
        className={cn(
          "text-[12.5px] tabular-nums",
          mono && "font-mono text-[12px]",
          missing && "text-muted-foreground italic",
          !missing && !neutral && disagrees && "font-medium " + TONE_TEXT.attention,
        )}
      >
        {creditValue ?? "not reported"}
      </span>
      <span className="text-right">
        {verdict ? <Chip tone={tone}>{verdict}</Chip> : null}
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
          <div className="text-[11.5px] tracking-wide text-muted-foreground uppercase">
            Recovery probability
          </div>
          <div className="mt-0.5 flex items-baseline gap-2">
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
          <div className="text-[11.5px] tracking-wide text-muted-foreground uppercase">
            Priority score
          </div>
          <div className="mt-0.5 text-[22px] leading-none font-semibold tabular-nums">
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
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
            {scoring.priorityFactors.map((factor, index) => (
              <div
                key={factor.key}
                className={cn(
                  index % 2 === 0 ? "bg-brand/70" : "bg-brand/40",
                  "h-full",
                )}
                style={{ width: `${total > 0 ? (factor.value / total) * 100 : 0}%` }}
                title={`${factor.key}: ${factor.value}`}
              />
            ))}
          </div>
          <dl className="mt-2 space-y-0">
            {scoring.priorityExplanation.map((line) => (
              <div key={line} className="flex gap-2 py-0.5 text-[12px]">
                <span className="text-muted-foreground">·</span>
                <span className="text-muted-foreground">{line}</span>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      <dl className="grid gap-x-8 sm:grid-cols-2">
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
        <p className="rounded border bg-muted/40 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
          {detail.eligibilityReason}
        </p>
      ) : null}
    </PanelBody>
  );
}
