import { Sparkles } from "lucide-react";
import { Chip } from "@/components/ui/chip";
import { PanelBody, PanelState } from "@/components/ui/panel";
import type { CaseDetail } from "@/db/views";
import { actionLabel, signalFieldLabel } from "@/lib/labels";

/**
 * The AI Investigator's finding.
 *
 * Deliberately styled as commentary, not as a source of truth: the amounts and
 * identifiers on this page all come from the deterministic engine, and this panel
 * carries a visible provenance rail so a reader is never in doubt about which is
 * which.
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
        detail="The deterministic engine has already classified this case. Run the investigator to get a written explanation and a recommended remedy."
        action={investigateAction}
      />
    );
  }

  if (!investigation.result) {
    return (
      <PanelState
        title="Investigation requires review"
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
      <div className="flex flex-wrap items-center gap-2 border-b border-brand/20 bg-brand/[0.04] px-4 py-2">
        <Sparkles className="size-3.5 text-brand" aria-hidden />
        <span className="text-[11.5px] font-medium text-brand">
          AI investigation — interpretation, not financial truth
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          {/* Provenance, stated rather than implied. */}
          {investigation.source === "CACHE" ? (
            <Chip title="Replayed from fixtures/ai-cache.json. No live model is configured.">
              replayed fixture
            </Chip>
          ) : investigation.source === "FALLBACK" ? (
            <Chip title="Composed deterministically because no model answered.">
              deterministic
            </Chip>
          ) : (
            <Chip>{investigation.model}</Chip>
          )}
          <Chip tone="info">
            confidence {Math.round(finding.confidence * 100)}%
          </Chip>
        </span>
      </div>

      <PanelBody className="space-y-4">
        <Block title="What happened">{finding.whatHappened}</Block>
        <Block title="Why it matters">{finding.whyItMatters}</Block>

        {evidence.length > 0 ? (
          <div>
            <SectionLabel>Evidence cited</SectionLabel>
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

        <div className="rounded-md border bg-muted/40 px-3 py-2.5">
          <SectionLabel>Recommended action</SectionLabel>
          <div className="mt-1 text-[13px] font-medium">
            {actionLabel(recovery.recommendedAction)}
          </div>
          <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
            {recovery.reason}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-[11.5px] text-muted-foreground">
            <Chip>effort {recovery.estimatedEffort.toLowerCase()}</Chip>
            <span>{recovery.expectedOutcome}</span>
          </div>
        </div>

        <div>
          <SectionLabel>Uncertainty</SectionLabel>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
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
      <SectionLabel>{title}</SectionLabel>
      <p className="mt-1 text-[13px] leading-relaxed">{children}</p>
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
      {children}
    </span>
  );
}
