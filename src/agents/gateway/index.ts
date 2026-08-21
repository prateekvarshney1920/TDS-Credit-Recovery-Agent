/**
 * The single entry point for every LLM call in this project.
 *
 * Nothing outside `src/agents` imports an LLM SDK, and no agent talks to a
 * provider directly. Everything goes through `LlmGateway`, which gives us four
 * things in one place: schema-validated output, a bounded retry, an audit record
 * per call, and an offline mode so the demo does not depend on a network.
 *
 * `AI_MODE` selects the implementation:
 *   live    call the Anthropic API
 *   cached  replay a pre-baked response from fixtures/ai-cache.json
 *   off     refuse, so the caller falls back to a deterministic path
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import type { AiAgent, AiCallSource } from "@/core/domain";
import { env, hasAnthropicKey } from "@/config/env";

/** The model this project uses. One provider, one model — see PLAN.md §11. */
export const INVESTIGATOR_MODEL = "claude-opus-5";

export interface StructuredCallRequest<T> {
  agent: AiAgent;
  caseId: string | null;
  /** Reusable instructions. Kept out of the per-request payload. */
  system: string;
  /** The case-specific evidence bundle, already compacted. */
  user: string;
  schema: z.ZodType<T>;
  schemaName: string;
  /** Version stamp stored with the result, so old rows stay interpretable. */
  promptVersion: string;
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
}

export interface StructuredCallResult<T> {
  ok: boolean;
  data?: T;
  source: AiCallSource;
  model: string;
  /** 1 normally; 2 when a malformed first response was retried once. */
  attempts: number;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  /** Raw text as returned, for the audit trail. Never re-parsed. */
  rawOutput: string;
  inputHash: string;
  failureReason?: string;
}

/** Written for every call, including cache hits and refusals. */
export interface AiCallRecord {
  agent: AiAgent;
  caseId: string | null;
  model: string;
  effort: string;
  inputHash: string;
  inputSummary: string;
  rawOutput: string;
  parsedOk: boolean;
  validationNotes: string | null;
  confidence: number | null;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  source: AiCallSource;
}

export interface LlmGateway {
  readonly model: string;
  readonly mode: "live" | "cached" | "off" | "fake";
  call<T>(request: StructuredCallRequest<T>): Promise<StructuredCallResult<T>>;
}

export function hashRequest(request: {
  system: string;
  user: string;
  schemaName: string;
}): string {
  return createHash("sha256")
    .update(`${request.schemaName}\n${request.system}\n${request.user}`)
    .digest("hex")
    .slice(0, 32);
}

// ─── Offline cache ───────────────────────────────────────────────────────────

const CACHE_PATH = join(process.cwd(), "fixtures", "ai-cache.json");
let cache: Record<string, unknown> | null = null;

function loadCache(): Record<string, unknown> {
  if (cache) return cache;
  cache = existsSync(CACHE_PATH)
    ? (JSON.parse(readFileSync(CACHE_PATH, "utf8")) as Record<string, unknown>)
    : {};
  return cache;
}

/** Test seam: lets a suite install a cache without touching the filesystem. */
export function __setCacheForTests(next: Record<string, unknown> | null): void {
  cache = next;
}

// ─── Live provider ───────────────────────────────────────────────────────────

/**
 * The only place an Anthropic SDK type appears. Structured output is requested
 * through `output_config.format`, so the response is schema-shaped at the API
 * boundary rather than parsed out of prose.
 */
export class AnthropicGateway implements LlmGateway {
  readonly model = INVESTIGATOR_MODEL;
  readonly mode = "live" as const;

  async call<T>(request: StructuredCallRequest<T>): Promise<StructuredCallResult<T>> {
    const inputHash = hashRequest(request);
    const startedAt = performance.now();

    const base = {
      source: "LIVE" as AiCallSource,
      model: this.model,
      inputHash,
      tokensIn: 0,
      tokensOut: 0,
      rawOutput: "",
    };

    if (!hasAnthropicKey) {
      return {
        ...base,
        ok: false,
        attempts: 0,
        latencyMs: 0,
        failureReason: "ANTHROPIC_API_KEY is not configured",
      };
    }

    // Imported lazily so a build without a key, or a run in cached mode, never
    // loads the SDK at all.
    const [{ default: Anthropic }, { zodOutputFormat }] = await Promise.all([
      import("@anthropic-ai/sdk"),
      import("@anthropic-ai/sdk/helpers/zod"),
    ]);
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });

    let lastError = "";
    let raw = "";
    let tokensIn = 0;
    let tokensOut = 0;

    // One retry, and only for malformed structured output. We do not ask the
    // model to critique or repair itself in a loop.
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const response = await client.messages.parse({
          model: this.model,
          max_tokens: request.maxTokens ?? 8_000,
          thinking: { type: "adaptive" },
          output_config: {
            effort: request.effort ?? "high",
            format: zodOutputFormat(request.schema as never),
          },
          system: request.system,
          messages: [{ role: "user", content: request.user }],
        });

        tokensIn = response.usage?.input_tokens ?? 0;
        tokensOut = response.usage?.output_tokens ?? 0;
        raw = JSON.stringify(response.parsed_output ?? null);

        if (response.stop_reason === "refusal") {
          return {
            ...base,
            ok: false,
            attempts: attempt,
            latencyMs: performance.now() - startedAt,
            rawOutput: raw,
            tokensIn,
            tokensOut,
            failureReason: "the model declined to answer",
          };
        }

        if (response.parsed_output == null) {
          lastError = "the model returned no schema-shaped output";
          continue;
        }

        return {
          ...base,
          ok: true,
          data: response.parsed_output as T,
          attempts: attempt,
          latencyMs: performance.now() - startedAt,
          rawOutput: raw,
          tokensIn,
          tokensOut,
        };
      } catch (error) {
        lastError = error instanceof Error ? error.message : "unknown provider error";
      }
    }

    return {
      ...base,
      ok: false,
      attempts: 2,
      latencyMs: performance.now() - startedAt,
      rawOutput: raw,
      tokensIn,
      tokensOut,
      failureReason: lastError || "structured output could not be obtained",
    };
  }
}

