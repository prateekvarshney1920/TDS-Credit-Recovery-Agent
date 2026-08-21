import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Amount } from "@/components/metric";
import { Chip } from "@/components/ui/chip";
import { PanelState } from "@/components/ui/panel";
import { cn } from "@/lib/utils";
import type { QueueRow } from "@/db/views";
import {
  actionLabel,
  priorityBand,
  rootCauseLabel,
  statusMeta,
} from "@/lib/labels";

/**
 * The case table, shared by the dashboard's top-opportunities panel and the
 * recovery queue.
 *
 * Density over decoration: 34px rows, one accent, and high priority marked by a
 * left rule rather than a coloured row — a table of red rows tells an operator
 * nothing.
 */
export function CaseTable({
  rows,
  showNextAction = true,
  emptyTitle = "No cases match these filters",
  emptyDetail,
}: {
  rows: QueueRow[];
  showNextAction?: boolean;
  emptyTitle?: string;
  emptyDetail?: string;
}) {
  if (rows.length === 0) {
    return <PanelState title={emptyTitle} detail={emptyDetail} />;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[900px] border-collapse text-[12.5px]">
        <thead>
          <tr className="border-b bg-muted/30 text-[11px] tracking-wide text-muted-foreground uppercase">
            <Th className="pl-4">Case</Th>
            <Th>Deductor</Th>
            <Th>Root cause</Th>
            <Th align="right">Potential recovery</Th>
            <Th align="right">Recovery prob.</Th>
            <Th align="right">Priority</Th>
            <Th>Status</Th>
            {showNextAction ? <Th>Next action</Th> : null}
            <Th className="pr-4" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const status = statusMeta(row.status);
            const band = priorityBand(row.priorityScore);
            const high = band.label === "High";
            const recovered = row.status === "RECOVERED";

            return (
              <tr
                key={row.id}
                className="group border-b last:border-0 hover:bg-muted/40"
              >
                <Td className="pl-4">
                  <Link
                    href={`/cases/${row.id}`}
                    className="flex items-center gap-2 font-mono text-[11.5px] hover:underline"
                  >
                    <span
                      className={cn(
                        "h-4 w-0.5 shrink-0 rounded-full",
                        high ? "bg-destructive" : "bg-transparent",
                      )}
                      aria-hidden
                    />
                    {shortId(row.id)}
                  </Link>
                </Td>
                <Td>
                  <div className="max-w-[220px] truncate" title={row.deductorName}>
                    {row.deductorName}
                  </div>
                </Td>
                <Td className="text-muted-foreground">{rootCauseLabel(row.rootCause)}</Td>
                <Td align="right">
                  {recovered ? (
                    <span className="inline-flex items-baseline gap-1.5">
                      <Amount
                        value={row.recoveredAmount}
                        className="font-medium text-emerald-700 dark:text-emerald-400"
                      />
                      <span className="text-[10.5px] text-muted-foreground">recovered</span>
                    </span>
                  ) : (
                    <Amount value={row.potentialRecovery} dashIfZero className="font-medium" />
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
                    <div className="max-w-[220px] truncate" title={actionLabel(row.recommendedAction)}>
                      {actionLabel(row.recommendedAction)}
                    </div>
                  </Td>
                ) : null}
                <Td className="pr-4" align="right">
                  <Link
                    href={`/cases/${row.id}`}
                    aria-label={`Open case ${row.id}`}
                    className="inline-flex text-muted-foreground/60 transition-colors group-hover:text-foreground"
                  >
                    <ChevronRight className="size-3.5" aria-hidden />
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

/** `case_<16 hex>_000123` is unreadable in a table; the sequence is what identifies it. */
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
        "px-2.5 py-2 font-medium",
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
        "px-2.5 py-2 align-middle",
        align === "right" ? "text-right" : "text-left",
        className,
      )}
    >
      {children}
    </td>
  );
}
