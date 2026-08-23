/**
 * Read-only projections for the operator UI.
 *
 * Strictly a **read layer**: it selects persisted columns and shapes them for
 * display. It computes no financial figure, re-derives no score, and re-runs no
 * classification — every number here was written by the deterministic engine
 * (Phase 2), the scorer (Phase 3), or verification (Phase 6). Sums are counts
 * and totals over those stored values, done in integer paise.
 *
 * Amounts cross the server/client boundary as **rupee strings plus a paise
 * string**, never as numbers: BigInt is not serialisable, and a float would put
 * money through binary rounding.
 *
 * Every consequential action goes through the existing API routes, not this file.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/db/client";
import { formatInr, formatInrCompact } from "@/lib/format";
import { HEADLINE_EVENT_TYPES } from "@/lib/labels";

/** How money reaches the UI: pre-formatted, plus the exact integer for tests. */
export interface Money {
  display: string;
  compact: string;
  paise: string;
  isZero: boolean;
}

export function money(paise: bigint): Money {
  return {
    display: formatInr(paise),
    compact: formatInrCompact(paise),
    paise: paise.toString(),
    isZero: paise === 0n,
  };
}

const sum = (values: bigint[]): bigint => values.reduce((a, b) => a + b, 0n);

// ─── The run everything is scoped to ─────────────────────────────────────────

export interface RunSummary {
  id: string;
  asOf: string;
  statementVersion: number;
  ledgerCount: number;
  creditCount: number;
  matchedCount: number;
  caseCount: number;
  source: string;
}

/**
 * The most recent original-statement reconciliation. Verification runs are
 * version 2 and are deliberately excluded: they are evidence for a case, not the
 * book the dashboard reports on.
 */
export async function latestRun(): Promise<RunSummary | null> {
  const run = await prisma.reconRun.findFirst({
    where: { version: 1 },
    orderBy: { startedAt: "desc" },
  });
  if (!run) return null;
  return {
    id: run.id,
    asOf: run.asOf.toISOString().slice(0, 10),
    statementVersion: run.version,
    ledgerCount: run.ledgerCount,
    creditCount: run.creditCount,
    matchedCount: run.matchedCount,
    caseCount: run.caseCount,
    source: run.source,
  };
}

// ─── Dashboard ───────────────────────────────────────────────────────────────

export interface DashboardData {
  run: RunSummary;
  kpi: {
    /** Identified as unclaimable on the deductor-recovery track. Not recovered. */
    potentialRecovery: Money;
    openCases: number;
    /** Proven by verification. Zero until then. */
    recoveredAmount: Money;
    /** Verified recovered ÷ potential recovery, both from stored integers. */
    recoveryRate: { percent: number; recoveredCases: number; eligibleCases: number };
  };
  pipeline: Array<{ status: string; count: number; amount: Money }>;
  /**
   * The pipeline grouped into the five phases the product is about. Totals are
   * summed here, in integer paise, so no money arithmetic happens in the UI.
   */
  phases: Array<{
    label: string;
    total: number;
    amount: Money;
    stages: Array<{ status: string; count: number; amount: Money }>;
  }>;
  topOpportunities: QueueRow[];
  rootCauses: Array<{
    rootCause: string | null;
    count: number;
    amount: Money;
    /** Share of the identified gap, 0..100, for the bar width only. */
    share: number;
  }>;
  activity: Array<{
    id: string;
    caseId: string;
    type: string;
    actor: string;
    summary: string;
    ts: string;
  }>;
}

/** Cases still being worked: on the recovery track and not closed out. */
const OPEN_STATUSES = [
  "DETECTED",
  "INVESTIGATING",
  "ACTION_REQUIRED",
  "APPROVAL_PENDING",
  "CONTACTED",
  "AWAITING_RESPONSE",
  "CORRECTION_EXPECTED",
  "VERIFICATION_PENDING",
  "DISPUTED",
  "ESCALATED",
  "MANUAL_REVIEW",
];

