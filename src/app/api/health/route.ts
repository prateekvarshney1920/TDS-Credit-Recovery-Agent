import { NextResponse } from "next/server";
import { APP } from "@/config/app";
import { env, hasAnthropicKey } from "@/config/env";
import { checkDatabase } from "@/db/health";

/** Never cached — a cached health check is not a health check. */
export const dynamic = "force-dynamic";

export async function GET() {
  const database = await checkDatabase();

  const body = {
    status: database.ok ? "ok" : "degraded",
    service: APP.service,
    version: APP.version,
    phase: 0,
    checks: {
      database: database.ok
        ? { status: "ok" as const, latencyMs: database.latencyMs }
        : { status: "fail" as const, error: database.error },
      // The AI layer lands in Phase 4. Reported so the endpoint tells the truth
      // about what is wired up rather than implying more than exists.
      ai: {
        status: "not_implemented" as const,
        mode: env.AI_MODE,
        keyConfigured: hasAnthropicKey,
      },
    },
    timestamp: new Date().toISOString(),
  };

  return NextResponse.json(body, { status: database.ok ? 200 : 503 });
}
