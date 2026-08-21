/**
 * Reconciliation evaluation.
 *
 *   npm run eval            (default seed)
 *   npm run eval -- 999     (any other seed)
 *   npm run eval -- --golden  (the 26 hand-built edge cases instead)
 *
 * Generates the dataset, strips ground truth, reconciles, then scores the engine
 * against the ground truth it never saw.
 */

import { GROUND_TRUTH_DEFECTS } from "@/core/domain";
import { evaluate, type EvaluationReport } from "@/core/evaluate";
import { toEngineRows } from "@/core/match";
import { reconcile } from "@/core/reconcile";
import { DEFAULT_SEED, assertValidDataset, generateDataset } from "@/data/generator";
import { goldenDataset } from "@/data/golden";
import { formatInr } from "@/lib/format";

/**
 * The most false links we tolerate, as a share of all links. Set an order of
 * magnitude above the measured rate so ordinary seed variation does not trip it,
 * and far below anything that would matter financially.
 */
const MAX_FALSE_MATCH_RATE = 0.001;

const args = process.argv.slice(2);
const useGolden = args.includes("--golden");
const seed = Number.parseInt(args.find((a) => /^\d+$/.test(a)) ?? "", 10) || DEFAULT_SEED;

function pct(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function pad(value: string | number, width: number): string {
  return String(value).padStart(width);
}

function printReport(report: EvaluationReport, label: string, timings: Record<string, number>) {
  const c = report.counts;
  const f = report.financial;

  console.log("TDS RECONCILIATION EVALUATION");
  console.log("=============================");
  console.log(`  dataset: ${label}`);
  console.log("");
  console.log(`Ledger rows:        ${pad(c.ledgerRows.toLocaleString("en-IN"), 9)}`);
  console.log(`Tax-credit rows:    ${pad(c.creditRows.toLocaleString("en-IN"), 9)}`);
  console.log(`Scored claims:      ${pad(c.scoredClaims.toLocaleString("en-IN"), 9)}`);
  console.log("");
  console.log(`MATCHED:            ${pad(c.matched.toLocaleString("en-IN"), 9)}`);
  console.log(`MISMATCHED:         ${pad(c.mismatched.toLocaleString("en-IN"), 9)}`);
  console.log(`UNRESOLVED:         ${pad(c.unresolved.toLocaleString("en-IN"), 9)}`);
  console.log(`UNCLAIMED:          ${pad(c.unclaimed.toLocaleString("en-IN"), 9)}`);
  console.log(`CASES OPENED:       ${pad(c.cases.toLocaleString("en-IN"), 9)}`);
  if (c.foreignCredits > 0) {
    console.log(`Foreign credits:    ${pad(c.foreignCredits.toLocaleString("en-IN"), 9)}  (another taxpayer's — never claimed)`);
  }
  console.log("");

  console.log("OUTCOME BREAKDOWN");
  for (const [outcome, count] of Object.entries(report.outcomeCounts)) {
    if (count === 0) continue;
    console.log(`  ${outcome.padEnd(20)} ${pad(count.toLocaleString("en-IN"), 8)}`);
  }
  console.log("");

  const k = report.classification;
  console.log(`Macro precision:    ${pct(k.macroPrecision)}`);
  console.log(`Macro recall:       ${pct(k.macroRecall)}`);
  console.log(`Macro F1:           ${pct(k.macroF1)}`);
  console.log(`Accuracy:           ${pct(k.accuracy)}`);
  console.log("");

  console.log("PER-CLASS");
  console.log(`  ${"class".padEnd(30)} ${pad("supp", 6)} ${pad("prec", 8)} ${pad("rec", 8)} ${pad("F1", 8)}`);
  for (const row of k.perClass) {
    console.log(
      `  ${row.label.padEnd(30)} ${pad(row.support, 6)} ${pad(pct(row.precision), 8)} ${pad(pct(row.recall), 8)} ${pad(pct(row.f1), 8)}`,
    );
  }
  console.log("");

  console.log("FALSE MATCHES");
  console.log(`Count:              ${pad(f.falseMatchCount, 9)}`);
  console.log(`Amount:             ${formatInr(f.falseMatchAmountPaise)}`);
  if (f.falseMatches.length > 0) {
    for (const fm of f.falseMatches.slice(0, 10)) {
      console.log(
        `    ${fm.ledgerId} <- ${fm.creditId} (${fm.outcome}), truly ${fm.trueLedgerId ?? "unclaimed"}, ${formatInr(fm.amountPaise)}`,
      );
    }
    if (f.falseMatches.length > 10) {
      console.log(`    ... and ${f.falseMatches.length - 10} more`);
    }
  }
  console.log("");

  console.log("AMOUNTS  (identified, not recovered — recovery does not exist yet)");
  console.log(`Reconciled:         ${formatInr(f.reconciledAmountPaise)}`);
  console.log(`Identified gap:     ${formatInr(f.identifiedGapPaise)}`);
  console.log(`Missing credit:     ${formatInr(f.missingCreditAmountPaise)}  (${f.missingCreditCount} claims)`);
  console.log(`Unresolved:         ${formatInr(f.unresolvedAmountPaise)}  (${f.unresolvedCount} claims)`);
  console.log(`Unclaimed in 26AS:  ${formatInr(f.unclaimedAmountPaise)}`);
  console.log("");

  console.log("CONFUSION MATRIX  (rows = truth, columns = predicted)");
  const present = GROUND_TRUTH_DEFECTS.filter((label) =>
    k.perClass.some((row) => row.label === label),
  );
  const short = (label: string) =>
    label
      .split("_")
      .map((part) => part.slice(0, 3))
      .join(".")
      .slice(0, 11);
  console.log(`  ${"".padEnd(30)} ${present.map((p) => pad(short(p), 12)).join("")}`);
  for (const truth of present) {
    const row = k.confusion.get(truth);
    const cells = present.map((predicted) => pad(row?.get(predicted) ?? 0, 12)).join("");
    console.log(`  ${truth.padEnd(30)} ${cells}`);
  }
  console.log("");

  console.log("TIMING");
  for (const [stage, ms] of Object.entries(timings)) {
    console.log(`  ${stage.padEnd(24)} ${pad(ms.toFixed(0), 6)} ms`);
  }
}

function main() {
  const timings: Record<string, number> = {};
  let mark = performance.now();
  const lap = (stage: string) => {
    const now = performance.now();
    timings[stage] = now - mark;
    mark = now;
  };

  let ledger;
  let credits;
  let label: string;

  if (useGolden) {
    const golden = goldenDataset();
    ledger = golden.ledger;
    credits = golden.credits;
    label = `golden fixtures (${ledger.length} ledger rows)`;
    lap("generate");
  } else {
    const dataset = generateDataset(seed);
    lap("generate");
    assertValidDataset(dataset);
    lap("validate");
    ledger = dataset.ledger;
    credits = dataset.credits.filter((c) => c.version === 1);
    label = `synthetic, seed ${seed} — SYNTHETIC DEMONSTRATION DATA`;
  }

  const engine = toEngineRows({ ledger, credits });
  lap("normalize + strip ground truth");

  const result = reconcile(engine.ledger, engine.credits, {
    runId: useGolden ? "run_golden" : `run_seed_${seed}`,
  });
  lap("match + classify + cases");

  const report = evaluate({ result, ledger, credits });
  lap("evaluate");

  printReport(report, label, timings);
  console.log("");
  console.log(
    `  candidate pairs evaluated: ${result.run.candidatePairsEvaluated.toLocaleString("en-IN")}` +
      ` (vs ${(result.run.ledgerCount * result.run.creditCount).toLocaleString("en-IN")} for a full cross product)`,
  );
  console.log(`  largest candidate set for one row: ${result.run.maxCandidatesForOneRow}`);

  // Regression gate. A residual false-match rate is not zero and pretending
  // otherwise would be dishonest: a credit that shares the deductor, quarter,
  // exact transaction date and a plausible amount with one of our invoices is
  // genuinely indistinguishable from an under-reported filing for it. What must
  // not happen is that rate creeping upward unnoticed.
  const linkCount =
    report.financial.correctlyMatchedCount + report.financial.falseMatchCount;
  const falseMatchRate =
    linkCount === 0 ? 0 : report.financial.falseMatchCount / linkCount;
  console.log("");
  console.log(
    `  false-match rate: ${pct(falseMatchRate)} of ${linkCount.toLocaleString("en-IN")} links` +
      ` (ceiling ${pct(MAX_FALSE_MATCH_RATE)})`,
  );

  if (falseMatchRate > MAX_FALSE_MATCH_RATE) {
    process.exitCode = 1;
    console.log("");
    console.log(
      `FAILED: false-match rate ${pct(falseMatchRate)} exceeds the ${pct(MAX_FALSE_MATCH_RATE)} ceiling.`,
    );
  }
}

main();
