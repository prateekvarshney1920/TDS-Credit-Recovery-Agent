# TDS Credit Recovery Agent

Reconciles a TDS receivable ledger against Form 26AS, investigates why credits are
missing, prioritises what to chase, drafts the deductor communication, and tracks
each case until the credit is verifiably recovered.

Built for the **Razorpay AI Builder Internship 2026** (problem statement PS-5).
Implementation plan and scope freeze: [`PLAN.md`](./PLAN.md).

> **Prototype on synthetic data.** Not connected to any Razorpay system, and not
> tax advice. Every dataset in this repo is generated.

**Current state: complete.** The deterministic engine reconciles at **99.88%
macro-F1** and scores every case; the AI Investigator explains one case at a
time; the Communication Agent drafts the deductor request and only a named human
can send it; a case reaches `RECOVERED` only when the same engine, re-run over a
revised 26AS, proves it — and the operator UI drives that whole loop.

---

## Quick start

```bash
npm install
cp .env.example .env
npm run db:push
npm run seed
npm run dev
```

Then, with the server running, reconcile once and build the offline AI fixtures:

```bash
curl -X POST localhost:3000/api/reconcile && npm run ai:cache
```

Restart the dev server after `ai:cache` — the fixture file is read once per
process. Open <http://localhost:3000>.

`npm install` runs `prisma generate` automatically (postinstall), so the Prisma
client is present on a fresh clone. **No API key is needed at any point.**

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
| `npm run generate` | Generate the dataset in memory, validate it, print the summary (no DB writes) |
| `npm run seed` | Generate, validate and write to SQLite |
| `npm run fixtures` | Regenerate the committed CSV fixtures |
| `npm run eval` | Reconcile and score the engine against held-out ground truth |
| `npm run ai:cache` | Write `fixtures/ai-cache.json` so the agents work offline |

`generate`, `seed`, `fixtures` and `eval` accept a seed: `npm run eval -- 999`.
`npm run eval -- --golden` scores the 26 hand-built edge cases instead.

## Architecture

A modular monolith: one process, one database file, one deploy.

```
src/
├── app/                 Next.js App Router — pages and route handlers
│   └── api/health/      Liveness probe (DB round trip + config report)
├── components/          UI — app shell, navigation, shadcn/ui primitives
├── core/                Deterministic engine. Pure functions, no I/O, no AI.
│   ├── domain/          Closed value sets and domain types
│   ├── calendar.ts      Indian FY / quarter arithmetic
│   ├── money.ts         Integer paise arithmetic
│   ├── normalize/       Identifiers, names, dates, string→paise parsing
│   ├── match/           Blocking, evidence scoring, 1:1 assignment
│   ├── classify/        Outcome and root-cause rules, confidence
│   ├── reconcile/       Orchestration and case creation
│   ├── evaluate/        Metrics. The ONLY reader of ground truth.
│   ├── score/           Eligibility, estimated recovery probability, priority
│   └── state-machine/   Case lifecycle and transition guard
├── agents/              The only place an LLM is ever called.
│   ├── gateway/         The only file that names an LLM SDK. Modes: live/cached/off
│   ├── investigator/    Evidence bundle, output schema, guardrails
│   ├── communicator/    Template-grounded drafting + fact fence       (Phase 5)
│   └── triage/          Deductor reply classification                 (Phase 7)
├── data/                Synthetic dataset. Deterministic, seeded, never Math.random().
│   ├── generator/       Generator, validator, summary
│   ├── golden/          26 hand-built edge cases with their expected verdicts
│   ├── hero-cases.ts    5 pinned rows the demo walks through
│   ├── defects.ts       Defect kinds and the approved mix
│   ├── prng.ts          Seeded mulberry32 with named sub-streams
│   └── csv.ts           Fixture serialisation (write only)
├── db/                  Prisma client and health check
├── lib/                 Formatting and shared utilities
├── config/              Validated environment and app constants
└── types/               Cross-layer DTO and API shapes
```

Three invariants the whole codebase depends on:

