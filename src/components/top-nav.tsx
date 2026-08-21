"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV } from "@/config/app";
import { cn } from "@/lib/utils";

/** Primary navigation. */
export function TopNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Primary" className="border-b bg-background">
      <div className="mx-auto flex h-10 max-w-[1400px] items-stretch gap-1 px-6">
        {NAV.map((item) => {
          const active =
            item.href === "/"
              ? pathname === "/"
              : pathname === item.href || pathname.startsWith(`${item.href}/`);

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
