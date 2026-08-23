import { ArrowDown, Check, ShieldCheck, X } from "lucide-react";
import { Amount } from "@/components/metric";
import { Chip } from "@/components/ui/chip";
import { Eyebrow, PanelBody, PanelState } from "@/components/ui/panel";
import { cn } from "@/lib/utils";
import type { CaseDetail } from "@/db/views";
import { matchLevelLabel, outcomeLabel, verificationMeta } from "@/lib/labels";

/**
 * The proof of recovery.
 *
 * Reads top to bottom as the argument it is: this is what the statement said,
 * this is what changed, this is what the *same* engine says now, and therefore
 * this much is recovered. Every figure is the one verification returned — nothing
 * on this panel is computed here, and success styling appears only when the
 * backend says the case is recovered.
 */
export function VerificationPanel({
  detail,
  verifyAction,
  simulateAction,
}: {
  detail: CaseDetail;
  verifyAction?: React.ReactNode;
  simulateAction?: React.ReactNode;
}) {
  const { verification, status, recoveryTrack } = detail;

  if (!verification) {
    if (recoveryTrack !== "DEDUCTOR_RECOVERY") {
      return (
        <PanelState
          title="Internal correction — nothing to verify"
          detail="This case is corrected in our own books, so there is no deductor credit to re-reconcile."
        />
      );
    }
    if (status === "CORRECTION_EXPECTED" || status === "VERIFICATION_PENDING") {
      return (
        <PanelState
          title="Waiting for revised tax-credit data"
          detail="The deductor reports a correction was filed. Re-reconcile against the revised Form 26AS to find out whether it actually resolves the mismatch."
          action={verifyAction}
        />
      );
    }
    return (
      <PanelState
        title="Nothing verified yet"
        detail="Verification runs once the deductor reports a correction. It re-runs the same reconciliation engine over the revised statement — recovery is never asserted."
        action={simulateAction ?? verifyAction}
      />
    );
  }

  const meta = verificationMeta(verification.status);
  const recovered = verification.status === "VERIFIED_RECOVERED";
  const { previous, revised, amounts } = verification;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface-sunken px-4 py-2">
        <Chip tone={meta.tone} dot>
          {meta.label}
        </Chip>
        <Chip>{verification.code}</Chip>
        <Chip>Statement v{verification.statementVersion}</Chip>
        <span className="ml-auto font-mono text-[11px] text-muted-foreground">
          {verification.actor} ·{" "}
          {verification.verifiedAt.replace("T", " ").slice(0, 16)}
        </span>
      </div>

      <PanelBody className="space-y-3.5">
        {/* ── Before → correction → after → engine verdict ────────────────── */}
        <div className="space-y-1.5">
          <Stage
            label="Original 26AS"
            caption={`${outcomeLabel(previous.mismatchType)} · unclaimable`}
            tone="attention"
          >
            <Pair label="26AS PAN" value={previous.pan ?? "not reported"} mono />
            <Pair label="TDS credited" value={previous.credited.display} emphasis />
            <Pair label="TDS expected" value={previous.expected.display} />
          </Stage>

          <Connector label="Deductor files a correction statement" />

          <Stage
            label="Revised 26AS"
            caption={`Statement v${verification.statementVersion}`}
            tone="info"
          >
            <Pair label="26AS PAN" value={revised.pan ?? "not reported"} mono />
            <Pair label="TDS credited" value={revised.credited.display} emphasis />
            <Pair
              label="Duplicate rows"
              value={revised.duplicateCount === 0 ? "none" : String(revised.duplicateCount)}
            />
          </Stage>

          <Connector label="The same Phase 2 reconciliation engine re-runs" />

          <Stage
            label="Re-reconciliation"
            caption="Engine verdict, not ours"
            tone={revised.outcome === "MATCHED" ? "success" : "attention"}
          >
            <Pair label="Outcome" value={outcomeLabel(revised.outcome)} emphasis />
            <Pair label="Match level" value={matchLevelLabel(revised.matchLevel)} />
            <Pair label="Confidence" value={`${(revised.confidence * 100).toFixed(1)}%`} />
          </Stage>

          <Connector label={verification.reason} />

          {/* ── The conclusion ───────────────────────────────────────────── */}
          <div
            className={cn(
              "rounded-lg border px-4 py-4",
              recovered
                ? "animate-settle border-success-border bg-success-subtle"
                : "border-border bg-surface-sunken",
            )}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <Eyebrow className={recovered ? "text-success/80" : undefined}>
                  {recovered ? "Recovered" : "Not recovered"}
                </Eyebrow>
                <div
                  className={cn(
                    "mt-1 flex items-center gap-2 text-[28px] leading-none font-semibold tracking-tight tabular-nums",
                    recovered && "text-success",
                  )}
                >
                  {recovered ? (
                    <ShieldCheck className="size-6 shrink-0" aria-hidden />
                  ) : null}
                  <Amount value={amounts.verifiedRecovered} />
                </div>
              </div>
              <p className="max-w-sm text-[11.5px] leading-snug text-muted-foreground">
                {recovered
                  ? "Verified through deterministic re-reconciliation. The credit that was unclaimable is now attributable to our PAN."
                  : "Verification did not prove recovery, so nothing is recorded as recovered."}
              </p>
            </div>
          </div>
        </div>

        {/* ── The three figures, never conflated ─────────────────────────── */}
        <dl className="grid gap-2.5 sm:grid-cols-3">
          <Figure label="Identified gap" value={amounts.identifiedGap.display} />
          <Figure
            label="Verified recovered"
            value={amounts.verifiedRecovered.display}
            tone={recovered ? "success" : "neutral"}
          />
          <Figure label="Remaining" value={amounts.remaining.display} />
        </dl>

        {/* ── The criteria ──────────────────────────────────────────────── */}
        {verification.criteria.length > 0 ? (
          <div className="overflow-hidden rounded-lg border border-border">
            <div className="border-b border-border bg-surface-sunken px-3 py-1.5">
              <Eyebrow>Verification criteria · all eight, or no recovery</Eyebrow>
            </div>
            <ul className="divide-y divide-border/70">
              {verification.criteria.map((criterion) => (
                <li
                  key={criterion.id}
                  className="flex items-center gap-2.5 px-3 py-1.5 text-[12px]"
                >
                  {criterion.met ? (
                    <Check className="size-3.5 shrink-0 text-success" aria-hidden />
                  ) : (
                    <X className="size-3.5 shrink-0 text-muted-foreground/50" aria-hidden />
                  )}
                  <span className={criterion.met ? "" : "text-muted-foreground"}>
                    <span className="tabular-nums">{criterion.id}.</span>{" "}
                    {criterion.label}
                  </span>
                  <span className="sr-only">{criterion.met ? "met" : "not met"}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <p className="font-mono text-[11px] leading-relaxed text-muted-foreground">
          {verification.evidenceSummary}
        </p>

        {!recovered && verifyAction ? <div>{verifyAction}</div> : null}
      </PanelBody>
    </>
  );
}

function Stage({
  label,
  caption,
  tone,
  children,
}: {
  label: string;
  caption: string;
  tone: "attention" | "info" | "success";
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border bg-surface px-4 py-3">
      <div className="flex flex-wrap items-baseline gap-2">
        <Eyebrow>{label}</Eyebrow>
        <Chip tone={tone}>{caption}</Chip>
      </div>
      <dl className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-3">{children}</dl>
    </div>
  );
}

function Pair({
  label,
  value,
  mono = false,
  emphasis = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
  emphasis?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "tabular-nums",
          mono ? "font-mono text-[12px]" : "text-[12.5px]",
          emphasis && "font-semibold",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

function Connector({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 pl-3.5">
      <ArrowDown className="size-3 shrink-0 text-muted-foreground/50" aria-hidden />
      <span className="text-[11.5px] text-muted-foreground">{label}</span>
    </div>
  );
}

function Figure({
  label,
  value,
  tone = "neutral",
}: {
  label: string;
  value: string;
  tone?: "neutral" | "success";
}) {
  return (
    <div
      className={cn(
        "rounded-lg border px-3.5 py-2.5",
        tone === "success"
          ? "border-success-border bg-success-subtle"
          : "border-border",
      )}
    >
      <dt>
        <Eyebrow className={tone === "success" ? "text-success/80" : undefined}>
          {label}
        </Eyebrow>
      </dt>
      <dd
        className={cn(
          "mt-1 text-[15px] font-semibold tabular-nums",
          tone === "success" && "text-success",
        )}
      >
        {value}
      </dd>
    </div>
  );
}
