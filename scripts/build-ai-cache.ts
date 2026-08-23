/**
 * Build `fixtures/ai-cache.json` so the product demonstrates end to end with no
 * model configured.
 *
 *   npm run ai:cache
 *
 * **These are fixtures, not recorded model output.** Each entry is composed
 * deterministically from the case's own persisted evidence — which is why it
 * passes the Phase 4 guardrails, and why it is honest: every sentence restates
 * something the deterministic engine already established. The UI labels any
 * investigation served from here as a replayed fixture, so nothing is presented
 * as a live model finding.
 *
 * Keyed exactly as `CachedGateway` looks entries up: sha256 of
 * (schemaName, system prompt, user message), truncated to 32 hex characters. The
 * key therefore changes if the prompt or the case data changes — which is the
 * point: a stale fixture stops matching rather than quietly misleading.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashRequest } from "@/agents/gateway";
import {
  CASE_INCLUDE,
  INVESTIGATOR_SYSTEM_PROMPT,
  buildEvidenceBundle,
  buildUserMessage,
  InvestigationResultSchema,
  type EvidenceBundle,
  type InvestigationResult,
} from "@/agents/investigator";
import {
  COMMUNICATOR_SYSTEM_PROMPT,
  buildCommunicationBrief,
  buildCommunicationMessage,
  CommunicationDraftSchema,
  deterministicDraft,
} from "@/agents/communicator";
import { APP } from "@/config/app";
import { prisma } from "@/db/client";
import { rootCauseLabel, signalFieldLabel } from "@/lib/labels";

const CACHE_PATH = join(process.cwd(), "fixtures", "ai-cache.json");

/** How many non-hero cases to cover, highest priority first. */
const EXTRA_CASES = 24;

const README = [
  "Deterministic fixtures for AI_MODE=cached. NOT recorded model output.",
  "Written by `npm run ai:cache` from each case's own persisted evidence.",
  "Keys are sha256(schemaName, system, user).slice(0,32) — see src/agents/gateway.",
].join(" ");

/**
 * A finding composed from the bundle.
 *
 * Every clause restates a fact the engine already established, so it survives
 * the fact fence for the same reason a correct model answer would.
 */
function investigationFor(bundle: EvidenceBundle): InvestigationResult {
  const fields = bundle.signals.map((s) => s.field);
  const disagreeing = bundle.signals.filter(
    (s) => !["exact", "within_tolerance"].includes(s.result),
  );
  const primary = disagreeing[0];
  // A distinct second signal, so the citation list never repeats one field.
  const secondary =
    disagreeing[1] ?? bundle.signals.find((s) => s.field !== primary?.field);
  const cause = rootCauseLabel(bundle.rootCause);

  return {
    finding: {
      rootCause: (bundle.rootCause ?? "UNKNOWN") as InvestigationResult["finding"]["rootCause"],
      confidence: Number(Math.min(0.95, Math.max(0.6, bundle.matchConfidence)).toFixed(2)),
      whatHappened: primary
        ? `The deterministic comparison reconciles this claim on every field except ${signalFieldLabel(primary.field)}, where ${primary.detail}. That is the signature of a ${cause} in Form 26AS.`
        : `The deterministic comparison could not reconcile this claim to any reported entry, which is the signature of a ${cause} in Form 26AS.`,
      whyItMatters:
        "Until the reported entry agrees with our ledger row, the credit cannot be set off against our tax liability, so the tax already deducted stays unusable to us.",
    },
    evidence: [
      {
        field: (primary?.field ?? fields[0] ?? "candidateCount") as InvestigationResult["evidence"][number]["field"],
        observation: primary
          ? `The field comparison records that ${primary.detail}.`
          : "No reported entry qualified as a candidate for this claim.",
        importance: "HIGH",
      },
      {
        field: (secondary?.field ?? "candidateCount") as InvestigationResult["evidence"][number]["field"],
        observation: secondary
          ? `Supporting the same explanation: ${secondary.detail}.`
          : "The blocking indexes surfaced no counterpart worth scoring.",
        importance: "MEDIUM",
      },
    ],
    recovery: {
      recommendedAction: (bundle.recovery.deterministicAction ??
        "MANUAL_REVIEW") as InvestigationResult["recovery"]["recommendedAction"],
      reason:
        "This is the remedy that addresses the specific disagreement the evidence records, rather than a general re-filing.",
      expectedOutcome:
        "Once corrected, the reported entry reconciles to our ledger row and the credit becomes claimable.",
      estimatedEffort: "LOW",
    },
    communication: {
      shouldContactDeductor: bundle.recovery.track === "DEDUCTOR_RECOVERY",
      reason:
        bundle.recovery.track === "DEDUCTOR_RECOVERY"
          ? "The party who filed the statement is the only one who can amend it."
          : "The correction belongs in our own books, so no external contact is needed.",
    },
    uncertainty: {
      hasMaterialUncertainty: bundle.matchConfidence < 0.7,
      reason:
        bundle.matchConfidence < 0.7
          ? "The link between our ledger row and the reported entry is not high-confidence, so the explanation should be confirmed before contacting anyone."
          : "",
    },
  };
}

