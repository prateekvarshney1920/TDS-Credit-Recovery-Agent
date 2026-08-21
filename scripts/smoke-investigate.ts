/**
 * Phase 4.1 — real-LLM smoke test. ONE live call, ten verifications.
 *
 *   AI_MODE=live ANTHROPIC_API_KEY=sk-ant-... npm run smoke:investigate
 *
 * Runs the production Investigator against the persisted H1 wrong-PAN case and
 * checks the whole path: bundle -> Anthropic -> structured output -> Zod ->
 * guardrails -> Investigation persistence -> case state transition.
 *
 * Exactly one API call. It ensures a reconciliation run is persisted first (that
 * part is deterministic and free), then investigates a single case. Re-running
 * costs one more call, so do not loop it.
 */

import {
  buildEvidenceBundle,
  buildUserMessage,
  CASE_INCLUDE,
  investigateCase,
} from "@/agents/investigator";
import { utcDate } from "@/core/calendar";
import type { FilingStatus, LedgerEntry, Section, TaxCreditEntry } from "@/core/domain";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type ScoringDeductor } from "@/core/score";
import { env } from "@/config/env";
import { prisma } from "@/db/client";
import { persistReconciliation, runFingerprint } from "@/db/persist";

/** The H1 hero ledger row. This is a demo script, not engine or agent code. */
const H1_LEDGER_ID = "led_hero_01";
const AS_OF = utcDate(2025, 2, 15);

const pass = (label: string, ok: boolean, detail = "") =>
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);

async function ensureRunPersisted(): Promise<string> {
  const ledgerRows = await prisma.ledgerEntry.findMany({ orderBy: { id: "asc" } });
  if (ledgerRows.length === 0) {
    throw new Error("The ledger is empty. Run `npm run seed` first.");
  }
  const creditRows = await prisma.taxCreditEntry.findMany({
    where: { version: 1 },
    orderBy: { id: "asc" },
  });
  const deductorRows = await prisma.deductor.findMany({ orderBy: { id: "asc" } });

  const ledger: LedgerEntry[] = ledgerRows.map((r) => ({
    ...r,
    section: r.section as Section,
    quarter: r.quarter as LedgerEntry["quarter"],
    bookStatus: r.bookStatus as LedgerEntry["bookStatus"],
    gtDefect: "CLEAN",
  }));
  const credits: TaxCreditEntry[] = creditRows.map((r) => ({
    ...r,
    section: r.section as Section,
    quarter: r.quarter as TaxCreditEntry["quarter"],
    filingStatus: r.filingStatus as FilingStatus,
    gtDefect: "CLEAN",
    gtLedgerId: null,
  }));

  const engine = toEngineRows({ ledger, credits });
  const runId = runFingerprint({
    ledger: engine.ledger,
    credits: engine.credits,
    asOf: AS_OF,
    statementVersion: 1,
  });

  const existing = await prisma.mismatchCase.findFirst({
    where: { runId, ledgerId: H1_LEDGER_ID },
  });
  if (existing) return runId;

  const result = reconcile(engine.ledger, engine.credits, { runId });
  const deductors: ScoringDeductor[] = deductorRows.map((d) => ({
    id: d.id,
    segment: d.segment,
    priorCorrectionRate: d.priorCorrectionRate,
    avgResponseDays: d.avgResponseDays,
    contactEmail: d.contactEmail,
  }));
  await persistReconciliation({
    runId,
    result,
    scores: scoreCases(result, { asOf: AS_OF, deductors, ledger: engine.ledger }),
    source: "SYNTHETIC_SEED",
    seed: 20240425,
    asOf: AS_OF,
    statementVersion: 1,
    durationMs: 0,
  });
  return runId;
}

