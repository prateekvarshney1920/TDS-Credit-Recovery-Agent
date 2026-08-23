import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Amount } from "@/components/metric";
import { Chip } from "@/components/ui/chip";
import { PanelState } from "@/components/ui/panel";
import { cn } from "@/lib/utils";
import type { QueueRow } from "@/db/views";
import { actionLabel, priorityBand, rootCauseLabel, statusMeta } from "@/lib/labels";

/**
 * The case table, shared by the dashboard's opportunities panel and the queue.
 *
 * Enterprise density: a compact header, hairline row separators, amounts right
 * aligned in tabular figures, and one accent. High priority is marked by a left
 * rule rather than a coloured row — a table of red rows tells an operator
 * nothing.
 */
export function CaseTable({
  rows,
  showNextAction = true,
  showDeductor = true,
  highlightFirst = false,
  emptyTitle = "No recovery cases match your filters",
  emptyDetail,
}: {
  rows: QueueRow[];
  showNextAction?: boolean;
  showDeductor?: boolean;
  /** Marks the single top-ranked row, on the dashboard only. */
  highlightFirst?: boolean;
  emptyTitle?: string;
  emptyDetail?: string;
}) {
  if (rows.length === 0) {
    return <PanelState title={emptyTitle} detail={emptyDetail} />;
  }

  return (
    /*
     * `contain: paint` matters here. A wide `min-width` table inside an
     * `overflow-x: auto` box still propagates its overflow to the document in
     * Chrome, even though every ancestor clips it — giving the page a phantom
     * horizontal scrollbar over blank space. Containment stops the propagation
     * so the table scrolls in its own box and the page never scrolls sideways.
     */
    <div className="overflow-x-auto [contain:paint]">
      <table className="w-full min-w-[880px] border-collapse text-[12.5px]">
        <caption className="sr-only">
          Recovery cases, highest priority first
        </caption>
        <thead>
          <tr className="border-b border-border text-[10px] font-semibold tracking-[0.08em] text-muted-foreground/70 uppercase">
            <Th className="pl-5">Case</Th>
            {showDeductor ? <Th>Deductor</Th> : null}
            <Th>Root cause</Th>
            <Th align="right">Potential recovery</Th>
            <Th align="right">Recovery prob.</Th>
            <Th align="right">Priority</Th>
            <Th>Status</Th>
            {showNextAction ? <Th>Next action</Th> : null}
            <Th className="pr-5">
              <span className="sr-only">Open</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => {
            const status = statusMeta(row.status);
            const band = priorityBand(row.priorityScore);
            const high = band.label === "High";
            const recovered = row.status === "RECOVERED";
            const top = highlightFirst && index === 0;

            return (
              <tr
                key={row.id}
                className={cn(
                  "group border-b border-border/60 transition-colors duration-150 last:border-0",
                  top ? "bg-brand-subtle/40 hover:bg-brand-subtle/70" : "hover:bg-surface-sunken",
                )}
              >
                <Td className="pl-5">
                  <Link
                    href={`/cases/${row.id}`}
                    className="flex items-center gap-2 font-mono text-[11.5px] hover:text-brand hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  >
                    <span
                      className={cn(
                        "h-4 w-[2px] shrink-0 rounded-full",
                        high ? "bg-brand" : "bg-transparent",
                      )}
                      aria-hidden
                    />
                    {shortId(row.id)}
                  </Link>
                </Td>
                {showDeductor ? (
                  <Td>
                    <span className="block max-w-[210px] truncate" title={row.deductorName}>
                      {row.deductorName}
                    </span>
                  </Td>
                ) : null}
                <Td className="text-muted-foreground">{rootCauseLabel(row.rootCause)}</Td>
                <Td align="right">
                  {recovered ? (
                    <span className="inline-flex items-baseline gap-1.5">
                      <Amount
                        value={row.recoveredAmount}
                        className="text-[13px] font-semibold text-success"
                      />
                      <span className="text-[10px] text-muted-foreground">recovered</span>
                    </span>
                  ) : (
                    <Amount
                      value={row.potentialRecovery}
                      dashIfZero
                      className="text-[13px] font-semibold"
                    />
                  )}
                </Td>
                <Td align="right" className="text-muted-foreground">
                  {row.recoveryProbability === null
                    ? "—"
                    : `${Math.round(row.recoveryProbability * 100)}%`}
                </Td>
                <Td align="right">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="font-semibold tabular-nums">
                      {row.priorityScore ?? "—"}
                    </span>
                    <Chip tone={band.tone}>{band.label}</Chip>
                  </span>
                </Td>
                <Td>
                  <Chip tone={status.tone} dot>
                    {status.label}
                  </Chip>
                </Td>
                {showNextAction ? (
                  <Td className="text-muted-foreground">
                    <span
                      className="block max-w-[200px] truncate"
                      title={actionLabel(row.recommendedAction)}
                    >
                      {actionLabel(row.recommendedAction)}
                    </span>
                  </Td>
                ) : null}
                <Td className="pr-5" align="right">
                  <Link
                    href={`/cases/${row.id}`}
                    aria-label={`Open case ${row.id}`}
                    className="inline-flex rounded text-muted-foreground/50 transition-colors group-hover:text-brand focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
                  >
                    <ChevronRight className="size-4" aria-hidden />
                  </Link>
                </Td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** `case_<16 hex>_000123` is unreadable in a table; the sequence identifies it. */
export function shortId(id: string): string {
  const parts = id.split("_");
  return parts.length >= 3 ? `#${parts[parts.length - 1]}` : id;
}

function Th({
  align = "left",
  className,
  children,
}: {
  align?: "left" | "right";
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <th
      scope="col"
      className={cn(
        "px-3 py-3 font-semibold",
        align === "right" ? "text-right" : "text-left",
        className,
      )}
    >
      {children}
    </th>
  );
}

function Td({
  align = "left",
  className,
  children,
}: {
  align?: "left" | "right";
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <td
      className={cn(
        "px-3 py-3 align-middle",
        align === "right" ? "text-right" : "text-left",
        className,
      )}
    >
      {children}
    </td>
  );
}
