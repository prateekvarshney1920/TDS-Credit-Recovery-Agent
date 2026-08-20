/**
 * Dataset summary. Every number here is derived by integer arithmetic from the
 * generated rows, so the same seed always prints the same figures.
 */

import { GROUND_TRUTH_DEFECTS, type GroundTruthDefect, type Quarter } from "@/core/domain";
import type { GeneratedDataset } from "@/data/generator/generate";
import { formatInr, formatInrCompact } from "@/lib/format";
import { sumPaise } from "@/data/money";

export interface DatasetSummary {
  seed: number;
  fy: string;
  ay: string;
  counts: {
    deductors: number;
    ledger: number;
    credits: number;
    revisedQ3Credits: number;
    defectiveLedgerRows: number;
    unclaimedCredits: number;
  };
  money: {
    grossPaise: bigint;
    expectedTdsPaise: bigint;
    creditedTdsPaise: bigint;
    /** Expected minus credited, across the whole book. Can be negative. */
    rawGapPaise: bigint;
    /** Expected TDS on rows whose ground truth is not CLEAN. */
    atRiskPaise: bigint;
  };
  groundTruth: Record<GroundTruthDefect, number>;
  byQuarter: Record<Quarter, { ledger: number; credits: number }>;
}

export function summarise(dataset: GeneratedDataset): DatasetSummary {
  const version1 = dataset.credits.filter((c) => c.version === 1);

  const groundTruth = Object.fromEntries(
    GROUND_TRUTH_DEFECTS.map((d) => [d, 0]),
  ) as Record<GroundTruthDefect, number>;
  for (const row of dataset.ledger) groundTruth[row.gtDefect] += 1;

  const unclaimedCredits = version1.filter((c) => c.gtLedgerId === null).length;
  groundTruth.OUR_LEDGER_ERROR += unclaimedCredits;

  const byQuarter = { 1: { ledger: 0, credits: 0 }, 2: { ledger: 0, credits: 0 }, 3: { ledger: 0, credits: 0 }, 4: { ledger: 0, credits: 0 } } as Record<
    Quarter,
    { ledger: number; credits: number }
  >;
  for (const row of dataset.ledger) byQuarter[row.quarter].ledger += 1;
  for (const credit of version1) byQuarter[credit.quarter].credits += 1;

  const grossPaise = sumPaise(dataset.ledger.map((l) => l.grossPaise));
  const expectedTdsPaise = sumPaise(dataset.ledger.map((l) => l.tdsExpectedPaise));
  const creditedTdsPaise = sumPaise(version1.map((c) => c.tdsCreditedPaise));
  const atRiskPaise = sumPaise(
    dataset.ledger.filter((l) => l.gtDefect !== "CLEAN").map((l) => l.tdsExpectedPaise),
  );

  return {
    seed: dataset.seed,
    fy: dataset.fy,
    ay: dataset.ay,
    counts: {
      deductors: dataset.deductors.length,
      ledger: dataset.ledger.length,
      credits: version1.length,
      revisedQ3Credits: dataset.revisedQ3Credits.length,
      defectiveLedgerRows: dataset.ledger.filter((l) => l.gtDefect !== "CLEAN").length,
      unclaimedCredits,
    },
    money: {
      grossPaise,
      expectedTdsPaise,
      creditedTdsPaise,
      rawGapPaise: expectedTdsPaise - creditedTdsPaise,
      atRiskPaise,
    },
    groundTruth,
    byQuarter,
  };
}

function row(label: string, value: string, width = 30): string {
  return `  ${label.padEnd(width, " ")} ${value}`;
}

export function formatSummary(summary: DatasetSummary): string {
  const lines: string[] = [];
  const pct = (n: number) =>
    `${((n / summary.counts.ledger) * 100).toFixed(2).padStart(6)}%`;

  lines.push("SYNTHETIC DEMONSTRATION DATASET — not real taxpayer data");
  lines.push(
    `  seed=${summary.seed}  FY ${summary.fy}  AY ${summary.ay}`,
  );
  lines.push("");
  lines.push("Volumes");
  lines.push(row("Deductors", String(summary.counts.deductors)));
  lines.push(row("Ledger entries", String(summary.counts.ledger)));
  lines.push(row("Tax-credit entries (v1)", String(summary.counts.credits)));
  lines.push(row("  of which unclaimed", String(summary.counts.unclaimedCredits)));
  lines.push(row("Revised Q3 entries (v2)", String(summary.counts.revisedQ3Credits)));
  lines.push(row("Defective ledger rows", String(summary.counts.defectiveLedgerRows)));
  lines.push("");
  lines.push("Money (integer paise, shown in rupees)");
  lines.push(
    row("Gross transaction value", `${formatInr(summary.money.grossPaise)}  (${formatInrCompact(summary.money.grossPaise)})`),
  );
  lines.push(
    row("Expected TDS", `${formatInr(summary.money.expectedTdsPaise)}  (${formatInrCompact(summary.money.expectedTdsPaise)})`),
  );
  lines.push(
    row("Credited in 26AS", `${formatInr(summary.money.creditedTdsPaise)}  (${formatInrCompact(summary.money.creditedTdsPaise)})`),
  );
  lines.push(
    row("Raw gap (expected - credited)", `${formatInr(summary.money.rawGapPaise)}  (${formatInrCompact(summary.money.rawGapPaise)})`),
  );
  lines.push(
    row("TDS on defective rows", `${formatInr(summary.money.atRiskPaise)}  (${formatInrCompact(summary.money.atRiskPaise)})`),
  );
  lines.push("");
  lines.push("Ground truth (ledger rows; OUR_LEDGER_ERROR includes credit-only rows)");
  for (const defect of GROUND_TRUTH_DEFECTS) {
    const count = summary.groundTruth[defect];
    if (count === 0) continue;
    lines.push(row(defect, `${String(count).padStart(5)}  ${pct(count)}`));
  }
  lines.push("");
  lines.push("By quarter");
  for (const q of [1, 2, 3, 4] as const) {
    lines.push(
      row(`Q${q}`, `ledger ${String(summary.byQuarter[q].ledger).padStart(5)}   credits ${String(summary.byQuarter[q].credits).padStart(5)}`),
    );
  }

  return lines.join("\n");
}
