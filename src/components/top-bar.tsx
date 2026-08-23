"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { useQueryParam } from "@/lib/use-query";
import { cn } from "@/lib/utils";

const TITLES: Array<{ test: (path: string) => boolean; title: string }> = [
  { test: (p) => p === "/", title: "TDS Credit Recovery" },
  { test: (p) => p === "/cases", title: "Recovery Queue" },
  { test: (p) => p.startsWith("/cases/"), title: "Recovery Case" },
];

/**
 * The top bar: where you are, and one way to find a case.
 *
 * Search posts to the queue rather than filtering client-side, so the server
 * stays the only thing that knows how to find a case.
 */
export function TopBar({ simulationMode }: { simulationMode: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const urlQuery = useQueryParam("q");
  const [query, setQuery] = useState("");

  // Keep the field in step with the URL after a navigation.
  useEffect(() => setQuery(urlQuery ?? ""), [urlQuery]);

  const title = TITLES.find((t) => t.test(pathname))?.title ?? "TDS Recovery";

  return (
    <header className="sticky top-0 z-20 flex h-14 items-center gap-4 border-b border-border bg-surface/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-surface/80 lg:px-6">
      <h1 className="truncate text-[15px] font-semibold tracking-tight">{title}</h1>

      <form
        className="relative ml-auto hidden sm:block"
        onSubmit={(event) => {
          event.preventDefault();
          const next = new URLSearchParams();
          if (query.trim()) next.set("q", query.trim());
          router.push(`/cases${next.size ? `?${next.toString()}` : ""}`);
        }}
      >
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search cases, deductors, invoices"
          aria-label="Search cases"
          className={cn(
            "h-8 w-[260px] rounded border border-input bg-surface-sunken pr-2.5 pl-8 text-[12.5px]",
            "placeholder:text-muted-foreground/70",
            "focus-visible:border-ring focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring/25 focus-visible:outline-none",
          )}
        />
      </form>

      {simulationMode ? (
        <span
          title="No live model is configured. AI investigation and drafting replay deterministic output, and email delivery is simulated."
          className="ml-auto flex shrink-0 items-center gap-1.5 rounded border border-border bg-surface-sunken px-2 py-1 text-[11px] font-medium text-muted-foreground sm:ml-0"
        >
          <span className="size-1.5 rounded-full bg-warning" aria-hidden />
          Simulation Mode
        </span>
      ) : null}

      <span className="hidden shrink-0 items-center gap-2 border-l border-border pl-3 text-[11.5px] text-muted-foreground md:flex">
        <span className="flex size-6 items-center justify-center rounded-full bg-secondary text-[10px] font-semibold text-foreground">
          FC
        </span>
        Finance Controller
      </span>
    </header>
  );
}