- **The deterministic core owns every number.** Matching, gap amounts, priority
  scores, state transitions and recovered totals are computed in `src/core`. No
  LLM ever produces a monetary value.
- **Money is integer paise.** Stored as `BigInt`, passed around as paise, divided
  by 100 only in `src/lib/format.ts` at the display boundary. No floats, ever.
- **Ground truth is quarantined.** The generator labels every injected defect in
  `gtDefect` / `gtLedgerId`. Only the evaluation harness may read those columns —
  the reconciliation engine must not load them, they are absent from every CSV
  fixture, and they must never reach an AI prompt. Without that rule the accuracy
  number the project quotes would be meaningless.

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
| 1 | Domain types, state machine, deterministic data generator | **done** |
| 2 | Normalisation, L1–L4 reconciliation engine, accuracy harness | **done** |
| 3 | Recovery probability, five-factor priority score, case persistence | **done** |
| 4 | AI gateway and Investigator agent | **done** |
| 5 | Communication drafting, guardrails, human approval gate | **done** |
| 6 | Revised 26AS ingest, re-reconciliation, verified recovery | **done** |
| 7 | Operator UI: dashboard, recovery queue, case workspace | **done** |

## Operator UI

Three screens, server-rendered, on a compact enterprise shell: a left rail
(Dashboard / Recovery Queue, then Investigations, Approvals and Verification as
real filtered views of the queue), a top bar with search and the Simulation Mode
indicator, and a light neutral canvas with white surfaces.

Reads go through a thin projection layer
([`src/db/views.ts`](./src/db/views.ts)) that selects persisted columns and
formats them; **every consequential action posts to the existing API routes**, so
no business logic is duplicated in React.

| Route | What it is for |
|---|---|
| `/` | Executive dashboard: potential recovery, open cases, verified recovered, recovery rate, the pipeline, the root-cause breakdown, and the activity feed |
| `/cases` | The operator work queue — search, status and root-cause filters, four sorts, pagination, highest priority first |
| `/cases/:caseId` | The case workspace: deterministic finding, ledger-vs-26AS evidence, recovery intelligence, AI investigation, correction request with the approval gate, verification proof, and the full event trail |

**Money is never ambiguous.** Four figures are kept distinct everywhere they
appear — *potential recovery* (identified as unclaimable), *identified gap*,
*verified recovered* (proven by re-reconciliation), and *remaining*. A case shows
a recovered amount only when the backend says it is `RECOVERED`. Amounts cross to
the browser as pre-formatted strings plus exact integer paise; no float
arithmetic happens in the UI.

