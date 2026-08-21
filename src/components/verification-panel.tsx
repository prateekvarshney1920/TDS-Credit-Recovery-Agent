import { ArrowDown, Check, X } from "lucide-react";
import { Amount } from "@/components/metric";
import { Chip } from "@/components/ui/chip";
import { PanelBody, PanelState } from "@/components/ui/panel";
import { cn } from "@/lib/utils";
import type { CaseDetail } from "@/db/views";
import { matchLevelLabel, outcomeLabel, verificationMeta } from "@/lib/labels";

/**
 * The recovery proof.
 *
 * Reads top to bottom as the argument it is: this is what the statement said,
 * this is what changed, this is what the *same* engine says now, and therefore
 * this much is recovered. Every figure is the one verification returned; nothing
 * on this panel is computed here.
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
          title="Not a deductor recovery"
          detail="This case is corrected in our own books, so there is no deductor credit to verify."
        />
      );
    }
    if (status === "CORRECTION_EXPECTED" || status === "VERIFICATION_PENDING") {
      return (
        <PanelState
          title="Waiting for revised tax-credit data"
          detail="The deductor says a correction was filed. Re-reconcile against the revised Form 26AS to find out whether it actually resolves the mismatch."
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
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-4 py-2">
        <Chip tone={meta.tone} dot>
          {meta.label}
        </Chip>
        <Chip>{verification.code}</Chip>
        <Chip>statement v{verification.statementVersion}</Chip>
        <span className="ml-auto font-mono text-[11px] text-muted-foreground">
          {verification.actor} · {verification.verifiedAt.replace("T", " ").slice(0, 16)}
        </span>
      </div>

      <PanelBody className="space-y-3">
        {/* ── The chain ──────────────────────────────────────────────────── */}
        <div className="space-y-1.5">
          <Step
            label="Before"
            caption={`${outcomeLabel(previous.mismatchType)} · unclaimable`}
            tone="attention"
          >
            <Pair label="26AS PAN" value={previous.pan ?? "not reported"} mono />
            <Pair label="TDS credited" value={previous.credited.display} />
            <Pair label="TDS expected" value={previous.expected.display} />
          </Step>

          <Arrow label="Deductor files a correction statement" />

          <Step
            label="After"
            caption={`Revised statement v${verification.statementVersion}`}
            tone="info"
          >
            <Pair label="26AS PAN" value={revised.pan ?? "not reported"} mono />
            <Pair label="TDS credited" value={revised.credited.display} />
            <Pair
              label="Duplicate rows"
              value={revised.duplicateCount === 0 ? "none" : String(revised.duplicateCount)}
            />
          </Step>

          <Arrow label="The same Phase 2 reconciliation engine re-runs" />

          <Step
            label="Re-reconciliation"
            caption="Engine verdict, not ours"
            tone={revised.outcome === "MATCHED" ? "success" : "attention"}
          >
            <Pair label="Outcome" value={outcomeLabel(revised.outcome)} />
            <Pair label="Match level" value={matchLevelLabel(revised.matchLevel)} />
            <Pair
              label="Confidence"
              value={`${(revised.confidence * 100).toFixed(1)}%`}
            />
          </Step>

          <Arrow label={verification.reason} />

          <div
            className={cn(
              "rounded-lg border px-4 py-3",
              recovered
                ? "border-emerald-600/35 bg-emerald-600/[0.07]"
                : "border-border bg-muted/40",
            )}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <div className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                  {recovered ? "Recovered" : "Not recovered"}
                </div>
                <div
                  className={cn(
                    "mt-0.5 text-[28px] leading-none font-semibold tracking-tight tabular-nums",
                    recovered && "text-emerald-700 dark:text-emerald-400",
                  )}
                >
                  <Amount value={amounts.verifiedRecovered} />
                </div>
              </div>
              <p className="max-w-sm text-[11.5px] leading-snug text-muted-foreground">
                {recovered
                  ? "Derived from re-reconciliation: the credit that was unclaimable is now attributable to our PAN."
                  : "Verification did not prove recovery, so nothing is recorded as recovered."}
              </p>
            </div>
          </div>
        </div>

        {/* ── The three figures, never conflated ─────────────────────────── */}
        <dl className="grid gap-3 sm:grid-cols-3">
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
          <div className="rounded-md border">
            <div className="border-b bg-muted/30 px-3 py-1.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
              Verification criteria · all eight, or no recovery
            </div>
            <ul className="divide-y">
              {verification.criteria.map((criterion) => (
                <li
                  key={criterion.id}
                  className="flex items-center gap-2.5 px-3 py-1.5 text-[12px]"
                >
                  {criterion.met ? (
                    <Check
                      className="size-3.5 shrink-0 text-emerald-700 dark:text-emerald-400"
                      aria-hidden
                    />
                  ) : (
                    <X className="size-3.5 shrink-0 text-muted-foreground/60" aria-hidden />
                  )}
                  <span
                    className={cn(
                      "tabular-nums",
                      criterion.met ? "" : "text-muted-foreground",
                    )}
                  >
                    {criterion.id}. {criterion.label}
                  </span>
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

function Step({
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
    <div className="rounded-md border bg-background px-3 py-2.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-[11px] font-semibold tracking-wide uppercase">{label}</span>
        <Chip tone={tone}>{caption}</Chip>
      </div>
      <dl className="mt-1.5 grid gap-x-6 gap-y-0.5 sm:grid-cols-3">{children}</dl>
    </div>
  );
}

function Pair({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
      <dd className={cn("text-[12.5px] tabular-nums", mono && "font-mono text-[12px]")}>
        {value}
      </dd>
    </div>
  );
}

function Arrow({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-2 pl-3">
      <ArrowDown className="size-3 shrink-0 text-muted-foreground/60" aria-hidden />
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
    <div className="rounded-md border px-3 py-2">
      <dt className="text-[11px] tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 text-[15px] font-semibold tabular-nums",
          tone === "success" && "text-emerald-700 dark:text-emerald-400",
        )}
      >
        {value}
      </dd>
    </div>
  );
}