export async function dashboardData(): Promise<DashboardData | null> {
  const run = await latestRun();
  if (!run) return null;

  const scope: Prisma.MismatchCaseWhereInput = { runId: run.id };
  const deductorScope: Prisma.MismatchCaseWhereInput = {
    runId: run.id,
    recoveryTrack: "DEDUCTOR_RECOVERY",
  };

  const [
    recoverableRows,
    openCases,
    recoveredRows,
    eligibleCount,
    pipelineGroups,
    pipelineAmounts,
    rootCauseGroups,
    events,
  ] = await Promise.all([
    prisma.mismatchCase.findMany({
      where: deductorScope,
      select: { recoverablePaise: true },
    }),
    prisma.mismatchCase.count({
      where: { ...deductorScope, status: { in: OPEN_STATUSES } },
    }),
    prisma.mismatchCase.findMany({
      where: { ...scope, status: "RECOVERED" },
      select: { recoveredPaise: true },
    }),
    prisma.mismatchCase.count({
      where: { ...deductorScope, recoverablePaise: { gt: 0 } },
    }),
    prisma.mismatchCase.groupBy({
      by: ["status"],
      where: scope,
      _count: { _all: true },
    }),
    prisma.mismatchCase.findMany({
      where: scope,
      select: { status: true, recoverablePaise: true },
    }),
    prisma.mismatchCase.groupBy({
      by: ["rootCause"],
      where: deductorScope,
      _count: { _all: true },
    }),
    prisma.caseEvent.findMany({
      where: { case: scope, type: { in: [...HEADLINE_EVENT_TYPES] } },
      orderBy: { ts: "desc" },
      take: 12,
      select: { id: true, caseId: true, type: true, actor: true, summary: true, ts: true },
    }),
  ]);

  const potentialPaise = sum(recoverableRows.map((r) => r.recoverablePaise));
  const recoveredPaise = sum(recoveredRows.map((r) => r.recoveredPaise));

  const amountByStatus = new Map<string, bigint>();
  for (const row of pipelineAmounts) {
    amountByStatus.set(
      row.status,
      (amountByStatus.get(row.status) ?? 0n) + row.recoverablePaise,
    );
  }
  const countByStatus = new Map(
    pipelineGroups.map((g) => [g.status, g._count._all]),
  );

  // Root-cause amounts need the rows, since groupBy cannot sum BigInt columns
  // portably on SQLite. One query, then summed as integers.
  const rootCauseRows = await prisma.mismatchCase.findMany({
    where: deductorScope,
    select: { rootCause: true, recoverablePaise: true },
  });
  const amountByCause = new Map<string, bigint>();
  for (const row of rootCauseRows) {
    const key = row.rootCause ?? "UNKNOWN";
    amountByCause.set(key, (amountByCause.get(key) ?? 0n) + row.recoverablePaise);
  }

  const pipeline = buildPipeline(countByStatus, amountByStatus);
  const top = await caseQueue({ limit: 6, sort: "priority", openOnly: true });

  const rootCauses = rootCauseGroups
    .map((g) => {
      const key = g.rootCause ?? "UNKNOWN";
      const amount = amountByCause.get(key) ?? 0n;
      return {
        rootCause: g.rootCause,
        count: g._count._all,
        amount: money(amount),
        share:
          potentialPaise > 0n
            ? Number((amount * 1000n) / potentialPaise) / 10
            : 0,
      };
    })
    .sort((a, b) => Number(BigInt(b.amount.paise) - BigInt(a.amount.paise)));

  return {
    run,
    kpi: {
      potentialRecovery: money(potentialPaise),
      openCases,
      recoveredAmount: money(recoveredPaise),
      recoveryRate: {
        percent:
          potentialPaise > 0n
            ? Number((recoveredPaise * 1000n) / potentialPaise) / 10
            : 0,
        recoveredCases: recoveredRows.length,
        eligibleCases: eligibleCount,
      },
    },
    pipeline,
    phases: buildPhases(pipeline),
    topOpportunities: top.rows,
    rootCauses,
    activity: events.map((e) => ({
      id: e.id,
      caseId: e.caseId,
      type: e.type,
      actor: e.actor,
      summary: e.summary,
      ts: e.ts.toISOString(),
    })),
  };
}

