"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV } from "@/config/app";
import { cn } from "@/lib/utils";

/**
 * Primary navigation. Routes that a later phase will build are rendered but
 * disabled, with the phase number shown — an honest empty state beats a dead link.
 */
export function TopNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Primary" className="border-b bg-background">
      <div className="mx-auto flex h-10 max-w-[1400px] items-stretch gap-1 px-6">
        {NAV.map((item) => {
          const active = pathname === item.href;

          if (!item.enabled) {
            return (
              <span
                key={item.href}
                aria-disabled="true"
                title={`Built in Phase ${item.phase}`}
                className="inline-flex cursor-not-allowed items-center gap-1.5 border-b-2 border-transparent px-3 text-[13px] text-muted-foreground/45"
              >
                {item.label}
                <span className="rounded border border-border px-1 font-mono text-[10px] leading-4 text-muted-foreground/60">
                  P{item.phase}
                </span>
              </span>
            );
          }

          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex items-center border-b-2 px-3 text-[13px] transition-colors",
                active
                  ? "border-brand font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
