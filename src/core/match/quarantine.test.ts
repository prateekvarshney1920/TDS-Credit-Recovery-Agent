import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { toEngineRows } from "@/core/match";
import { goldenDataset } from "@/data/golden";

/**
 * The ground-truth quarantine, enforced rather than promised.
 *
 * The accuracy number this project quotes is only worth something if the engine
 * genuinely never sees the answers. Two independent checks:
 *
 *  1. a source scan proving no engine file even mentions the field names, and
 *  2. a runtime check proving the rows handed to the engine do not carry them.
 *
 * `src/core/evaluate` is the one directory allowed to read ground truth, and
 * `src/data` owns writing it. Everything else is off limits.
 */

const ENGINE_DIRS = [
  "src/core/normalize",
  "src/core/match",
  "src/core/classify",
  "src/core/reconcile",
  "src/core/verify",
  "src/core/state-machine",
  "src/core/domain",
];

const GROUND_TRUTH_FIELDS = ["gtDefect", "gtLedgerId"];

/**
 * What a *read* of ground truth looks like in code: a property access, or a
 * destructure. `src/core/domain` has to declare the fields somewhere for the
 * generator and the evaluator to use, and a declaration is not a read — so the
 * scan looks for access patterns rather than any mention of the name.
 */
const READ_PATTERNS = GROUND_TRUTH_FIELDS.flatMap((field) => [
  `.${field}`,
  `{ ${field}`,
  `["${field}"]`,
]);

/**
 * Strips comments so the scans check *code*, not documentation. These files are
 * expected to discuss the quarantine in their docstrings; what must not happen
 * is a real reference.
 */
function codeOnly(contents: string): string {
  return contents
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
    } else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) {
      out.push(path);
    }
  }
  return out;
}

describe("ground-truth quarantine", () => {
  it("finds engine source files to scan", () => {
    const files = ENGINE_DIRS.flatMap(sourceFiles);
    expect(files.length).toBeGreaterThan(8);
  });

  it("never reads a ground-truth field in any engine source file", () => {
    const offenders: string[] = [];
    for (const file of ENGINE_DIRS.flatMap(sourceFiles)) {
      const contents = codeOnly(readFileSync(file, "utf8"));
      for (const pattern of READ_PATTERNS) {
        if (contents.includes(pattern)) offenders.push(`${file} reads ${pattern}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("confirms the fields are declared, so the scan above is meaningful", () => {
    // If the vocabulary ever moves, the read-scan would silently pass on nothing.
    const declarations = readFileSync("src/core/domain/types.ts", "utf8");
    for (const field of GROUND_TRUTH_FIELDS) {
      expect(declarations).toContain(`${field}:`);
    }
  });

  it("strips ground truth from the rows the engine receives", () => {
    const golden = goldenDataset();
    // The source rows definitely carry it, so the test is meaningful.
    expect(Object.keys(golden.ledger[0] ?? {})).toContain("gtDefect");
    expect(Object.keys(golden.credits[0] ?? {})).toContain("gtLedgerId");

    const engine = toEngineRows({ ledger: golden.ledger, credits: golden.credits });

    for (const row of engine.ledger) {
      for (const field of GROUND_TRUTH_FIELDS) {
        expect(Object.keys(row), row.id).not.toContain(field);
        expect(field in row, row.id).toBe(false);
      }
    }
    for (const row of engine.credits) {
      for (const field of GROUND_TRUTH_FIELDS) {
        expect(Object.keys(row), row.id).not.toContain(field);
        expect(field in row, row.id).toBe(false);
      }
    }
  });

  it("does not let ground truth survive JSON serialisation of engine rows", () => {
    const golden = goldenDataset();
    const engine = toEngineRows({ ledger: golden.ledger, credits: golden.credits });
    const serialised = JSON.stringify(engine, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    );
    for (const field of GROUND_TRUTH_FIELDS) {
      expect(serialised).not.toContain(field);
    }
  });

  it("keeps the evaluator as the only reader", () => {
    // If this ever fails, someone moved ground-truth reading out of the harness.
    const evaluator = readFileSync("src/core/evaluate/index.ts", "utf8");
    for (const field of GROUND_TRUTH_FIELDS) {
      expect(evaluator).toContain(`.${field}`);
    }
  });

  it("keeps the engine free of AI imports", () => {
    // Phase 2 is deterministic by contract. Nothing in the engine may reach for
    // a model, and nothing may import the (still empty) agent layer.
    const banned = ["@anthropic-ai", "@/agents", "openai"];
    for (const file of ENGINE_DIRS.flatMap(sourceFiles)) {
      const contents = codeOnly(readFileSync(file, "utf8"));
      for (const token of banned) {
        expect(contents.includes(token), `${file} imports ${token}`).toBe(false);
      }
    }
  });

  it("keeps float parsing out of the engine", () => {
    // parseFloat on an amount is the classic way float money creeps into a
    // reconciliation engine. Amounts reach the engine as bigint paise and the
    // string parser in src/core/normalize is digit-only, so nothing here needs
    // it. (`toFixed` is allowed: it only ever formats a similarity score for a
    // human-readable detail string, never an amount.)
    const banned = ["parseFloat"];
    const offenders: string[] = [];
    for (const file of ENGINE_DIRS.flatMap(sourceFiles)) {
      const contents = codeOnly(readFileSync(file, "utf8"));
      for (const token of banned) {
        if (contents.includes(token)) offenders.push(`${file} uses ${token}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
