"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { rootCauseLabel, statusMeta, trackLabel } from "@/lib/labels";
import type { QueueResult } from "@/db/views";

const TRACKS = [
  "DEDUCTOR_RECOVERY",
  "INTERNAL_CORRECTION",
  "CLAIM_OPPORTUNITY",
  "REVIEW_ONLY",
];

const SORTS = [
  { value: "priority", label: "Highest priority" },
  { value: "amount", label: "Largest amount" },
  { value: "probability", label: "Most likely to recover" },
  { value: "age", label: "Oldest first" },
];

/**
 * Queue filters.
 *
 * State lives in the URL, so a filtered queue is shareable, the server does the
 * filtering, and no predicate logic is duplicated on the client.
 */
export function QueueFilters({ facets }: { facets: QueueResult["facets"] }) {
  // The unfiltered total, from the facet counts — so "All statuses" keeps
  // describing the whole run rather than whatever the current filter matched.
  const total = facets.statuses.reduce((sum, facet) => sum + facet.count, 0);

  const router = useRouter();
  const params = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState(params.get("q") ?? "");

  // Keep the input in step when the URL changes elsewhere (a pipeline click).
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
  const track = params.get("track") ?? "";
  const sort = params.get("sort") ?? "priority";
  const active = Boolean(status || rootCause || track || params.get("q"));

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5 transition-opacity",
        pending && "opacity-60",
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
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Deductor, case, invoice…"
          aria-label="Search cases"
          className="h-7 w-52 rounded border border-input bg-surface-sunken pr-2 pl-8 text-[12px] placeholder:text-muted-foreground/70 focus-visible:border-ring focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring/25 focus-visible:outline-none"
        />
      </form>

      <span className="mx-0.5 hidden items-center text-muted-foreground/50 sm:flex" aria-hidden>
        <SlidersHorizontal className="size-3.5" />
      </span>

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
        label="Track"
        value={track}
        onChange={(value) => apply({ track: value })}
        options={[
          { value: "", label: "All tracks" },
          ...TRACKS.map((value) => ({ value, label: trackLabel(value) })),
        ]}
      />

      <Select
        label="Sort"
        value={sort}
        onChange={(value) => apply({ sort: value })}
        options={SORTS}
      />

      {active ? (
        <button
          type="button"
          onClick={() => apply({ q: null, status: null, rootCause: null, track: null })}
          className="inline-flex items-center gap-1 rounded border border-border px-2 py-1 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        >
          <X className="size-3" aria-hidden />
          Clear filters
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
    <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
      <span className="sr-only lg:not-sr-only">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-7 max-w-[210px] rounded border border-input bg-surface px-1.5 text-[12px] font-normal text-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 focus-visible:outline-none"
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
