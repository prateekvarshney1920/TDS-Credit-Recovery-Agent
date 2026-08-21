/**
 * Loads .env into process.env before any test module is imported.
 *
 * `src/config/env.ts` validates the environment at first import, and vitest does
 * not read .env on its own — Prisma happened to load it as a side effect, which
 * made the ordering fragile. A tiny explicit loader is clearer than depending on
 * that, and avoids adding a dotenv dependency back.
 */
import { existsSync, readFileSync } from "node:fs";

const path = ".env";
if (existsSync(path)) {
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 0) continue;
    const key = trimmed.slice(0, separator).trim();
    if (process.env[key] !== undefined) continue;
    const raw = trimmed.slice(separator + 1).trim();
    process.env[key] = raw.replace(/^["']|["']$/g, "");
  }
}
