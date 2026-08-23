"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BadgeCheck,
  CircleHelp,
  FileSearch,
  LayoutDashboard,
  Landmark,
  ListChecks,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { APP } from "@/config/app";
import { useQueryParam } from "@/lib/use-query";
import { cn } from "@/lib/utils";

/**
 * Primary navigation.
 *
 * Every workflow entry is a real, backend-driven view of the recovery queue —
 * "Approvals" is `/cases?status=APPROVAL_PENDING`, not a decorative route that
 * leads nowhere. Settings and Help have no pages, so they render as text rather
 * than as links that break.
 */
interface NavItem {
  label: string;
  href: string;
  icon: typeof LayoutDashboard;
  /** Query key/value this item represents, for active matching. */
  match?: { key: string; value: string };
}

const GROUPS: Array<{ label: string; items: NavItem[] }> = [
  {
    label: "Main",
    items: [
      { label: "Dashboard", href: "/", icon: LayoutDashboard },
      { label: "Recovery Queue", href: "/cases", icon: ListChecks },
    ],
  },
  {
    label: "Workflow",
    items: [
      {
        label: "Investigations",
        href: "/cases?status=DETECTED",
        icon: FileSearch,
        match: { key: "status", value: "DETECTED" },
      },
      {
        label: "Approvals",
        href: "/cases?status=APPROVAL_PENDING",
        icon: ShieldCheck,
        match: { key: "status", value: "APPROVAL_PENDING" },
      },
      {
        label: "Verification",
        href: "/cases?status=VERIFICATION_PENDING",
        icon: BadgeCheck,
        match: { key: "status", value: "VERIFICATION_PENDING" },
      },
    ],
  },
  {
    label: "Insights",
    items: [
      {
        label: "Recovered",
        href: "/cases?status=RECOVERED",
        icon: Landmark,
        match: { key: "status", value: "RECOVERED" },
      },
    ],
  },
];

export function Sidebar() {
  const pathname = usePathname();
  const status = useQueryParam("status");

  function isActive(item: NavItem): boolean {
    if (item.match) {
      return pathname === "/cases" && status === item.match.value;
    }
    if (item.href === "/") return pathname === "/";
    // The plain queue is active only when no workflow filter is narrowing it.
    return pathname.startsWith("/cases") && !status;
  }

  return (
    <aside className="sticky top-0 hidden h-screen w-[228px] shrink-0 flex-col border-r border-border bg-sidebar lg:flex">
      <div className="flex h-14 items-center gap-2.5 border-b border-border px-4">
        <span className="flex size-7 shrink-0 items-center justify-center rounded bg-brand text-brand-foreground">
          <Landmark className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[13px] font-semibold tracking-tight">
            TDS Recovery Agent
          </div>
          <div className="truncate text-[10.5px] text-muted-foreground">
            {APP.entity.name}
          </div>
        </div>
      </div>

      <nav aria-label="Primary" className="flex-1 overflow-y-auto px-2 py-3">
        {GROUPS.map((group) => (
          <div key={group.label} className="mb-4 last:mb-0">
            <div className="px-2 pb-1 text-[10px] font-semibold tracking-[0.08em] text-muted-foreground/70 uppercase">
              {group.label}
            </div>
            <ul className="space-y-0.5">
              {group.items.map((item) => {
                const active = isActive(item);
                const Icon = item.icon;
                return (
                  <li key={item.label}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "flex items-center gap-2.5 rounded px-2 py-1.5 text-[12.5px] transition-colors",
                        "focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none",
                        active
                          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                          : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                      )}
                    >
                      <Icon className="size-4 shrink-0" aria-hidden />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* No pages behind these, so they are labelled rather than linked. */}
      <div className="border-t border-border px-2 py-2">
        <ul className="space-y-0.5">
          {[
            { label: "Settings", icon: Settings },
            { label: "Help", icon: CircleHelp },
          ].map((item) => (
            <li key={item.label}>
              <span
                aria-disabled="true"
                className="flex cursor-not-allowed items-center gap-2.5 rounded px-2 py-1.5 text-[12.5px] text-muted-foreground/45"
              >
                <item.icon className="size-4 shrink-0" aria-hidden />
                {item.label}
              </span>
            </li>
          ))}
        </ul>
        <div className="px-2 pt-1.5 pb-0.5 text-[10px] text-muted-foreground/60">
          <span className="font-mono">{APP.entity.pan}</span> · FY{" "}
          {APP.entity.financialYear} · v{APP.version}
        </div>
      </div>
    </aside>
  );
}

/** The compact nav shown below the top bar when the sidebar is hidden. */
export function MobileNav() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Primary"
      className="flex items-stretch gap-1 border-b border-border bg-surface px-4 lg:hidden"
    >
      {[
        { href: "/", label: "Dashboard" },
        { href: "/cases", label: "Recovery Queue" },
      ].map((item) => {
        const active =
          item.href === "/" ? pathname === "/" : pathname.startsWith("/cases");
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex items-center border-b-2 px-2 py-2 text-[12.5px] transition-colors",
              active
                ? "border-brand font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </Link>
        );
      })}
    </nav>
  );
}