// ─── Cached and disabled ─────────────────────────────────────────────────────

/**
 * Replays a pre-baked response. This is what makes the demo survive a dead
 * network: `npm run warm:demo` (Phase 9) fills the cache from live calls, and
 * every later run is byte-identical without touching the API.
 */
export class CachedGateway implements LlmGateway {
  readonly model = INVESTIGATOR_MODEL;
  readonly mode = "cached" as const;

  async call<T>(request: StructuredCallRequest<T>): Promise<StructuredCallResult<T>> {
    const inputHash = hashRequest(request);
    const entry = loadCache()[inputHash];
    const base = {
      source: "CACHE" as AiCallSource,
      model: this.model,
      inputHash,
      attempts: 0,
      latencyMs: 0,
      tokensIn: 0,
      tokensOut: 0,
    };

    if (entry === undefined) {
      return {
        ...base,
        ok: false,
        rawOutput: "",
        failureReason: "no cached response for this case",
      };
    }

    const parsed = request.schema.safeParse(entry);
    if (!parsed.success) {
      return {
        ...base,
        ok: false,
        rawOutput: JSON.stringify(entry),
        failureReason: "the cached response no longer matches the schema",
      };
    }

    return { ...base, ok: true, data: parsed.data, rawOutput: JSON.stringify(entry) };
  }
}

/** AI_MODE=off. Refuses cleanly so the caller can fall back deterministically. */
export class DisabledGateway implements LlmGateway {
  readonly model = "none";
  readonly mode = "off" as const;

  async call<T>(request: StructuredCallRequest<T>): Promise<StructuredCallResult<T>> {
    return {
      ok: false,
      source: "FALLBACK",
      model: this.model,
      attempts: 0,
      latencyMs: 0,
      tokensIn: 0,
      tokensOut: 0,
      rawOutput: "",
      inputHash: hashRequest(request),
      failureReason: "AI_MODE is off",
    };
  }
}

// ─── Test double ─────────────────────────────────────────────────────────────

export type FakeResponder = (
  request: StructuredCallRequest<unknown>,
) => unknown | Promise<unknown>;

/**
 * Deterministic gateway for tests. The suite must never depend on a live API:
 * no cost, no network, no flake, and malformed output is easy to simulate.
 */
export class FakeGateway implements LlmGateway {
  readonly model = "fake-model";
  readonly mode = "fake" as const;
  readonly calls: Array<StructuredCallRequest<unknown>> = [];

  constructor(private readonly responder: FakeResponder) {}

  async call<T>(request: StructuredCallRequest<T>): Promise<StructuredCallResult<T>> {
    this.calls.push(request as StructuredCallRequest<unknown>);
    const inputHash = hashRequest(request);
    const raw = await this.responder(request as StructuredCallRequest<unknown>);
    const base = {
      source: "LIVE" as AiCallSource,
      model: this.model,
      inputHash,
      latencyMs: 1,
      tokensIn: 100,
      tokensOut: 50,
      rawOutput: JSON.stringify(raw ?? null),
    };

    const parsed = request.schema.safeParse(raw);
    if (!parsed.success) {
      return {
        ...base,
        ok: false,
        attempts: 2, // mirrors the real gateway: one retry, then give up
        failureReason: `schema validation failed: ${parsed.error.issues[0]?.message ?? "unknown"}`,
      };
    }
    return { ...base, ok: true, data: parsed.data, attempts: 1 };
  }
}

// ─── Selection ───────────────────────────────────────────────────────────────

export function resolveGateway(): LlmGateway {
  switch (env.AI_MODE) {
    case "live":
      return new AnthropicGateway();
    case "cached":
      return new CachedGateway();
    case "off":
    default:
      return new DisabledGateway();
  }
}