async function main() {
  // Rebuilt from scratch rather than merged. The cache key covers the case's
  // event history, so merging would leave an entry per historical state — dead
  // weight that also makes it hard to tell which fixture is current.
  const cache: Record<string, unknown> = { _readme: README };

  const run = await prisma.reconRun.findFirst({
    where: { version: 1 },
    orderBy: { startedAt: "desc" },
  });
  if (!run) {
    console.error("No reconciliation run found. Run `npm run seed`, then POST /api/reconcile.");
    process.exitCode = 1;
    return;
  }

  // Hero cases first, then the highest-priority remainder — the cases a demo or a
  // reviewer actually opens.
  const heroes = await prisma.mismatchCase.findMany({
    where: { runId: run.id, ledgerId: { startsWith: "led_hero_" } },
    include: CASE_INCLUDE,
    orderBy: { ledgerId: "asc" },
  });
  const others = await prisma.mismatchCase.findMany({
    where: {
      runId: run.id,
      ledgerId: { not: { startsWith: "led_hero_" } },
      recoveryTrack: "DEDUCTOR_RECOVERY",
    },
    include: CASE_INCLUDE,
    orderBy: { priorityScore: "desc" },
    take: EXTRA_CASES,
  });

  let investigations = 0;
  let drafts = 0;
  let rejected = 0;

  for (const row of [...heroes, ...others]) {
    const bundle = buildEvidenceBundle(row);

    // ── Investigator ────────────────────────────────────────────────────────
    const finding = investigationFor(bundle);
    const parsed = InvestigationResultSchema.safeParse(finding);
    if (!parsed.success) {
      console.warn(`  skipped investigation for ${row.id}: ${parsed.error.issues[0]?.message}`);
      rejected += 1;
    } else {
      cache[
        hashRequest({
          system: INVESTIGATOR_SYSTEM_PROMPT,
          user: buildUserMessage(bundle),
          schemaName: "tds_investigation",
        })
      ] = finding;
      investigations += 1;
    }

    // ── Communicator ────────────────────────────────────────────────────────
    // Phase 5 already falls back to this composition when the gateway cannot
    // answer, so caching it only removes the fallback hop.
    const brief = buildCommunicationBrief({
      row,
      investigation: null,
      kind: "INITIAL_REQUEST",
      sender: { organisation: APP.entity.name, pan: APP.entity.pan },
    });
    const draft = deterministicDraft(brief);
    if (draft && CommunicationDraftSchema.safeParse(draft).success) {
      cache[
        hashRequest({
          system: COMMUNICATOR_SYSTEM_PROMPT,
          user: buildCommunicationMessage(brief),
          schemaName: "tds_communication_draft",
        })
      ] = draft;
      drafts += 1;
    }
  }

  mkdirSync(join(process.cwd(), "fixtures"), { recursive: true });
  writeFileSync(CACHE_PATH, `${JSON.stringify(cache, null, 2)}\n`, "utf8");

  console.log(`Wrote ${CACHE_PATH}`);
  console.log(`  investigations  ${investigations}`);
  console.log(`  draft letters   ${drafts}`);
  if (rejected > 0) console.log(`  rejected        ${rejected}`);
  console.log(`  run             ${run.id}`);
  console.log("");
  console.log("  These are deterministic fixtures, not recorded model output.");
  console.log("  The UI labels investigations served from here as replayed fixtures.");
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
