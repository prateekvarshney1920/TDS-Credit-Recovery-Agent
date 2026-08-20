# TDS Credit Recovery Agent

Reconciles a TDS receivable ledger against Form 26AS, investigates why credits are
missing, prioritises what to chase, drafts the deductor communication, and tracks
each case until the credit is verifiably recovered.

Built for the **Razorpay AI Builder Internship 2026** (problem statement PS-5).
Implementation plan and scope freeze: [`PLAN.md`](./PLAN.md).

> **Prototype on synthetic data.** Not connected to any Razorpay system, and not
> tax advice. Every dataset in this repo is generated.

**Current state: Phase 0 (Foundation) complete.** No reconciliation, no AI, no
dataset yet — see [Build phases](#build-phases).

---

## Quick start

```bash
npm install
cp .env.example .env
npm run db:push
npm run dev
```

Then open <http://localhost:3000> and <http://localhost:3000/api/health>.

`npm install` runs `prisma generate` automatically (postinstall), so the Prisma
client is present on a fresh clone. No Anthropic API key is needed until Phase 4.

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Dev server (Turbopack) on :3000 |
| `npm run build` | Production build — also typechecks and lints |
| `npm start` | Serve the production build |
| `npm test` | Vitest, single run |
| `npm run test:watch` | Vitest, watch mode |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` | ESLint |
| `npm run db:push` | Apply `prisma/schema.prisma` to SQLite |
| `npm run db:reset` | Drop and recreate the local database |
| `npm run db:studio` | Prisma Studio |

## Architecture

A modular monolith: one process, one database file, one deploy.

```
src/
├── app/                 Next.js App Router — pages and route handlers
│   └── api/health/      Liveness probe (DB round trip + config report)
├── components/          UI — app shell, navigation, shadcn/ui primitives
├── core/                Deterministic engine. Pure functions, no I/O, no AI.
│   ├── domain/          Closed value sets and domain types          (Phase 1)
│   ├── normalize/       PAN/TAN validation, FY/quarter, string→paise (Phase 2)
│   ├── match/           L1–L4 matching cascade                       (Phase 2)
│   ├── classify/        Mismatch types and rule-based root causes    (Phase 2)
│   ├── score/           Recovery probability, priority score         (Phase 3)
│   └── state-machine/   Case lifecycle and transition guard          (Phase 1)
├── agents/              The only place an LLM is ever called.
│   ├── gateway/         Zod validation, retries, audit, fallback cache (Phase 4)
│   ├── investigator/    Tool-using root-cause investigation           (Phase 4)
│   ├── communicator/    Template-grounded drafting + fact fence       (Phase 5)
│   └── triage/          Deductor reply classification                 (Phase 7)
├── db/                  Prisma client and health check
├── lib/                 Formatting and shared utilities
├── config/              Validated environment and app constants
└── types/               Cross-layer DTO and API shapes
```

Two invariants the whole codebase depends on:

- **The deterministic core owns every number.** Matching, gap amounts, priority
  scores, state transitions and recovered totals are computed in `src/core`. No
  LLM ever produces a monetary value.
- **Money is integer paise.** Stored as `BigInt`, passed around as paise, divided
  by 100 only in `src/lib/format.ts` at the display boundary. No floats, ever.

## Stack

Next.js 15 (App Router) · TypeScript strict · Tailwind CSS v4 · shadcn/ui ·
lucide-react · Recharts · Prisma 6 + SQLite · Zod · Vitest

## Database

SQLite through Prisma, with the schema in [`prisma/schema.prisma`](./prisma/schema.prisma).
Nine models: `Deductor`, `LedgerEntry`, `TaxCreditEntry`, `MatchLink`,
`MismatchCase`, `Communication`, `CaseEvent`, `AiCall`, `ReconRun`.

- The database file lives at `prisma/dev.db` and is **not** committed. Recreate it
  with `npm run db:push`.
- `prisma db push` is used instead of migrations — the schema is still moving and
  the dataset is regenerable.
- **Prisma is pinned to v6 deliberately.** Prisma 7 requires a driver adapter, and
  the SQLite adapter depends on `better-sqlite3` — a native addon that npm builds
  with `node-gyp`, so `npm ci` on a clean clone fails without a C++ toolchain
  (Visual Studio on Windows). Prisma 6 reaches SQLite through its own precompiled
  query engine: no adapter, no native addon, no toolchain, on any platform.

## Environment

Copy `.env.example` to `.env`. Variables are validated by Zod at first import
(`src/config/env.ts`), so a bad configuration fails at startup rather than at
request time.

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | SQLite path. Prisma resolves it against `prisma/`, so `file:./dev.db` is `prisma/dev.db` |
| `ANTHROPIC_API_KEY` | from Phase 4 | Server-side only. Never committed, never sent to the browser |
| `AI_MODE` | no | `live` \| `cached` \| `off`. Defaults to `cached` |

## Build phases

| Phase | Scope | Status |
|---|---|---|
| 0 | Foundation: repo, app shell, Prisma + SQLite, health check | **done** |
| 1 | Domain types, state machine, deterministic data generator | next |
| 2 | Normalisation, L1–L4 reconciliation engine, accuracy harness | |
| 3 | Recovery probability and five-factor priority score | |
| 4 | AI gateway and tool-using Investigator | |
| 5 | Communication templates, drafting, fact fence, approval gate | |
| 6 | Operator UI: dashboard, workspace, queue, case detail | |
| 7 | Reply triage, revised 26AS ingest, recovery verification | |

## License

Prototype submitted for evaluation. Not licensed for production use.