/** The journey, as phases. Stage membership is a display decision, not a rule. */
const PHASES: Array<{ label: string; statuses: string[] }> = [
  { label: "Detect", statuses: ["DETECTED"] },
  { label: "Investigate", statuses: ["INVESTIGATING", "ACTION_REQUIRED"] },
  { label: "Act", statuses: ["APPROVAL_PENDING", "CONTACTED", "AWAITING_RESPONSE"] },
  { label: "Verify", statuses: ["CORRECTION_EXPECTED", "VERIFICATION_PENDING"] },
  { label: "Recover", statuses: ["RECOVERED"] },
];

function buildPhases(
  pipeline: DashboardData["pipeline"],
): DashboardData["phases"] {
  const byStatus = new Map(pipeline.map((s) => [s.status, s]));
  return PHASES.map((phase) => {
    const stages = phase.statuses
      .map((status) => byStatus.get(status))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
    return {
      label: phase.label,
      total: stages.reduce((sum, s) => sum + s.count, 0),
      amount: money(stages.reduce((sum, s) => sum + BigInt(s.amount.paise), 0n)),
      stages,
    };
  });
}

function buildPipeline(
  counts: Map<string, number>,
  amounts: Map<string, bigint>,
): DashboardData["pipeline"] {
  const stages = [
    "DETECTED",
    "INVESTIGATING",
    "ACTION_REQUIRED",
    "APPROVAL_PENDING",
    "CONTACTED",
    "AWAITING_RESPONSE",
    "CORRECTION_EXPECTED",
    "VERIFICATION_PENDING",
    "RECOVERED",
  ];
  return stages.map((status) => ({
    status,
    count: counts.get(status) ?? 0,
    amount: money(amounts.get(status) ?? 0n),
  }));
}

// ─── Recovery queue ──────────────────────────────────────────────────────────

export interface QueueRow {
  id: string;
  deductorName: string;
  deductorSegment: string;
  mismatchType: string;
  rootCause: string | null;
  potentialRecovery: Money;
  recoveredAmount: Money;
  recoveryProbability: number | null;
  priorityScore: number | null;
  status: string;
  recommendedAction: string | null;
  recoveryTrack: string | null;
  ageDays: number;
}

export interface QueueFilters {
  search?: string;
  status?: string;
  rootCause?: string;
  track?: string;
  sort?: "priority" | "amount" | "probability" | "age";
  page?: number;
  limit?: number;
  /**
   * Restrict to cases still being worked. Used by the dashboard's opportunities
   * panel: a recovered or written-off case is no longer an opportunity, so
   * ranking one at the top of that list would misrepresent it.
   */
  openOnly?: boolean;
}

export interface QueueResult {
  rows: QueueRow[];
  total: number;
  page: number;
  pageCount: number;
  limit: number;
  /** For the filter dropdowns — only values actually present in the run. */
  facets: {
    statuses: Array<{ value: string; count: number }>;
    rootCauses: Array<{ value: string; count: number }>;
  };
}

const QUEUE_SELECT = {
  id: true,
  mismatchType: true,
  rootCause: true,
  recoverablePaise: true,
  recoveredPaise: true,
  recoveryProbability: true,
  priorityScore: true,
  status: true,
  recommendedAction: true,
  recoveryTrack: true,
  ageDays: true,
  deductor: { select: { name: true, segment: true } },
} satisfies Prisma.MismatchCaseSelect;

type QueueRecord = Prisma.MismatchCaseGetPayload<{ select: typeof QUEUE_SELECT }>;

const toQueueRow = (row: QueueRecord): QueueRow => ({
  id: row.id,
  deductorName: row.deductor.name,
  deductorSegment: row.deductor.segment,
  mismatchType: row.mismatchType,
  rootCause: row.rootCause,
  potentialRecovery: money(row.recoverablePaise),
  recoveredAmount: money(row.recoveredPaise),
  recoveryProbability: row.recoveryProbability,
  priorityScore: row.priorityScore,
  status: row.status,
  recommendedAction: row.recommendedAction,
  recoveryTrack: row.recoveryTrack,
  ageDays: row.ageDays,
});

const SORTS: Record<
  NonNullable<QueueFilters["sort"]>,
  Prisma.MismatchCaseOrderByWithRelationInput[]
