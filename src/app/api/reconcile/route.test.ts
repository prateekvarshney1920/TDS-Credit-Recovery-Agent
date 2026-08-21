import { afterAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/reconcile/route";
import { prisma } from "@/db/client";

/**
 * The route handler is exercised directly with a Request, which is all a Next
 * route handler needs. Writing runs are cleaned up afterwards.
 */
const createdRunIds: string[] = [];

function post(body: unknown): Promise<Response> {
  return POST(
    new Request("http://localhost/api/reconcile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

afterAll(async () => {
  for (const runId of createdRunIds) {
    await prisma.caseEvent.deleteMany({ where: { case: { runId } } });
    await prisma.mismatchCase.deleteMany({ where: { runId } });
    await prisma.matchLink.deleteMany({ where: { runId } });
    await prisma.reconRun.deleteMany({ where: { id: runId } });
  }
  await prisma.$disconnect();
});

describe("POST /api/reconcile — validation", () => {
  it("rejects malformed JSON", async () => {
    const response = await post("{not json");
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("invalid_json");
  });

  it("rejects an unknown field rather than ignoring it", async () => {
    const response = await post({ statementVersion: 1, nonsense: true });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("validation_failed");
  });

  it("rejects an out-of-range statement version", async () => {
    const response = await post({ statementVersion: 7 });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error).toBe("validation_failed");
    expect(body.issues[0].path).toBe("statementVersion");
  });

  it("rejects a malformed reference date with a useful message", async () => {
    const response = await post({ asOf: "15-02-2025" });
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.issues[0].message).toContain("YYYY-MM-DD");
  });
});

describe("POST /api/reconcile — dry run", () => {
  it("reconciles and scores without writing", async () => {
    const before = await prisma.reconRun.count();
    const response = await post({ dryRun: true, asOf: "2025-02-15" });
    expect(response.status).toBe(200);

    const body = await response.json();
    expect(body.dryRun).toBe(true);
    expect(body.runId).toMatch(/^run_[0-9a-f]{16}$/);
    expect(body.summary.ledgerRows).toBeGreaterThan(0);
    expect(body.summary.cases).toBeGreaterThan(0);
    expect(body.summary.asOf).toBe("2025-02-15");
    expect(await prisma.reconRun.count()).toBe(before);
  });

  it("returns a concise summary, not the raw dataset", async () => {
    const response = await post({ dryRun: true, asOf: "2025-02-15" });
    const text = await response.text();
    // A payload carrying 6,000 rows would be orders of magnitude larger.
    expect(text.length).toBeLessThan(2_000);
    expect(text).not.toContain("led_000001");
  });

  it("reports amounts as exact rupee strings, never floats", async () => {
    const body = await (await post({ dryRun: true, asOf: "2025-02-15" })).json();
    for (const key of ["identifiedGap", "potentialRecovery", "reconciled"]) {
      expect(typeof body.summary[key]).toBe("string");
      expect(body.summary[key]).toMatch(/^\d+\.\d{2}$/);
    }
  });

  it("splits cases across the recovery tracks", async () => {
    const body = await (await post({ dryRun: true, asOf: "2025-02-15" })).json();
    expect(body.summary.byTrack.DEDUCTOR_RECOVERY).toBeGreaterThan(0);
    expect(body.summary.byTrack.INTERNAL_CORRECTION).toBeGreaterThan(0);
    expect(body.summary.byTrack.CLAIM_OPPORTUNITY).toBeGreaterThan(0);
  });
});

describe("POST /api/reconcile — persisting", () => {
  it("writes the run and reports what it wrote", async () => {
    const response = await post({ asOf: "2025-03-01" });
    expect(response.status).toBe(200);

    const body = await response.json();
    createdRunIds.push(body.runId);

    expect(body.replacedExistingRun).toBe(false);
    expect(body.summary.persisted.cases).toBeGreaterThan(0);
    expect(body.summary.persisted.caseEvents).toBe(body.summary.persisted.cases);

    const run = await prisma.reconRun.findUnique({ where: { id: body.runId } });
    expect(run).not.toBeNull();
    expect(run?.asOf.toISOString().slice(0, 10)).toBe("2025-03-01");
  });

  it("is idempotent — the same request twice leaves one run", async () => {
    const first = await (await post({ asOf: "2025-03-02" })).json();
    createdRunIds.push(first.runId);
    const cases = await prisma.mismatchCase.count({ where: { runId: first.runId } });

    const second = await (await post({ asOf: "2025-03-02" })).json();
    expect(second.runId).toBe(first.runId);
    expect(second.replacedExistingRun).toBe(true);
    expect(await prisma.mismatchCase.count({ where: { runId: first.runId } })).toBe(cases);
    expect(await prisma.reconRun.count({ where: { id: first.runId } })).toBe(1);
  });

  it("derives a different run for a different reference date", async () => {
    const a = await (await post({ asOf: "2025-03-03", dryRun: true })).json();
    const b = await (await post({ asOf: "2025-03-04", dryRun: true })).json();
    expect(a.runId).not.toBe(b.runId);
  });
});