**The UI decides nothing.** Approve and reject render only when the backend's own
`canApprove` / `canReject` say so. The next-step control on a case is chosen from
the persisted status, and the endpoint still refuses anything the state machine
forbids — a refusal is shown verbatim rather than swallowed. Consequential
actions name their consequence before they run ("This marks the case as
contacted. Delivery is simulated — no email is sent.").

**The evidence table defers to the engine.** Field verdicts come from the stored
per-signal results, not from comparing the two displayed strings — `Q3 · FY
2024-25` and `Q3 · AY 2025-26` are the same period, and a naive diff would report
a mismatch the engine never found.

### Offline by default

`AI_MODE=cached` and `fixtures/ai-cache.json` make the whole product work with no
API key. Those cache entries are **deterministic fixtures, not recorded model
output** — written by `npm run ai:cache` from each case's own evidence — and the
UI labels an investigation served from them as a *replayed fixture*. A quiet
"Simulation Mode" chip sits in the header, and the simulated-delivery notice on
every letter is never hidden.

### The demo path

1. `/` — ₹52.86 L identified across 1,408 recoverable claims, nothing recovered yet
2. Open the ₹4.26 L PAN mismatch (H1)
3. Deterministic finding, then the ledger-vs-26AS evidence: `AABCN1234K` against `AABCN1234R`, everything else matching
4. Run investigation → root cause and remedy
5. Draft correction request → `Awaiting Approval`
6. **Approve & contact** → `CONTACTED` → `AWAITING_RESPONSE`, delivery simulated
7. Simulate the deductor's correction → `CORRECTION_EXPECTED` (still ₹0 recovered)
8. Verify against the revised 26AS → the same engine returns **MATCHED, L1 exact**
9. **RECOVERED ₹4,26,000**, 8/8 criteria, remaining ₹0

## Closed-loop recovery verification

The rule the whole phase exists to enforce:

> **`RECOVERED` is derived from re-reconciliation, never asserted.**

No code path reaches `RECOVERED` from a case id, a statement version, a
deductor's promise, or an AI confidence. Verification re-runs the **same Phase 2
engine** over the revised statement and takes the engine's own verdict.

```bash
curl -X POST localhost:3000/api/cases/<caseId>/simulate-response   -H 'content-type: application/json' -d '{"responseType":"CORRECTION_FILED"}'
curl -X POST localhost:3000/api/cases/<caseId>/verify   -H 'content-type: application/json' -d '{"statementVersion":2}'
curl localhost:3000/api/cases/<caseId>/verification
```

`CORRECTION_FILED` moves the case to `CORRECTION_EXPECTED` and touches no
financial column — a promise to file is not a filing. Only `/verify` can prove
recovery, and it does so through eight criteria:

| | Criterion |
|---|---|
| 1 | the case was in a deductor correction workflow |
| 2 | revised tax-credit data exists |
| 3 | the Phase 2 reconciliation engine re-ran over it |
| 4 | the original mismatch is no longer present (engine says `MATCHED`) |
| 5 | the expected credit is attributable to our PAN |
| 6 | the full expected amount is reconciled |
| 7 | no contradictory duplicate exists for the claim |
| 8 | SYSTEM performs the transition from `VERIFICATION_PENDING` |

All eight, or no recovery. A shortfall or a new duplicate yields
`PARTIALLY_RESOLVED` / `NOT_RESOLVED` with the failing criterion named, and the
case stays in `VERIFICATION_PENDING` so a later statement can be verified.

**The recovered amount is derived, not looked up.** It is
`claimable(revised) − claimable(original)`, where a credit counts as claimable
only when the engine matched it: for a wrong-PAN case nothing was claimable and
all of it now is; for a short-amount case only the shortfall is recovered. The
API reports the identified gap and the verified recovery as separate figures, and
never calls the former "recovered".

The revised statement is the Phase 1 fixture, ingested on demand. The **merge
rule** is the one fixed when it was generated: for a given quarter, the highest
version present is authoritative — so a revised Q3 reconciles against the
original Q1, Q2 and Q4, exactly as a re-downloaded Form 26AS would.

Verification is **idempotent**: the re-reconciliation has a content-hash identity,
so repeating it returns the existing record without a second set of events, a
second transition, or a second rupee.

No AI is involved in this decision, and no external service: synthetic data,
local SQLite, the same engine.

## Reconciliation engine

`npm run eval` reconciles the dataset and scores the result against the ground
truth the engine never sees.

| Metric | Value |
|---|---|
| Macro F1 | **99.88%** |
| Macro precision / recall | 99.90% / 99.87% |
| False links | 1 of 5,569 (0.02%), ₹5,093 |
| Runtime, 6,000 x 5,691 rows | ~1.5 s |
| Candidate pairs evaluated | 325,671 of a possible 34.1 M (105x reduction) |

Matching is one evidence score banded into levels (L1 exact → L4 fuzzy), with
seven hard vetoes that reject a link no arithmetic score should be allowed to
justify — a PAN belonging to another taxpayer, an unrelated deductor, a period
more than one quarter away, a malformed statement row, an inexact amount on a
different date, an incoherent excess, and identity with no transaction evidence.
Where the best two candidates fall inside a 0.10 margin the engine returns
`UNRESOLVED` rather than guess. Thresholds and their reasoning live in
[`src/core/match/config.ts`](./src/core/match/config.ts).

## AI Investigator

One case, one compacted evidence bundle (~1.6–2.6 KB), one structured call, then
deterministic guardrails. No tool loop, no chain-of-thought, at most one retry
and only for malformed output.

```bash
curl -X POST localhost:3000/api/cases/<caseId>/investigate
```

The boundary is the point:

| | Owns |
|---|---|
| Deterministic engine | every financial fact — amounts, identifiers, dates, match status, confidence |
| Investigator | interpretation: what happened, which evidence supports it, what to do next |
| Guardrails | reject anything the evidence does not support |
| Human | approval before any consequential action |

The output schema has **no monetary field at all**, so the model is never asked
for an amount and cannot invent one. Eight guardrails run after the call: a fact
fence over every number, PAN, TAN and date in the narrative; rejection if the
agent overrules the engine's classification; and a hard block on a deductor-facing
action or contact recommendation for a case that is not on the recovery track. A
failure returns `REVIEW_REQUIRED` with a reason and parks the case in
`MANUAL_REVIEW` — it is never reported as a success.

`AI_MODE` selects the gateway: `live` calls Anthropic, `cached` replays
`fixtures/ai-cache.json` so the demo survives a dead network, `off` refuses so
callers fall back deterministically. Tests use a `FakeGateway` and never touch a
live API.

## Recovery communication and approval

A draft is a proposal, never an action. The agent may write; **only an explicit
human approval moves a case to `CONTACTED`**, and only that approval marks
anything as sent.

```bash
curl -X POST localhost:3000/api/cases/<caseId>/communications/draft
curl localhost:3000/api/cases/<caseId>/communications
curl -X POST localhost:3000/api/cases/<caseId>/communications/<id>/approve   -H 'content-type: application/json' -d '{"approvedBy":"controller@example.com"}'
curl -X POST localhost:3000/api/cases/<caseId>/communications/<id>/reject   -H 'content-type: application/json' -d '{"rejectedBy":"controller@example.com","reason":"tone"}'
```

Drafting takes the case to `APPROVAL_PENDING`. Approval asserts
`APPROVAL_PENDING -> CONTACTED -> AWAITING_RESPONSE` against the state machine
with actor `HUMAN`; rejection returns the case to `ACTION_REQUIRED` and contacts
nobody. There is no code path from a generated draft to a contacted deductor, and
`RECOVERED` remains unreachable from anywhere in this workflow.

**Delivery is simulated.** Every communication is stored with
`deliveryMode = "SIMULATED"` and no email is sent anywhere. The approval endpoint
says so in its response, so a demo cannot be misread.

Twelve guardrails run before a reviewer ever sees a draft. Beyond the fact fence —
the same allow-list the Investigator is held to, so a letter can only cite what
the evidence contains — whole categories of sentence are refused: deadlines,
penalties and prosecution, threats of escalation, statutory obligations,
"permanently lost", and any payment or banking instruction. A draft that fails is
persisted as `REVIEW_REQUIRED`, is never offered for approval, and the approval
endpoint refuses it.

Cases that are not on the deductor-recovery track short-circuit to
`NO_EXTERNAL_COMMUNICATION` **before any model call** — an internal duplicate
correction has nobody to write to, so the model is not asked and cannot be talked
into it.

Phase 5 runs with no API key. When the gateway cannot answer, a deterministic
composition built from the case's own facts stands in, held to exactly the same
guardrails — availability without a weaker gate.

## Recovery scoring

Every case is classified onto one of four tracks before any priority is computed,
so a mismatch never enters the deductor-chasing queue just for being a mismatch:
`DEDUCTOR_RECOVERY` · `INTERNAL_CORRECTION` · `CLAIM_OPPORTUNITY` · `REVIEW_ONLY`.

The amount at stake is not the arithmetic gap. For an identity mismatch the
credited amount equals the expected amount — the gap is nil — yet the whole
credit is unusable until corrected, so that is what gets scored.

Priority is 0–100 from five integer factors that sum exactly to the total:
financial impact 35 · estimated recovery probability 25 · evidence confidence 15
· urgency 15 · effort 10. Constants and their rationale are in
[`src/core/score/config.ts`](./src/core/score/config.ts).

> The recovery probability is an **estimate** built from informed priors for a
> prototype. It is not a measured statistic and not derived from any real
> company's recovery history.

```bash
curl -X POST localhost:3000/api/reconcile -H 'content-type: application/json' -d '{"dryRun":true}'
```

## Dataset

`npm run seed` builds a **synthetic demonstration dataset** — 180 deductors,
6,000 ledger rows and ~5,700 Form 26AS rows for FY 2024-25, with defects injected
according to the approved mix (68% clean, 9% never filed, 6% short-reported, 5%
quarter shift, 4% wrong PAN, 3% wrong TAN, 2% duplicate, 2% unclaimed, 1%
unmatched challan).

It is not derived from any real company's books and contains no real taxpayer
data. Generation is deterministic: the same seed produces identical IDs, amounts,
dates, defect labels and row ordering, on any machine.

Fixtures for the upload and verification flows live in [`fixtures/`](./fixtures).

## Tests

```bash
npm test          # 603 tests, 25 files
npm run eval      # reconciliation scored against held-out ground truth
npm run typecheck
npm run lint
npm run build
```

All five pass on a clean clone. The suite is deterministic and needs no API key:
AI tests inject a `FakeGateway`, and the reconciliation tests run the real engine
over the seeded dataset.

What the tests actually defend, rather than merely cover:

| Area | Guarded behaviour |
|---|---|
| Ground-truth quarantine | Defect labels are unreadable outside `src/core/evaluate` — enforced by a source scan *and* stripped at construction |
| Matching | Every veto, the 0.10 ambiguity margin, and the 23-case golden fixture set (98.48% macro-F1) |
| Money | Integer paise end to end; a float anywhere in a financial path fails |
| AI | Fact fence, schema rejection, retry ceiling, and deterministic fallback when the model is unavailable |
| Approval | No send without a named approver; `RECOVERED` is unreachable by any human-callable transition |
| Verification | Idempotent re-verification, and all eight criteria required before recovery is recorded |

> **Run tests with the dev server stopped.** A live server holds SQLite locks and
> two suites will time out in teardown.

## Known limitations

Stated plainly, because they bound what the numbers above mean.

**Data and environment**

- The dataset is **synthetic**. Metrics describe engine behaviour on generated
  defects, not on real Form 26AS filings, which will contain failure modes this
  data does not model.
- **No tax-portal integration.** Form 26AS arrives as a CSV; there is no TRACES
  or income-tax API client. Not implemented — a production extension.
- **Delivery is simulated.** An approved letter is recorded as sent; no email
  leaves the process.
- **The deductor reply is simulated** through an explicit endpoint. The
  *verification* it triggers is real — the same engine re-reconciles a revised
  statement — but the reply itself is operator-injected.
- **No authentication.** Approver identity is supplied by the caller and trusted.
  Acceptable for a prototype, not for anything holding real ledger data.

**Engine**

- **One false match remains**: 1 of 5,569 links, ₹5,093. It is left in rather
  than tuned away, because the threshold change that removes it costs recall on
  genuine short-reported credits.
- **Period-shift cases score ₹0 recoverable.** A quarter-shifted credit exists in
  26AS and is claimable in the other quarter, so the eligibility rules treat it
  as a timing correction rather than a recovery. Defensible, but it means this
  defect class never produces a rupee of recoverable amount.
- **Recovery probability is a prototype heuristic**, not a model fitted on
  outcomes. There is no historical recovery data to fit against.
- **Unbenchmarked above ~6,000 ledger rows.** Blocking is designed to scale, but
  that claim is not measured at larger volumes.

**AI**

- **The demo runs on replayed fixtures** (`AI_MODE=cached`). The live path is
  implemented and smoke-tested for wiring, but **live model behaviour has never
  been exercised end to end**, so nothing here characterises it.
- `AnthropicGateway` requires `ANTHROPIC_API_KEY`, so an OAuth-profile
  credential is refused. A known small fix, not applied because the live runtime
  was never used.

**Product surface**

- `MANUAL_REVIEW` is a dead end in the UI: the state machine permits legal exits,
  but no endpoint performs one.
- The operator UI targets desktop widths. Below 768px it is usable but not
  designed.

## License

Prototype submitted for evaluation. Not licensed for production use.