> = {
  priority: [{ priorityScore: "desc" }, { recoverablePaise: "desc" }],
  amount: [{ recoverablePaise: "desc" }, { priorityScore: "desc" }],
  probability: [{ recoveryProbability: "desc" }, { priorityScore: "desc" }],
  age: [{ ageDays: "desc" }, { priorityScore: "desc" }],
};

export async function caseQueue(filters: QueueFilters = {}): Promise<QueueResult> {
  const run = await latestRun();
  const limit = Math.min(Math.max(filters.limit ?? 25, 1), 100);
  const page = Math.max(filters.page ?? 1, 1);

  if (!run) {
    return {
      rows: [],
      total: 0,
      page: 1,
      pageCount: 0,
      limit,
      facets: { statuses: [], rootCauses: [] },
    };
  }

  const where: Prisma.MismatchCaseWhereInput = { runId: run.id };
  if (filters.status) where.status = filters.status;
  else if (filters.openOnly) where.status = { in: OPEN_STATUSES };
  if (filters.rootCause) where.rootCause = filters.rootCause;
  if (filters.track) where.recoveryTrack = filters.track;

  const search = filters.search?.trim();
  if (search) {
    where.OR = [
      { id: { contains: search } },
      { deductor: { name: { contains: search } } },
      { ledger: { txnRef: { contains: search } } },
      { ledger: { invoiceNo: { contains: search } } },
    ];
  }

  const [total, rows, statusFacets, causeFacets] = await Promise.all([
    prisma.mismatchCase.count({ where }),
    prisma.mismatchCase.findMany({
      where,
      select: QUEUE_SELECT,
      orderBy: SORTS[filters.sort ?? "priority"],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.mismatchCase.groupBy({
      by: ["status"],
      where: { runId: run.id },
      _count: { _all: true },
    }),
    prisma.mismatchCase.groupBy({
      by: ["rootCause"],
      where: { runId: run.id },
      _count: { _all: true },
    }),
  ]);

  return {
    rows: rows.map(toQueueRow),
    total,
    page,
    pageCount: Math.ceil(total / limit),
    limit,
    facets: {
      statuses: statusFacets
        .map((f) => ({ value: f.status, count: f._count._all }))
        .sort((a, b) => b.count - a.count),
      rootCauses: causeFacets
        .filter((f): f is typeof f & { rootCause: string } => f.rootCause !== null)
        .map((f) => ({ value: f.rootCause, count: f._count._all }))
        .sort((a, b) => b.count - a.count),
    },
  };
}

// ─── Case detail ─────────────────────────────────────────────────────────────

export interface EvidenceSignalView {
  field: string;
  result: string;
  ledgerValue: string;
  creditValue: string;
  detail: string;
  weight: number;
}

export interface CaseDetail {
  id: string;
  status: string;
  mismatchType: string;
  rootCause: string | null;
  rootCauseSource: string | null;
  matchConfidence: number;
  matchLevel: string | null;
  recoveryTrack: string | null;
  eligibilityReason: string | null;
  recommendedAction: string | null;
  ageDays: number;

  amounts: {
    expected: Money;
    credited: Money;
    gap: Money;
    /** Identified as unclaimable. Never labelled "recovered". */
    potentialRecovery: Money;
    /** Proven by verification. Zero until then. */
    recovered: Money;
  };

  scoring: {
    recoveryProbability: number | null;
    recoveryConfidence: number | null;
    recoveryExplanation: string | null;
    priorityScore: number | null;
    priorityFactors: Array<{ key: string; value: number }>;
    priorityExplanation: string[];
    probabilityFactors: Array<{ name: string; value: number; detail: string }>;
  };

  deductor: {
    name: string;
    contactName: string;
    contactEmail: string;
    segment: string;
    sector: string;
    tan: string;
    priorCorrectionRate: number;
    avgResponseDays: number;
  };

  ledger: {
    txnRef: string;
    invoiceNo: string;
    deducteePan: string;
    deductorTan: string;
    section: string;
    quarter: number;
    financialYear: string;
    paymentDate: string;
    gross: Money;
    tdsExpected: Money;
    tdsRateBps: number;
  } | null;

  taxCredit: {
    statementId: string;
    deductorNameReported: string;
    deductorTan: string;
    deducteePan: string;
    section: string;
    quarter: number;
    assessmentYear: string;
    creditDate: string;
    grossReported: Money;
    tdsCredited: Money;
    filingStatus: string;
    version: number;
  } | null;

  evidence: EvidenceSignalView[];

  investigation: {
    id: string;
    status: string;
    validationCode: string;
    validationReason: string;
    model: string;
    source: string | null;
    confidence: number | null;
    createdAt: string;
    result: InvestigationView | null;
  } | null;

  communications: CommunicationView[];

  verification: VerificationView | null;

  events: Array<{
    id: string;
    type: string;
    actor: string;
    summary: string;
    ts: string;
  }>;
}

/** The Phase 4 output, as the UI reads it. Shape mirrors InvestigationResult. */
export interface InvestigationView {
  finding: {
    rootCause: string;
    confidence: number;
    whatHappened: string;
    whyItMatters: string;
  };
  evidence: Array<{ field: string; observation: string; importance: string }>;
  recovery: {
    recommendedAction: string;
    reason: string;
    expectedOutcome: string;
    estimatedEffort: string;
  };
  communication: { shouldContactDeductor: boolean; reason: string };
  uncertainty: { hasMaterialUncertainty: boolean; reason: string };
}

export interface CommunicationView {
  id: string;
  kind: string;
  templateId: string;
  subject: string;
  body: string;
  edited: boolean;
  requestedAction: string | null;
  status: string;
  generatedBy: string;
  guardrailsPassed: boolean;
  validationCode: string | null;
  validationReason: string | null;
  /** Authoritative: the UI must never offer an action the backend forbids. */
  canApprove: boolean;
  canReject: boolean;
  approvedBy: string | null;
  approvedAt: string | null;
  rejectedBy: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  deliveryMode: string;
  sentAt: string | null;
  createdAt: string;
  recipient: { name: string; email: string };
}

export interface VerificationView {
  id: string;
  status: string;
  code: string;
  reason: string;
  statementVersion: number;
  verificationRunId: string;
  previous: {
    status: string;
    mismatchType: string;
    rootCause: string | null;
    expected: Money;
    credited: Money;
    pan: string | null;
  };
  revised: {
    outcome: string;
    matchLevel: string | null;
    confidence: number;
    credited: Money;
    duplicateCount: number;
    matchedCreditId: string | null;
    pan: string | null;
  };
  amounts: {
    identifiedGap: Money;
    verifiedRecovered: Money;
    remaining: Money;
  };
  criteria: Array<{ id: number; label: string; met: boolean }>;
  evidenceSummary: string;
  actor: string;
  verifiedAt: string;
}

function parseJson<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export async function caseDetail(caseId: string): Promise<CaseDetail | null> {
  const row = await prisma.mismatchCase.findUnique({
    where: { id: caseId },
    include: {
      deductor: true,
      ledger: true,
      credit: true,
      events: { orderBy: { ts: "asc" } },
      investigations: { orderBy: { createdAt: "desc" }, take: 1 },
      comms: { orderBy: { createdAt: "desc" } },
      verifications: { orderBy: { verifiedAt: "desc" }, take: 1 },
    },
  });
  if (!row) return null;

  const evidence =
    parseJson<{ signals: EvidenceSignalView[] }>(row.evidenceJson)?.signals ?? [];
  const priority = parseJson<{
    total: number;
    factors: Record<string, number>;
    explanation: string[];
  }>(row.priorityBreakdownJson);
  const probabilityFactors =
    parseJson<Array<{ name: string; value: number; detail: string }>>(
      row.recoveryFactorsJson,
    ) ?? [];

  const investigation = row.investigations[0] ?? null;
  const verification = row.verifications[0] ?? null;

  // Where the investigation's output actually came from — LIVE, CACHE or
  // FALLBACK. The UI states it, so a replayed fixture is never mistaken for a
  // live model finding.
  const investigatorCall = investigation
    ? await prisma.aiCall.findFirst({
        where: { caseId, agent: "INVESTIGATOR" },
        orderBy: { createdAt: "desc" },
        select: { source: true },
      })
    : null;

  // The match level lives on the link the engine wrote, not on the case row.
  const link =
    row.ledgerId && row.creditId
      ? await prisma.matchLink.findUnique({
          where: {
            runId_ledgerId_creditId: {
              runId: row.runId,
              ledgerId: row.ledgerId,
              creditId: row.creditId,
            },
          },
          select: { level: true, score: true },
        })
      : null;

  return {
    id: row.id,
    status: row.status,
    mismatchType: row.mismatchType,
    rootCause: row.rootCause,
    rootCauseSource: row.rootCauseSource,
    matchConfidence: row.matchConfidence,
    matchLevel: link?.level ?? null,
    recoveryTrack: row.recoveryTrack,
    eligibilityReason: row.eligibilityReason,
    recommendedAction: row.recommendedAction,
    ageDays: row.ageDays,

    amounts: {
      expected: money(row.expectedPaise),
      credited: money(row.creditedPaise),
      gap: money(row.gapPaise),
      potentialRecovery: money(row.recoverablePaise),
      recovered: money(row.recoveredPaise),
    },

    scoring: {
      recoveryProbability: row.recoveryProbability,
      recoveryConfidence: row.recoveryConfidence,
      recoveryExplanation: row.recoveryExplanation,
      priorityScore: row.priorityScore,
      priorityFactors: Object.entries(priority?.factors ?? {}).map(
        ([key, value]) => ({ key, value }),
      ),
      priorityExplanation: priority?.explanation ?? [],
      probabilityFactors,
    },

    deductor: {
      name: row.deductor.name,
      contactName: row.deductor.contactName,
      contactEmail: row.deductor.contactEmail,
      segment: row.deductor.segment,
      sector: row.deductor.sector,
      tan: row.deductor.tan,
      priorCorrectionRate: row.deductor.priorCorrectionRate,
      avgResponseDays: row.deductor.avgResponseDays,
    },

    ledger: row.ledger
      ? {
          txnRef: row.ledger.txnRef,
          invoiceNo: row.ledger.invoiceNo,
          deducteePan: row.ledger.deducteePan,
          deductorTan: row.ledger.deductorTanRaw,
          section: row.ledger.section,
          quarter: row.ledger.quarter,
          financialYear: row.ledger.fy,
          paymentDate: row.ledger.paymentDate.toISOString().slice(0, 10),
          gross: money(row.ledger.grossPaise),
          tdsExpected: money(row.ledger.tdsExpectedPaise),
          tdsRateBps: row.ledger.tdsRateBps,
        }
      : null,

    taxCredit: row.credit
      ? {
          statementId: row.credit.statementId,
          deductorNameReported: row.credit.deductorNameReported,
          deductorTan: row.credit.deductorTan,
          deducteePan: row.credit.deducteePan,
          section: row.credit.section,
          quarter: row.credit.quarter,
          assessmentYear: row.credit.ay,
          creditDate: row.credit.creditDate.toISOString().slice(0, 10),
          grossReported: money(row.credit.grossReportedPaise),
          tdsCredited: money(row.credit.tdsCreditedPaise),
          filingStatus: row.credit.filingStatus,
          version: row.credit.version,
        }
      : null,

    evidence,

    investigation: investigation
      ? {
          id: investigation.id,
          status: investigation.status,
          validationCode: investigation.validationCode,
          validationReason: investigation.validationReason,
          model: investigation.model,
          source: investigatorCall?.source ?? null,
          confidence: investigation.confidence,
          createdAt: investigation.createdAt.toISOString(),
          result: parseJson<InvestigationView>(investigation.resultJson),
        }
      : null,

    communications: row.comms.map((c) => ({
      id: c.id,
      kind: c.kind,
      templateId: c.templateId,
      subject: c.subject,
      body: c.editedBody ?? c.bodyMarkdown,
      edited: c.editedBody !== null,
      requestedAction: c.requestedAction,
      status: c.status,
      generatedBy: c.generatedBy,
      guardrailsPassed: c.factFencePassed,
      validationCode: c.validationCode,
      validationReason: c.validationReason,
      // Mirrors GET /api/cases/:id/communications exactly — one rule, one place.
      canApprove:
        c.status === "DRAFT" && c.factFencePassed && row.status === "APPROVAL_PENDING",
      canReject: c.status === "DRAFT" || c.status === "REVIEW_REQUIRED",
      approvedBy: c.approvedBy,
      approvedAt: c.approvedAt?.toISOString() ?? null,
      rejectedBy: c.rejectedBy,
      rejectedAt: c.rejectedAt?.toISOString() ?? null,
      rejectionReason: c.rejectionReason,
      deliveryMode: c.deliveryMode,
      sentAt: c.sentAt?.toISOString() ?? null,
      createdAt: c.createdAt.toISOString(),
      recipient: {
        name: row.deductor.contactName,
        email: row.deductor.contactEmail,
      },
    })),

    verification: verification
      ? {
          id: verification.id,
          status: verification.status,
          code: verification.code,
          reason: verification.reason,
          statementVersion: verification.statementVersion,
          verificationRunId: verification.verificationRunId,
          previous: {
            status: verification.previousStatus,
            mismatchType: verification.previousMismatchType,
            rootCause: verification.previousRootCause,
            expected: money(verification.expectedPaise),
            credited: money(verification.previousCreditedPaise),
            pan: row.credit?.deducteePan ?? null,
          },
          revised: {
            outcome: verification.newOutcome,
            matchLevel: verification.newMatchLevel,
            confidence: verification.newConfidence,
            credited: money(verification.newCreditedPaise),
            duplicateCount: verification.newDuplicateCount,
            matchedCreditId: verification.newMatchedCreditId,
            pan: await revisedPan(verification.newMatchedCreditId),
          },
          amounts: {
            identifiedGap: money(verification.previousRecoverablePaise),
            verifiedRecovered: money(verification.verifiedRecoveredPaise),
            remaining: money(verification.remainingPaise),
          },
          criteria:
            parseJson<Array<{ id: number; label: string; met: boolean }>>(
              verification.criteriaJson,
            ) ?? [],
          evidenceSummary: verification.evidenceSummary,
          actor: verification.actor,
          verifiedAt: verification.verifiedAt.toISOString(),
        }
      : null,

    events: row.events.map((e) => ({
      id: e.id,
      type: e.type,
      actor: e.actor,
      summary: e.summary,
      ts: e.ts.toISOString(),
    })),
  };
}

/** The PAN the revised statement reports, read from the matched row itself. */
async function revisedPan(creditId: string | null): Promise<string | null> {
  if (!creditId) return null;
  const row = await prisma.taxCreditEntry.findUnique({
    where: { id: creditId },
    select: { deducteePan: true },
  });
  return row?.deducteePan ?? null;
}

/**
 * Counts for the navigation rail, so an operator can see where work is waiting
 * without opening each view. Same statuses the rail links to.
 */
export interface NavCounts {
  investigations: number;
  approvals: number;
  verification: number;
  recovered: number;
}

export async function navCounts(): Promise<NavCounts> {
  const run = await latestRun();
  if (!run) {
    return { investigations: 0, approvals: 0, verification: 0, recovered: 0 };
  }
  const count = (status: string) =>
    prisma.mismatchCase.count({ where: { runId: run.id, status } });

  const [investigations, approvals, verification, recovered] = await Promise.all([
    count("DETECTED"),
    count("APPROVAL_PENDING"),
    count("VERIFICATION_PENDING"),
    count("RECOVERED"),
  ]);
  return { investigations, approvals, verification, recovered };
}

/** Hero cases, so the demo has a front door. Looked up by ledger row, not by name. */
export async function heroCaseIds(): Promise<Record<string, string>> {
  const run = await latestRun();
  if (!run) return {};
  const rows = await prisma.mismatchCase.findMany({
    where: { runId: run.id, ledgerId: { startsWith: "led_hero_" } },
    select: { id: true, ledgerId: true },
    orderBy: { ledgerId: "asc" },
  });
  return Object.fromEntries(
    rows.flatMap((r) => (r.ledgerId ? [[r.ledgerId, r.id] as const] : [])),
  );
}
