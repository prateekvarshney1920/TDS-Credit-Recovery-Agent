"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  BadgeCheck,
  CircleHelp,
  FileSearch,
  Landmark,
  LayoutDashboard,
  ListChecks,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { APP } from "@/config/app";
import type { NavCounts } from "@/db/views";
import { useQueryParam } from "@/lib/use-query";
import { cn } from "@/lib/utils";

/**
 * Primary navigation.
 *
 * Every workflow entry is a real, backend-driven view of the recovery queue —
 * "Approvals" is `/cases?status=APPROVAL_PENDING`, not a decorative route that
 * leads nowhere — and each carries its live count so an operator can see where
 * work is waiting without opening anything. Settings and Help have no pages, so
 * they render as text rather than as links that break.
 */
interface NavItem {
  label: string;
  href: string;
  icon: typeof LayoutDashboard;
  /** The `status` value this item represents, for active matching. */
  status?: string;
  count?: number;
}

export function Sidebar({ counts }: { counts: NavCounts }) {
  const pathname = usePathname();
  const status = useQueryParam("status");

  const groups: Array<{ label: string; items: NavItem[] }> = [
    {
      label: "Overview",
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
          status: "DETECTED",
          count: counts.investigations,
        },
        {
          label: "Approvals",
          href: "/cases?status=APPROVAL_PENDING",
          icon: ShieldCheck,
          status: "APPROVAL_PENDING",
          count: counts.approvals,
        },
        {
          label: "Verification",
          href: "/cases?status=VERIFICATION_PENDING",
          icon: BadgeCheck,
          status: "VERIFICATION_PENDING",
          count: counts.verification,
        },
      ],
    },
    {
      label: "Outcomes",
      items: [
        {
          label: "Recovered",
          href: "/cases?status=RECOVERED",
          icon: Landmark,
          status: "RECOVERED",
          count: counts.recovered,
        },
      ],
    },
  ];

  const isActive = (item: NavItem): boolean => {
    if (item.status) return pathname === "/cases" && status === item.status;
    if (item.href === "/") return pathname === "/";
    // The plain queue is active only when no workflow filter is narrowing it.
    return pathname.startsWith("/cases") && !status;
  };

  return (
    <aside className="sticky top-0 hidden h-screen w-[236px] shrink-0 flex-col border-r border-border bg-sidebar lg:flex">
      <div className="flex h-16 items-center gap-2.5 px-5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand text-brand-foreground">
          <Landmark className="size-[17px]" aria-hidden />
        </span>
        <div className="min-w-0 leading-tight">
          <div className="truncate text-[13.5px] font-semibold tracking-tight">
            TDS Recovery
          </div>
          <div className="truncate text-[10.5px] text-muted-foreground">
            {APP.entity.name}
          </div>
        </div>
      </div>

      <nav aria-label="Primary" className="flex-1 overflow-y-auto px-3 py-2">
        {groups.map((group) => (
          <div key={group.label} className="mb-5 last:mb-0">
            <div className="px-2 pb-1.5 text-[10px] font-semibold tracking-[0.09em] text-muted-foreground/60 uppercase">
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
                        "flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[12.5px] transition-colors duration-150",
                        "focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
                        active
                          ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                          : "text-muted-foreground hover:bg-secondary/70 hover:text-foreground",
                      )}
                    >
                      <Icon className="size-[15px] shrink-0" aria-hidden />
                      <span className="truncate">{item.label}</span>
                      {typeof item.count === "number" && item.count > 0 ? (
                        <span
                          className={cn(
                            "ml-auto shrink-0 rounded-md px-1.5 py-px text-[10.5px] font-medium tabular-nums",
                            active
                              ? "bg-brand/12 text-brand"
                              : "bg-secondary text-muted-foreground",
                          )}
                        >
                          {item.count.toLocaleString("en-IN")}
                        </span>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* No pages behind these, so they are labelled rather than linked. */}
      <div className="px-3 pb-3">
        <ul className="space-y-0.5 border-t border-border pt-2">
          {[
            { label: "Settings", icon: Settings },
            { label: "Help", icon: CircleHelp },
          ].map((item) => (
            <li key={item.label}>
              <span
                aria-disabled="true"
                className="flex cursor-not-allowed items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-[12.5px] text-muted-foreground/40"
              >
                <item.icon className="size-[15px] shrink-0" aria-hidden />
                {item.label}
              </span>
            </li>
          ))}
        </ul>
        <div className="px-2.5 pt-2 text-[10px] leading-relaxed text-muted-foreground/55">
          <span className="font-mono">{APP.entity.pan}</span>
          <br />
          FY {APP.entity.financialYear} · v{APP.version}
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
              "inline-flex items-center border-b-2 px-2 py-2.5 text-[12.5px] transition-colors",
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
