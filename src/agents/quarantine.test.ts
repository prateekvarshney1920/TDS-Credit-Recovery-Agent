import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The Phase 2 quarantine, extended to the agent layer.
 *
 * The whole accuracy story collapses if an agent can see the answers, so the
 * same source scan applies: no agent file may read a ground-truth field, import
 * the evaluation harness, or reach for a fixture.
 */
const AGENT_DIRS = ["src/agents"];

const GROUND_TRUTH_FIELDS = ["gtDefect", "gtLedgerId"];
const READ_PATTERNS = GROUND_TRUTH_FIELDS.flatMap((field) => [
  `.${field}`,
  `{ ${field}`,
  `["${field}"]`,
]);

function codeOnly(contents: string): string {
  return contents
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

const agentFiles = AGENT_DIRS.flatMap(sourceFiles);

describe("agent-layer quarantine", () => {
  it("finds agent sources to scan", () => {
    expect(agentFiles.length).toBeGreaterThanOrEqual(5);
  });

  it("never reads a ground-truth field", () => {
    const offenders: string[] = [];
    for (const file of agentFiles) {
      const contents = codeOnly(readFileSync(file, "utf8"));
      for (const pattern of READ_PATTERNS) {
        if (contents.includes(pattern)) offenders.push(`${file} reads ${pattern}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("never imports the evaluation harness, the generator or a fixture", () => {
    const banned = [
      "@/core/evaluate",
      "@/data/generator",
      "@/data/golden",
      "@/data/hero-cases",
      "@/data/defects",
    ];
    const offenders: string[] = [];
    for (const file of agentFiles) {
      const contents = codeOnly(readFileSync(file, "utf8"));
      for (const token of banned) {
        if (contents.includes(token)) offenders.push(`${file} imports ${token}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("never hard-codes a hero or golden identifier", () => {
    const offenders: string[] = [];
    for (const file of agentFiles) {
      const contents = codeOnly(readFileSync(file, "utf8"));
      for (const token of ["led_hero", "det_hero", "led_g0", "tcr_g0"]) {
        if (contents.includes(token)) offenders.push(`${file} references ${token}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps the LLM SDK inside the gateway", () => {
    // The provider must be swappable and the core must stay pure, so exactly one
    // file may name the SDK.
    const importers = agentFiles
      .filter((file) => codeOnly(readFileSync(file, "utf8")).includes("@anthropic-ai/sdk"))
      .map((file) => file.split(sep).join("/"));
    expect(importers).toEqual(["src/agents/gateway/index.ts"]);
  });

  it("keeps the LLM SDK out of src/core entirely", () => {
    const coreFiles = sourceFiles("src/core");
    for (const file of coreFiles) {
      const contents = codeOnly(readFileSync(file, "utf8"));
      expect(contents.includes("@anthropic-ai/sdk"), `${file}`).toBe(false);
      expect(contents.includes("@/agents"), `${file}`).toBe(false);
    }
  });

  it("keeps money out of the model's output schema", () => {
    // The strongest anti-hallucination guarantee available: the model is never
    // asked for an amount, so it cannot invent one.
    const schema = readFileSync("src/agents/investigator/schema.ts", "utf8");
    for (const token of ["Paise", "amount:", "expectedAmount", "creditedAmount", "z.bigint"]) {
      expect(schema.includes(token), `schema exposes ${token}`).toBe(false);
    }
  });
});
