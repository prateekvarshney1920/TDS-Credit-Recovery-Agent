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
   * Anthropic credentials. Optional in Phase 0–3: no AI code exists yet, and the
   * app must still boot for anyone who clones the repo without a key.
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

function loadEnv(): Env {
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
