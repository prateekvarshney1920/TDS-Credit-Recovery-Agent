/**
 * Seed the SQLite database from the deterministic generator.
 *
 *   npm run seed            (default seed)
 *   npm run seed -- 999     (any other seed)
 *
 * Idempotent: clears the tables it owns, then rewrites them. Only version-1
 * credits are inserted — the revised Q3 statement stays a fixture until verification
 * ingests it, because recovery has to be *derived* by re-reconciling, not seeded.
 */

import { prisma } from "@/db/client";
import {
  DEFAULT_SEED,
  assertValidDataset,
  formatSummary,
  generateDataset,
  summarise,
} from "@/data/generator";

/** SQLite has a parameter limit, so writes go in chunks. */
const CHUNK = 500;

function chunked<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) {
    out.push(items.slice(i, i + CHUNK));
  }
  return out;
}

async function main() {
  const seed = Number.parseInt(process.argv[2] ?? "", 10) || DEFAULT_SEED;
  const startedAt = performance.now();

  const dataset = generateDataset(seed);
  assertValidDataset(dataset);
  const generatedMs = performance.now() - startedAt;

  // Delete children before parents. These are all the tables Phase 1 owns;
  // cases, links and runs are created by the Phase 2 engine.
  await prisma.verification.deleteMany();
  await prisma.investigation.deleteMany();
  await prisma.aiCall.deleteMany();
  await prisma.caseEvent.deleteMany();
  await prisma.communication.deleteMany();
  await prisma.mismatchCase.deleteMany();
  await prisma.matchLink.deleteMany();
  await prisma.reconRun.deleteMany();
  await prisma.taxCreditEntry.deleteMany();
  await prisma.ledgerEntry.deleteMany();
  await prisma.deductor.deleteMany();

  for (const batch of chunked(dataset.deductors)) {
    await prisma.deductor.createMany({
      data: batch.map((d) => ({
        id: d.id,
        name: d.name,
        normalizedName: d.normalizedName,
        pan: d.pan,
        tan: d.tan,
        sisterTan: d.sisterTan,
        contactName: d.contactName,
        contactEmail: d.contactEmail,
        segment: d.segment,
        sector: d.sector,
        priorCorrectionRate: d.priorCorrectionRate,
        avgResponseDays: d.avgResponseDays,
      })),
    });
  }

  for (const batch of chunked(dataset.ledger)) {
    await prisma.ledgerEntry.createMany({
      data: batch.map((l) => ({
        id: l.id,
        txnRef: l.txnRef,
        invoiceNo: l.invoiceNo,
        deductorId: l.deductorId,
        deductorNameRaw: l.deductorNameRaw,
        deductorTanRaw: l.deductorTanRaw,
        deducteePan: l.deducteePan,
        invoiceDate: l.invoiceDate,
        paymentDate: l.paymentDate,
        grossPaise: l.grossPaise,
        tdsRateBps: l.tdsRateBps,
        tdsExpectedPaise: l.tdsExpectedPaise,
        section: l.section,
        fy: l.fy,
        quarter: l.quarter,
        bookStatus: l.bookStatus,
        gtDefect: l.gtDefect,
      })),
    });
  }

  const version1 = dataset.credits.filter((c) => c.version === 1);
  for (const batch of chunked(version1)) {
    await prisma.taxCreditEntry.createMany({
      data: batch.map((c) => ({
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

  const elapsedMs = performance.now() - startedAt;

  console.log(formatSummary(summarise(dataset)));
  console.log("");
  console.log("Written to SQLite");
  console.log(`  deductors        ${await prisma.deductor.count()}`);
  console.log(`  ledger entries   ${await prisma.ledgerEntry.count()}`);
  console.log(`  tax credits (v1) ${await prisma.taxCreditEntry.count()}`);
  console.log("");
  console.log(
    `  generated in ${generatedMs.toFixed(0)} ms · total ${elapsedMs.toFixed(0)} ms`,
  );
  console.log(
    `  revised Q3 statement (${dataset.revisedQ3Credits.length} rows) left as a fixture for verification`,
  );
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
