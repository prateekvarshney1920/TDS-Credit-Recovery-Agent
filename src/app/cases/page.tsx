import Link from "next/link";
import { CaseTable } from "@/components/case-table";
import { Amount } from "@/components/metric";
import { QueueFilters } from "@/components/queue-filters";
import { Eyebrow, Panel } from "@/components/ui/panel";
import { caseQueue, money, type QueueFilters as Filters } from "@/db/views";
import { rootCauseLabel, statusMeta, trackLabel } from "@/lib/labels";

export const dynamic = "force-dynamic";

export const metadata = { title: "Recovery Queue" };

const SORTS = new Set(["priority", "amount", "probability", "age"]);

export default async function CasesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const first = (key: string): string | undefined => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };

  const sortParam = first("sort");
  const filters: Filters = {
    search: first("q"),
    status: first("status"),
    rootCause: first("rootCause"),
    track: first("track"),
    sort: (sortParam && SORTS.has(sortParam) ? sortParam : "priority") as Filters["sort"],
    page: Number.parseInt(first("page") ?? "1", 10) || 1,
    limit: 25,
  };

  const queue = await caseQueue(filters);
  const filtered = Boolean(
    filters.search || filters.status || filters.rootCause || filters.track,
  );

  // Page total, summed from the same stored integers the rows display.
  const pageTotal = money(
    queue.rows.reduce((total, row) => total + BigInt(row.potentialRecovery.paise), 0n),
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold tracking-tight">
            Prioritise cases with the highest recovery impact
          </h2>
          <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-muted-foreground">
            Amounts are the identified gap. Recovery is only ever claimed once
            re-reconciliation proves it.
          </p>
          {filtered ? (
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11.5px]">
              <span className="text-muted-foreground">Filtered by</span>
              {filters.status ? (
                <FilterTag>{statusMeta(filters.status).label}</FilterTag>
              ) : null}
              {filters.rootCause ? (
                <FilterTag>{rootCauseLabel(filters.rootCause)}</FilterTag>
              ) : null}
              {filters.track ? <FilterTag>{trackLabel(filters.track)}</FilterTag> : null}
              {filters.search ? <FilterTag>“{filters.search}”</FilterTag> : null}
            </div>
          ) : null}
        </div>

        <div className="flex items-stretch divide-x divide-border rounded-md border border-border bg-surface">
          <div className="px-4 py-2.5 text-right">
            <Eyebrow>Cases</Eyebrow>
            <div className="mt-0.5 text-[15px] font-semibold tabular-nums">
              {queue.total.toLocaleString("en-IN")}
            </div>
          </div>
          <div className="px-4 py-2.5 text-right">
            <Eyebrow>On this page</Eyebrow>
            <div className="mt-0.5 text-[15px] font-semibold tabular-nums">
              <Amount value={pageTotal} />
            </div>
          </div>
        </div>
      </div>

      <Panel className="min-w-0">
        <QueueFilters facets={queue.facets} />
        <CaseTable
          rows={queue.rows}
          emptyTitle={
            queue.total === 0 && !filtered
              ? "No reconciliation run yet"
              : "No recovery cases match your filters"
          }
          emptyDetail={
            queue.total === 0 && !filtered
              ? "Seed the dataset and run a reconciliation to populate the queue."
              : "Try clearing the search or widening the status filter."
          }
        />
        {queue.pageCount > 1 ? (
          <Pagination
            page={queue.page}
            pageCount={queue.pageCount}
            total={queue.total}
            limit={queue.limit}
            params={params}
          />
        ) : null}
      </Panel>
    </div>
  );
}

function FilterTag({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded border border-brand-border bg-brand-subtle px-1.5 py-0.5 font-medium text-brand">
      {children}
    </span>
  );
}

function Pagination({
  page,
  pageCount,
  total,
  limit,
  params,
}: {
  page: number;
  pageCount: number;
  total: number;
  limit: number;
  params: Record<string, string | string[] | undefined>;
}) {
  const href = (target: number) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === "string" && key !== "page") next.set(key, value);
    }
    next.set("page", String(target));
    return `/cases?${next.toString()}`;
  };

  const from = (page - 1) * limit + 1;
  const to = Math.min(page * limit, total);

  return (
    <nav
      aria-label="Pagination"
      className="flex items-center justify-between gap-4 border-t border-border px-4 py-2.5 text-[12px]"
    >
      <span className="text-muted-foreground tabular-nums">
        {from.toLocaleString("en-IN")}–{to.toLocaleString("en-IN")} of{" "}
        {total.toLocaleString("en-IN")} cases
      </span>
      <div className="flex items-center gap-1.5">
        {page > 1 ? (
          <Link
            href={href(page - 1)}
            className="rounded border border-border px-2 py-1 transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            Previous
          </Link>
        ) : (
          <span className="rounded border border-border px-2 py-1 text-muted-foreground/45">
            Previous
          </span>
        )}
        <span className="px-1 text-muted-foreground tabular-nums">
          {page} / {pageCount}
        </span>
        {page < pageCount ? (
          <Link
            href={href(page + 1)}
            className="rounded border border-border px-2 py-1 transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            Next
          </Link>
        ) : (
          <span className="rounded border border-border px-2 py-1 text-muted-foreground/45">
            Next
          </span>
        )}
      </div>
    </nav>
  );
}