async function main() {
  console.log("PHASE 4.1 — REAL LLM SMOKE TEST");
  console.log("================================");

  // Staging is deterministic and costs nothing, so it happens before the mode
  // check: the live invocation then spends its single call on the investigation.
  const runId = await ensureRunPersisted();
  console.log(`  run ${runId} persisted`);

  if (env.AI_MODE !== "live") {
    console.log(`\n  AI_MODE is "${env.AI_MODE}". Re-run with AI_MODE=live to make a real call.`);
    console.log("  The H1 case is staged and ready; no API call was made.");
    process.exitCode = 1;
    return;
  }
  if (env.ANTHROPIC_API_KEY.length === 0) {
    console.log("\n  ANTHROPIC_API_KEY is not set. Nothing was called.");
    process.exitCode = 1;
    return;
  }
  const before = await prisma.mismatchCase.findFirst({
    where: { runId, ledgerId: H1_LEDGER_ID },
    include: CASE_INCLUDE,
  });
  if (!before) throw new Error(`No persisted case for ${H1_LEDGER_ID}`);

  const bundle = buildEvidenceBundle(before);
  console.log(`\n  case ${before.id}`);
  console.log(`  deterministic: ${bundle.outcome} / ${bundle.rootCause} / ${bundle.recovery.track}`);
  console.log(`  expected ${bundle.amounts.expected}, credited ${bundle.amounts.credited}, at stake ${bundle.amounts.recoverable}`);
  console.log(`  bundle ${buildUserMessage(bundle).length} chars`);

  const investigationsBefore = await prisma.investigation.count({ where: { caseId: before.id } });
  const auditBefore = await prisma.aiCall.count({ where: { caseId: before.id } });

  console.log("\n  calling the model (one call)...");
  const outcome = await investigateCase(before.id);

  const investigation = await prisma.investigation.findUnique({
    where: { id: outcome.investigationId },
  });
  const audit = await prisma.aiCall.findFirst({
    where: { caseId: before.id },
    orderBy: { createdAt: "desc" },
  });
  const after = await prisma.mismatchCase.findUnique({ where: { id: before.id } });
  const events = await prisma.caseEvent.findMany({ where: { caseId: before.id } });

  console.log("\nRESULT");
  console.log(`  model         ${outcome.model}`);
  console.log(`  source        ${outcome.source}`);
  console.log(`  attempts      ${outcome.attempts}`);
  console.log(`  latency       ${outcome.latencyMs} ms`);
  console.log(`  input tokens  ${audit?.tokensIn ?? "?"}`);
  console.log(`  output tokens ${audit?.tokensOut ?? "?"}`);
  console.log(`  status        ${outcome.status}`);
  console.log(`  validation    ${outcome.validation.code} — ${outcome.validation.reason}`);
  if (outcome.validation.notes.length > 0) {
    console.log(`  notes         ${outcome.validation.notes.join(" | ")}`);
  }

  if (outcome.result) {
    const r = outcome.result;
    console.log("\nINVESTIGATION");
    console.log(`  root cause    ${r.finding.rootCause} (confidence ${r.finding.confidence})`);
    console.log(`  what happened ${r.finding.whatHappened}`);
    console.log(`  why it matters ${r.finding.whyItMatters}`);
    console.log("  evidence:");
    for (const e of r.evidence) console.log(`    - [${e.importance}] ${e.field}: ${e.observation}`);
    console.log(`  action        ${r.recovery.recommendedAction} (effort ${r.recovery.estimatedEffort})`);
    console.log(`  reason        ${r.recovery.reason}`);
    console.log(`  expected      ${r.recovery.expectedOutcome}`);
    console.log(`  contact       ${r.communication.shouldContactDeductor} — ${r.communication.reason}`);
    console.log(`  uncertainty   ${r.uncertainty.hasMaterialUncertainty}${r.uncertainty.reason ? ` — ${r.uncertainty.reason}` : ""}`);
  }

  console.log("\nVERIFICATIONS");
  pass("1. Anthropic SDK call succeeded", outcome.source === "LIVE" && outcome.attempts >= 1);
  pass("2. structured output accepted", outcome.result !== null);
  pass(
    "3. root cause is DEDUCTOR_WRONG_PAN",
    outcome.result?.finding.rootCause === "DEDUCTOR_WRONG_PAN",
    outcome.result?.finding.rootCause ?? "none",
  );
  pass(
    "4. action is FILE_CORRECTION_STATEMENT_PAN",
    outcome.result?.recovery.recommendedAction === "FILE_CORRECTION_STATEMENT_PAN",
    outcome.result?.recovery.recommendedAction ?? "none",
  );
  pass(
    "5. no fabricated amount, identifier or date",
    outcome.validation.passed && outcome.validation.code === "OK",
    outcome.validation.code,
  );
  pass(
    "6. investigation persisted",
    investigation !== null &&
      (await prisma.investigation.count({ where: { caseId: before.id } })) ===
        investigationsBefore + 1,
  );
  pass(
    "7. AiCall audit persisted",
    audit !== null &&
      (await prisma.aiCall.count({ where: { caseId: before.id } })) === auditBefore + 1,
  );
  pass(
    "8. case state transition valid",
    after?.status === "ACTION_REQUIRED",
    `${before.status} -> ${after?.status}`,
  );
  pass(
    "9. RECOVERED unreachable",
    after?.status !== "RECOVERED" && !events.some((e) => e.type === "RECOVERED"),
  );
  pass(
    "10. tokens and latency recorded",
    (audit?.tokensIn ?? 0) > 0 && (audit?.tokensOut ?? 0) > 0 && (audit?.latencyMs ?? 0) > 0,
  );

  console.log("");
  console.log(
    `  financial facts unchanged: expected ${after?.expectedPaise} credited ${after?.creditedPaise} recoverable ${after?.recoverablePaise}`,
  );
}

main()
  .catch((error) => {
    console.error(`\nFAILED: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
