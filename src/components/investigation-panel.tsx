import { ArrowRight, CircleAlert, Sparkles } from "lucide-react";
import { Chip } from "@/components/ui/chip";
import { Eyebrow, PanelBody, PanelState } from "@/components/ui/panel";
import type { CaseDetail } from "@/db/views";
import { actionLabel, signalFieldLabel } from "@/lib/labels";

/**
 * The AI Investigator's finding.
 *
 * Deliberately styled as analysis, not as a chat: a provenance rail across the
 * top, prose in sections, and the recommended action as the one prominent
 * element. Every amount and identifier on this page comes from the deterministic
 * engine, and the rail exists so a reader is never in doubt which is which.
 */
export function InvestigationPanel({
  detail,
  investigateAction,
}: {
  detail: CaseDetail;
  investigateAction?: React.ReactNode;
}) {
  const { investigation } = detail;

  if (!investigation) {
    return (
      <PanelState
        title="Investigation not yet completed"
        detail="The deterministic engine has already classified this case. Run the investigator for a written explanation of the evidence and a recommended remedy."
        action={investigateAction}
      />
    );
  }

  if (!investigation.result) {
    return (
      <PanelState
        title="Investigation requires review"
        tone="error"
        detail={
          investigation.validationReason ||
          "The guardrails rejected the model output, so no finding is shown. Nothing was accepted into the case."
        }
        action={investigateAction}
      />
    );
  }

  const { finding, evidence, recovery, uncertainty } = investigation.result;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b border-brand-border bg-brand-subtle px-4 py-2">
        <Sparkles className="size-3.5 shrink-0 text-brand" aria-hidden />
        <span className="text-[11.5px] font-semibold text-brand">AI assisted</span>
        <span className="text-[11.5px] text-brand/75">
          Evidence-grounded analysis — interpretation, not financial truth
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          {/* Provenance, stated rather than implied. */}
          {investigation.source === "CACHE" ? (
            <Chip title="Replayed from fixtures/ai-cache.json. No live model is configured.">
              Replayed fixture
            </Chip>
          ) : investigation.source === "FALLBACK" ? (
            <Chip title="Composed deterministically because no model answered.">
              Deterministic
            </Chip>
          ) : (
            <Chip>{investigation.model}</Chip>
          )}
          <Chip tone="info">
            {Math.round(finding.confidence * 100)}% confidence
          </Chip>
        </span>
      </div>

      <PanelBody className="space-y-4">
        <Block title="What happened">{finding.whatHappened}</Block>
        <Block title="Why it matters">{finding.whyItMatters}</Block>

        {evidence.length > 0 ? (
          <div>
            <Eyebrow>Evidence</Eyebrow>
            <ul className="mt-1.5 space-y-1.5">
              {evidence.map((item) => (
                <li key={`${item.field}-${item.importance}`} className="flex gap-2.5">
                  <Chip
                    tone={item.importance === "HIGH" ? "warning" : "neutral"}
                    className="mt-px shrink-0"
                  >
                    {signalFieldLabel(item.field)}
                  </Chip>
                  <span className="text-[12.5px] leading-relaxed text-muted-foreground">
                    {item.observation}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* The one prominent element in the panel. */}
        <div className="rounded border border-brand-border bg-brand-subtle/60 px-3.5 py-3">
          <Eyebrow className="text-brand/80">Recommended action</Eyebrow>
          <div className="mt-1 flex items-center gap-2">
            <ArrowRight className="size-4 shrink-0 text-brand" aria-hidden />
            <span className="text-[14px] font-semibold tracking-tight">
              {actionLabel(recovery.recommendedAction)}
            </span>
          </div>
          <p className="mt-1.5 text-[12px] leading-relaxed text-muted-foreground">
            {recovery.reason}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-muted-foreground">
            <Chip>Effort {recovery.estimatedEffort.toLowerCase()}</Chip>
            <span>{recovery.expectedOutcome}</span>
          </div>
        </div>

        <div>
          <Eyebrow>Uncertainty</Eyebrow>
          <p className="mt-1 flex items-start gap-2 text-[12.5px] leading-relaxed text-muted-foreground">
            {uncertainty.hasMaterialUncertainty ? (
              <CircleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
            ) : null}
            {uncertainty.hasMaterialUncertainty
              ? uncertainty.reason || "The agent flagged material uncertainty."
              : "The agent reported no material uncertainty in this finding."}
          </p>
        </div>
      </PanelBody>
    </>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <Eyebrow>{title}</Eyebrow>
      <p className="mt-1 text-[13px] leading-relaxed">{children}</p>
    </div>
  );
}
