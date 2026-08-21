import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";

/**
 * Server-side environment contract.
 *
 * Validated once, at first import, so a misconfigured deployment fails loudly at
 * startup instead of silently at request time. Never import this from a client
 * component — it would leak ANTHROPIC_API_KEY into the browser bundle.
 */
const envSchema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),

  /** SQLite connection string, resolved relative to the project root. */
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),

  /**
   * Anthropic credentials. Optional so the app still boots for anyone who clones
   * the repo without a key; the AI layer degrades to cached or off instead.
   */
  ANTHROPIC_API_KEY: z.string().optional().default(""),

  /**
   * live   — call the Anthropic API
   * cached — replay fixtures/ai-cache.json (offline-safe demo mode)
   * off    — deterministic rules only, no AI calls at all
   */
  AI_MODE: z.enum(["live", "cached", "off"]).default("cached"),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Loads .env into process.env for entry points that do not do it themselves.
 *
 * Next.js populates these variables in the app runtime, so this is a no-op there.
 * Standalone scripts and test runners do not, and until now they only worked by
 * accident of import order — whichever module happened to pull in Prisma first
 * loaded .env as a side effect, so a script whose first import reached this file
 * failed to start. Doing it explicitly removes that fragility for every entry
 * point at once. Variables already in the environment always win, so a real
 * deployment is never overridden by a stray file.
 */
function hydrateFromDotEnv(): void {
  if (!existsSync(".env")) return;

  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    const separator = trimmed.indexOf("=");
    if (separator < 0) continue;

    const key = trimmed.slice(0, separator).trim();
    if (process.env[key] !== undefined) continue;

    const value = trimmed.slice(separator + 1).trim();
    process.env[key] = value.replace(/^["']|["']$/g, "");
  }
}

function loadEnv(): Env {
  hydrateFromDotEnv();
  const parsed = envSchema.safeParse(process.env);

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("\n");
    throw new Error(
      `Invalid environment configuration:\n${issues}\n\nCopy .env.example to .env and fill it in.`,
    );
  }

  return parsed.data;
}

export const env = loadEnv();

/** True once a real key is present. Guards the AI layer added in Phase 4. */
export const hasAnthropicKey = env.ANTHROPIC_API_KEY.length > 0;
