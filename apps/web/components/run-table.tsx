"use client";

import Link from "next/link";
import type { Run } from "@omega/contracts";
import { StatusBadge } from "@/components/status-badge";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatCost, formatDuration, formatRelativeTime } from "@/lib/workflow-format";

/**
 * Shared run history table (preview pane and full workflow page).
 * Rows can be selected to inspect a run in place; the run ID links to the
 * standalone inspector in a new tab.
 */
export function RunTable({
  runs,
  emptyMessage = "No runs yet.",
  selectedId,
  onSelect,
}: {
  runs: Run[];
  emptyMessage?: string;
  selectedId?: string | null;
  onSelect?: (run: Run) => void;
}) {
  if (runs.length === 0) {
    return <p className="px-4 py-6 text-sm text-muted-foreground">{emptyMessage}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full caption-bottom text-sm">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Run</TableHead>
            <TableHead>Case</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Version</TableHead>
            <TableHead className="text-right">Duration</TableHead>
            <TableHead className="text-right">Cost</TableHead>
            <TableHead className="text-right">Started</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {runs.map((r) => {
            const selected = selectedId === r.id;
            return (
              <TableRow
                key={r.id}
                data-selected={selected ? "true" : undefined}
                aria-selected={onSelect ? selected : undefined}
                className={cn(
                  onSelect && "cursor-pointer",
                  selected && "bg-accent/70 hover:bg-accent/70",
                )}
                onClick={onSelect ? () => onSelect(r) : undefined}
              >
                <TableCell className="font-mono text-xs">
                  <Link
                    href={`/run?id=${encodeURIComponent(r.id)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline-offset-4 hover:underline"
                    title="Open run inspector in a new tab"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {r.id.slice(0, 8)}
                  </Link>
                </TableCell>
                <TableCell className="text-xs">
                  {r.evalCase ? (
                    <span className="font-mono">{r.evalCase}</span>
                  ) : (
                    <span className="text-muted-foreground">–</span>
                  )}
                </TableCell>
                <TableCell>
                  <StatusBadge status={r.status} />
                </TableCell>
                <TableCell className="font-mono text-xs">
                  {r.workflowVersion ? r.workflowVersion.slice(0, 7) : <span className="text-muted-foreground">–</span>}
                </TableCell>
                <TableCell className="text-right text-xs tabular-nums">{formatDuration(r.startedAt, r.endedAt)}</TableCell>
                <TableCell className="text-right text-xs tabular-nums">{formatCost(r.costUsd, r.costSource)}</TableCell>
                <TableCell className="text-right text-xs tabular-nums text-muted-foreground" title={r.createdAt}>
                  {formatRelativeTime(r.createdAt)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </table>
    </div>
  );
}
