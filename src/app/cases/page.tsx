import Link from "next/link";
import { CaseTable } from "@/components/case-table";
import { Amount } from "@/components/metric";
import { QueueFilters } from "@/components/queue-filters";
import { Panel } from "@/components/ui/panel";
import { caseQueue, money, type QueueFilters as Filters } from "@/db/views";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Recovery Queue",
};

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
    sort: (sortParam && SORTS.has(sortParam) ? sortParam : "priority") as Filters["sort"],
    page: Number.parseInt(first("page") ?? "1", 10) || 1,
    limit: 25,
  };

  const queue = await caseQueue(filters);

  // Page totals, summed from the same stored integers the rows display.
  const pagePotential = money(
    queue.rows.reduce((total, row) => total + BigInt(row.potentialRecovery.paise), 0n),
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[19px] font-semibold tracking-tight">Recovery queue</h1>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            Every claim, highest recovery priority first. Amounts are the
            identified gap — recovery is only claimed once verification proves it.
          </p>
        </div>
        <div className="text-right">
          <div className="text-[11.5px] text-muted-foreground">On this page</div>
          <div className="text-[15px] font-semibold tabular-nums">
            <Amount value={pagePotential} />
          </div>
        </div>
      </div>

      <Panel>
        <QueueFilters facets={queue.facets} />
        <CaseTable
          rows={queue.rows}
          emptyTitle={
            queue.total === 0 && !filters.search && !filters.status
              ? "No reconciliation run yet"
              : "No cases match these filters"
          }
          emptyDetail={
            queue.total === 0 && !filters.search && !filters.status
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
    <div className="flex items-center justify-between gap-4 border-t bg-muted/30 px-4 py-2.5 text-[12px]">
      <span className="text-muted-foreground tabular-nums">
        {from.toLocaleString("en-IN")}–{to.toLocaleString("en-IN")} of{" "}
        {total.toLocaleString("en-IN")} cases
      </span>
      <div className="flex items-center gap-1.5">
        {page > 1 ? (
          <Link
            href={href(page - 1)}
            className="rounded border px-2 py-1 transition-colors hover:bg-muted"
          >
            Previous
          </Link>
        ) : (
          <span className="rounded border px-2 py-1 text-muted-foreground/50">Previous</span>
        )}
        <span className="px-1 text-muted-foreground tabular-nums">
          {page} / {pageCount}
        </span>
        {page < pageCount ? (
          <Link
            href={href(page + 1)}
            className="rounded border px-2 py-1 transition-colors hover:bg-muted"
          >
            Next
          </Link>
        ) : (
          <span className="rounded border px-2 py-1 text-muted-foreground/50">Next</span>
        )}
      </div>
    </div>
  );
}
