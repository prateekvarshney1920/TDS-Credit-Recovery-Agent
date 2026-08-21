import { NextResponse } from "next/server";
import { z } from "zod";
import type { FilingStatus, LedgerEntry, Section, TaxCreditEntry } from "@/core/domain";
import { addDays } from "@/core/calendar";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import { scoreCases, type ScoringDeductor } from "@/core/score";
import { prisma } from "@/db/client";
import { persistReconciliation, runFingerprint } from "@/db/persist";
import { paiseToRupeeString } from "@/core/money";

export const dynamic = "force-dynamic";
/** 6,000 x 5,691 rows reconcile in ~1.5s, but leave headroom for the writes. */
export const maxDuration = 60;

const BodySchema = z
  .object({
    /** 1 = original statement, 2 = revised. Verification uses 2. */
    statementVersion: z.union([z.literal(1), z.literal(2)]).default(1),
    /**
     * Reference date for ageing and urgency, as YYYY-MM-DD. Defaults to six
     * weeks after the latest payment in the book, so the run is deterministic
     * and does not silently depend on when it happened to be executed.
     */
    asOf: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "asOf must be an ISO date, YYYY-MM-DD")
      .optional(),
    /** Reconcile and score without writing anything. */
    dryRun: z.boolean().default(false),
  })
  .strict();

/** Days after the last payment at which a finance team would reconcile. */
const DEFAULT_AS_OF_LAG_DAYS = 45;

export async function POST(request: Request) {
  const startedAt = performance.now();

  // ── Validate ─────────────────────────────────────────────────────────────
  let raw: unknown = {};
  try {
    const text = await request.text();
    raw = text.trim().length === 0 ? {} : JSON.parse(text);
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "Request body is not valid JSON." },
      { status: 400 },
    );
  }

  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "validation_failed",
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 },
    );
  }
  const body = parsed.data;

  // ── Load ─────────────────────────────────────────────────────────────────
  const [ledgerRows, creditRows, deductorRows] = await Promise.all([
    prisma.ledgerEntry.findMany({ orderBy: { id: "asc" } }),
    prisma.taxCreditEntry.findMany({
      where: { version: body.statementVersion },
      orderBy: { id: "asc" },
    }),
    prisma.deductor.findMany({ orderBy: { id: "asc" } }),
  ]);

  if (ledgerRows.length === 0) {
    return NextResponse.json(
      {
        error: "no_data",
        message: "The ledger is empty. Run `npm run seed` or upload a ledger first.",
      },
      { status: 409 },
    );
  }

  const ledger: LedgerEntry[] = ledgerRows.map((row) => ({
    ...row,
    section: row.section as Section,
    quarter: row.quarter as LedgerEntry["quarter"],
    bookStatus: row.bookStatus as LedgerEntry["bookStatus"],
    gtDefect: "CLEAN", // placeholder; stripped immediately by toEngineRows
  }));
  const credits: TaxCreditEntry[] = creditRows.map((row) => ({
    ...row,
    section: row.section as Section,
    quarter: row.quarter as TaxCreditEntry["quarter"],
    filingStatus: row.filingStatus as FilingStatus,
    gtDefect: "CLEAN",
    gtLedgerId: null,
  }));

  const asOf = body.asOf
    ? new Date(`${body.asOf}T00:00:00.000Z`)
    : addDays(
        ledger.reduce(
          (latest, row) => (row.paymentDate > latest ? row.paymentDate : latest),
          ledger[0]?.paymentDate as Date,
        ),
        DEFAULT_AS_OF_LAG_DAYS,
      );

  // ── Reconcile, score, persist ────────────────────────────────────────────
  const engine = toEngineRows({ ledger, credits });
  const runId = runFingerprint({
    ledger: engine.ledger,
    credits: engine.credits,
    asOf,
    statementVersion: body.statementVersion,
  });

  const result = reconcile(engine.ledger, engine.credits, { runId });

  const deductors: ScoringDeductor[] = deductorRows.map((d) => ({
    id: d.id,
    segment: d.segment,
    priorCorrectionRate: d.priorCorrectionRate,
    avgResponseDays: d.avgResponseDays,
    contactEmail: d.contactEmail,
  }));

  const scores = scoreCases(result, { asOf, deductors, ledger: engine.ledger });

  const byTrack = { DEDUCTOR_RECOVERY: 0, INTERNAL_CORRECTION: 0, CLAIM_OPPORTUNITY: 0, REVIEW_ONLY: 0 };
  let potentialRecoveryPaise = 0n;
  for (const score of scores.values()) {
    byTrack[score.eligibility.track] += 1;
    if (score.eligibility.track === "DEDUCTOR_RECOVERY") {
      potentialRecoveryPaise += score.eligibility.recoverablePaise;
    }
  }

  if (body.dryRun) {
    return NextResponse.json({
      runId,
      dryRun: true,
      summary: summarise(result, byTrack, potentialRecoveryPaise, asOf),
      durationMs: Math.round(performance.now() - startedAt),
    });
  }

  try {
    const persisted = await persistReconciliation({
      runId,
      result,
      scores,
      source: "SYNTHETIC_SEED",
      seed: null,
      asOf,
      statementVersion: body.statementVersion,
      durationMs: Math.round(performance.now() - startedAt),
    });

    return NextResponse.json({
      runId,
      replacedExistingRun: persisted.replacedExistingRun,
      summary: {
        ...summarise(result, byTrack, potentialRecoveryPaise, asOf),
        persisted: {
          cases: persisted.cases,
          matchLinks: persisted.matchLinks,
          caseEvents: persisted.caseEvents,
        },
      },
      durationMs: Math.round(performance.now() - startedAt),
    });
  } catch (error) {
    // A failed write must not look like a successful reconciliation.
    return NextResponse.json(
      {
        error: "persistence_failed",
        message: error instanceof Error ? error.message : "Unknown persistence error.",
        runId,
      },
      { status: 500 },
    );
  }
}

function summarise(
  result: ReturnType<typeof reconcile>,
  byTrack: Record<string, number>,
  potentialRecoveryPaise: bigint,
  asOf: Date,
) {
  return {
    asOf: asOf.toISOString().slice(0, 10),
    ledgerRows: result.run.ledgerCount,
    creditRows: result.run.creditCount,
    matched: result.run.matchedCount,
    mismatched: result.run.mismatchedCount,
    unresolved: result.run.unresolvedCount,
    unclaimed: result.run.unclaimedCount,
    cases: result.run.caseCount,
    byTrack,
    /** Rupee strings, built from integer paise — never a float. */
    identifiedGap: paiseToRupeeString(result.run.totalGapPaise),
    potentialRecovery: paiseToRupeeString(potentialRecoveryPaise),
    reconciled: paiseToRupeeString(result.run.reconciledPaise),
  };
}
