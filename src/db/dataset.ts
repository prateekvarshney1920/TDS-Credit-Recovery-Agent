/**
 * Loading a reconcilable dataset out of SQLite, at a chosen statement version.
 *
 * The interesting part is the **merge rule**, which was fixed back in Phase 1
 * when the revised statement was generated: *for a given quarter, the highest
 * version present is the authoritative statement.* A revised 26AS is a
 * restatement of one quarter, not a new dataset — so verification reconciles the
 * revised quarter against the original ones, exactly as a taxpayer would after
 * re-downloading the form.
 *
 * Ground truth is stripped by `toEngineRows`, which is the only supported way
 * into the engine.
 */

import type { FilingStatus, LedgerEntry, Section, TaxCreditEntry } from "@/core/domain";
import {
  toEngineRows,
  type EngineCreditRow,
  type EngineLedgerRow,
} from "@/core/match";
import { DEFAULT_SEED, generateDataset } from "@/data/generator";
import { prisma } from "@/db/client";

export interface EngineDataset {
  ledger: EngineLedgerRow[];
  credits: EngineCreditRow[];
  /** The version actually used for each quarter, after the merge rule. */
  versionByQuarter: Record<number, number>;
  /** How many rows came from a version above 1. Zero means nothing was revised. */
  revisedRowCount: number;
}

/**
 * Reads the ledger and the statement at `statementVersion`, applying the merge
 * rule. Requesting version 1 always yields the original statement.
 */
export async function loadEngineDataset(statementVersion: number): Promise<EngineDataset> {
  const [ledgerRows, creditRows] = await Promise.all([
    prisma.ledgerEntry.findMany({ orderBy: { id: "asc" } }),
    prisma.taxCreditEntry.findMany({
      where: { version: { lte: statementVersion } },
      orderBy: { id: "asc" },
    }),
  ]);

  // Highest available version per quarter, capped at the requested one.
  const versionByQuarter: Record<number, number> = {};
  for (const row of creditRows) {
    const best = versionByQuarter[row.quarter] ?? 0;
    if (row.version > best) versionByQuarter[row.quarter] = row.version;
  }

  const selected = creditRows.filter(
    (row) => row.version === versionByQuarter[row.quarter],
  );

  const ledger: LedgerEntry[] = ledgerRows.map((r) => ({
    ...r,
    section: r.section as Section,
    quarter: r.quarter as LedgerEntry["quarter"],
    bookStatus: r.bookStatus as LedgerEntry["bookStatus"],
    gtDefect: "CLEAN",
  }));
  const credits: TaxCreditEntry[] = selected.map((r) => ({
    ...r,
    section: r.section as Section,
    quarter: r.quarter as TaxCreditEntry["quarter"],
    filingStatus: r.filingStatus as FilingStatus,
    gtDefect: "CLEAN",
    gtLedgerId: null,
  }));

  const engine = toEngineRows({ ledger, credits });
  return {
    ledger: engine.ledger,
    credits: engine.credits,
    versionByQuarter,
    revisedRowCount: selected.filter((row) => row.version > 1).length,
  };
}

export interface IngestSummary {
  statementVersion: number;
  rowsInserted: number;
  rowsPresent: number;
  /** True when the rows were already there and nothing was written. */
  alreadyIngested: boolean;
  /**
   * True when the regenerated dataset does not match the persisted one, so no
   * rows were written. Verification then honestly reports no revised data rather
   * than reconciling against a foreign statement.
   */
  datasetMismatch: boolean;
}

/**
 * Bring the revised Q3 statement into the database.
 *
 * The seeder deliberately leaves it out — recovery has to be derived by
 * re-reconciling ingested data, not seeded into existence. This is the minimum
 * mechanism for getting that fixture in: it regenerates the same deterministic
 * dataset from the run's own seed and inserts the version-2 rows once.
 *
 * Idempotent. Calling it twice inserts nothing the second time.
 */
export async function ingestRevisedStatement(input: {
  /** The generator seed the persisted data came from. */
  seed?: number | null;
  statementVersion?: number;
}): Promise<IngestSummary> {
  const statementVersion = input.statementVersion ?? 2;
  const seed = input.seed ?? DEFAULT_SEED;

  const existing = await prisma.taxCreditEntry.count({
    where: { version: statementVersion },
  });
  if (existing > 0) {
    return {
      statementVersion,
      rowsInserted: 0,
      rowsPresent: existing,
      alreadyIngested: true,
      datasetMismatch: false,
    };
  }

  const dataset = generateDataset(seed);

  // ── Integrity check ──────────────────────────────────────────────────────
  // A revised statement is only meaningful for the dataset it was generated
  // with. Regenerating from the wrong seed would silently reconcile the ledger
  // against a foreign statement and produce a confident, wrong verdict — so the
  // regenerated original is compared against the persisted one first, and a
  // disagreement refuses rather than guesses.
  const persisted = await prisma.taxCreditEntry.findMany({
    where: { version: 1 },
    select: { id: true, tdsCreditedPaise: true },
    orderBy: { id: "asc" },
  });
  const regenerated = dataset.credits
    .filter((c) => c.version === 1)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const matches =
    persisted.length === regenerated.length &&
    persisted.every(
      (row, index) =>
        row.id === regenerated[index]?.id &&
        row.tdsCreditedPaise === regenerated[index]?.tdsCreditedPaise,
    );

  if (!matches) {
    return {
      statementVersion,
      rowsInserted: 0,
      rowsPresent: 0,
      alreadyIngested: false,
      datasetMismatch: true,
    };
  }

  const revised = dataset.revisedQ3Credits.filter((c) => c.version === statementVersion);

  const CHUNK = 500;
  for (let i = 0; i < revised.length; i += CHUNK) {
    await prisma.taxCreditEntry.createMany({
      data: revised.slice(i, i + CHUNK).map((c) => ({
        id: c.id,
        statementId: c.statementId,
        deductorNameReported: c.deductorNameReported,
        deductorTan: c.deductorTan,
        deducteePan: c.deducteePan,
        creditDate: c.creditDate,
        grossReportedPaise: c.grossReportedPaise,
        tdsCreditedPaise: c.tdsCreditedPaise,
        section: c.section,
        ay: c.ay,
        quarter: c.quarter,
        filingStatus: c.filingStatus,
        version: c.version,
        gtDefect: c.gtDefect,
        gtLedgerId: c.gtLedgerId,
      })),
    });
  }

  return {
    statementVersion,
    rowsInserted: revised.length,
    rowsPresent: revised.length,
    alreadyIngested: false,
    datasetMismatch: false,
  };
}
