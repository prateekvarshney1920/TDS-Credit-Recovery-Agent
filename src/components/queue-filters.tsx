"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { rootCauseLabel, statusMeta } from "@/lib/labels";
import type { QueueResult } from "@/db/views";

/**
 * Queue filters. State lives in the URL, so a filtered queue is shareable and
 * the server does the filtering — no client-side data store, no duplicated
 * predicate logic.
 */
export function QueueFilters({ facets }: { facets: QueueResult["facets"] }) {
  // The unfiltered total, from the facet counts — so "All statuses" keeps
  // showing the whole run rather than however many the current filter matched.
  const total = facets.statuses.reduce((sum, facet) => sum + facet.count, 0);

  const router = useRouter();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState(params.get("q") ?? "");

  // Keep the input in step when the URL changes from elsewhere (a stage click).
  useEffect(() => setSearch(params.get("q") ?? ""), [params]);

  function apply(changes: Record<string, string | null>) {
    const next = new URLSearchParams(params.toString());
    for (const [key, value] of Object.entries(changes)) {
      if (value === null || value === "") next.delete(key);
      else next.set(key, value);
    }
    // Any filter change invalidates the page cursor.
    if (!("page" in changes)) next.delete("page");
    startTransition(() => router.push(`/cases?${next.toString()}`));
  }

  const status = params.get("status") ?? "";
  const rootCause = params.get("rootCause") ?? "";
  const sort = params.get("sort") ?? "priority";
  const active = Boolean(status || rootCause || params.get("q"));

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 border-b bg-muted/30 px-4 py-2.5",
        pending && "opacity-70",
      )}
    >
      <form
        className="relative"
        onSubmit={(event) => {
          event.preventDefault();
          apply({ q: search });
        }}
      >
        <Search
          className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Deductor, case id, invoice…"
          aria-label="Search cases"
          className="h-7 w-56 rounded border bg-background pr-2 pl-7 text-[12px] outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
        />
      </form>

      <Select
        label="Status"
        value={status}
        onChange={(value) => apply({ status: value })}
        options={[
          { value: "", label: `All statuses (${total.toLocaleString("en-IN")})` },
          ...facets.statuses.map((f) => ({
            value: f.value,
            label: `${statusMeta(f.value).label} (${f.count.toLocaleString("en-IN")})`,
          })),
        ]}
      />

      <Select
        label="Root cause"
        value={rootCause}
        onChange={(value) => apply({ rootCause: value })}
        options={[
          { value: "", label: "All root causes" },
          ...facets.rootCauses.map((f) => ({
            value: f.value,
            label: `${rootCauseLabel(f.value)} (${f.count.toLocaleString("en-IN")})`,
          })),
        ]}
      />

      <Select
        label="Sort by"
        value={sort}
        onChange={(value) => apply({ sort: value })}
        options={[
          { value: "priority", label: "Highest priority" },
          { value: "amount", label: "Largest amount" },
          { value: "probability", label: "Most likely to recover" },
          { value: "age", label: "Oldest first" },
        ]}
      />

      {active ? (
        <button
          type="button"
          onClick={() => apply({ q: null, status: null, rootCause: null })}
          className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11.5px] text-muted-foreground transition-colors hover:text-foreground"
        >
          <X className="size-3" aria-hidden />
          Clear
        </button>
      ) : null}
    </div>
  );
}

function Select({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
}) {
  return (
    <label className="inline-flex items-center gap-1.5 text-[11.5px] text-muted-foreground">
      <span className="sr-only sm:not-sr-only">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-7 max-w-[220px] rounded border bg-background px-1.5 text-[12px] text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
