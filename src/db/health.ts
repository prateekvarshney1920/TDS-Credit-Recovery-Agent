import { prisma } from "@/db/client";

export type DbHealth =
  | { ok: true; latencyMs: number }
  | { ok: false; error: string };

/**
 * Cheapest possible liveness probe: one round trip to SQLite.
 * Never throws — callers render the failure rather than 500-ing.
 */
export async function checkDatabase(): Promise<DbHealth> {
  const startedAt = performance.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return { ok: true, latencyMs: Math.round(performance.now() - startedAt) };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "unknown database error",
    };
  }
}
