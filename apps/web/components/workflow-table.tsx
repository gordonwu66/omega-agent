"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { WorkflowListSort, WorkflowSummary } from "@omega/contracts";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { StatusBadge } from "@/components/status-badge";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatRelativeTime } from "@/lib/workflow-format";

export type WorkflowColumnId = WorkflowListSort;
export type WorkflowSortDir = "asc" | "desc";

export const WORKFLOW_COLUMNS: { id: WorkflowColumnId; label: string; required?: boolean }[] = [
  { id: "name", label: "Name", required: true },
  { id: "lastStatus", label: "Last status" },
  { id: "lastRun", label: "Last run" },
  { id: "runs", label: "Runs" },
  { id: "latestSha", label: "Latest SHA" },
];

export function workflowLabel(w: Pick<WorkflowSummary, "name" | "title">): string {
  return w.title?.trim() || w.name;
}

export function WorkflowTable({
  workflows,
  hiddenColumns,
  sort,
  dir,
  onSort,
  loading,
  unreachable,
  emptyMessage,
}: {
  workflows: WorkflowSummary[];
  hiddenColumns: readonly WorkflowColumnId[];
  sort: WorkflowListSort;
  dir: WorkflowSortDir;
  onSort: (sort: WorkflowListSort) => void;
  loading: boolean;
  unreachable: boolean;
  emptyMessage: string;
}) {
  const router = useRouter();
  const hidden = new Set(hiddenColumns);
  const columns = WORKFLOW_COLUMNS.filter((c) => c.required || !hidden.has(c.id));

  function openRow(w: WorkflowSummary) {
    router.push(`/workflow?name=${encodeURIComponent(w.name)}`);
  }

  return (
    <div className="overflow-auto" style={{ maxHeight: "calc(100dvh - 15rem)" }} data-testid="workflow-table-scroll">
      <table className="w-full caption-bottom text-sm">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            {columns.map((c) => {
              const active = sort === c.id;
              return (
                <TableHead
                  key={c.id}
                  className="sticky top-0 z-10 bg-card"
                  aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
                >
                  <button
                    type="button"
                    onClick={() => onSort(c.id)}
                    className="inline-flex items-center gap-1 uppercase tracking-wide transition-colors hover:text-foreground"
                    title={`Sort by ${c.label}`}
                  >
                    {c.label}
                    {active ? (
                      dir === "asc" ? (
                        <ChevronUpIcon className="size-3" />
                      ) : (
                        <ChevronDownIcon className="size-3" />
                      )
                    ) : null}
                  </button>
                </TableHead>
              );
            })}
          </TableRow>
        </TableHeader>
        <TableBody>
          {unreachable ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columns.length} className="py-6 text-sm text-destructive">
                Could not reach the Omega server.
              </TableCell>
            </TableRow>
          ) : loading && workflows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columns.length} className="py-6 text-sm text-muted-foreground">
                loading…
              </TableCell>
            </TableRow>
          ) : workflows.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={columns.length} className="py-6 text-sm text-muted-foreground">
                {emptyMessage}
              </TableCell>
            </TableRow>
          ) : (
            workflows.map((w) => {
              return (
                <TableRow key={w.id} className="cursor-pointer" onClick={() => openRow(w)}>
                  {columns.map((c) => {
                    switch (c.id) {
                      case "name":
                        return (
                          <TableCell key={c.id} className="max-w-0">
                            <Link
                              href={`/workflow?name=${encodeURIComponent(w.name)}`}
                              className="block truncate font-medium hover:underline"
                              title={w.name}
                              onClick={(e) => e.stopPropagation()}
                            >
                              {workflowLabel(w)}
                            </Link>
                          </TableCell>
                        );
                      case "lastStatus":
                        return (
                          <TableCell key={c.id}>
                            {w.lastRunStatus ? (
                              <StatusBadge status={w.lastRunStatus} />
                            ) : (
                              <span className="text-xs text-muted-foreground">Never run</span>
                            )}
                          </TableCell>
                        );
                      case "lastRun":
                        return (
                          <TableCell key={c.id} className="text-xs tabular-nums" title={w.lastRunAt ?? undefined}>
                            {w.lastRunAt ? (
                              formatRelativeTime(w.lastRunAt)
                            ) : (
                              <span className="text-muted-foreground">–</span>
                            )}
                          </TableCell>
                        );
                      case "runs":
                        return (
                          <TableCell key={c.id} className="text-xs tabular-nums">
                            {w.runCount}
                          </TableCell>
                        );
                      case "latestSha":
                        return (
                          <TableCell key={c.id} className="font-mono text-xs">
                            {w.latestVersion ? (
                              w.latestVersion.slice(0, 7)
                            ) : (
                              <span className="text-muted-foreground">–</span>
                            )}
                          </TableCell>
                        );
                    }
                  })}
                </TableRow>
              );
            })
          )}
        </TableBody>
      </table>
    </div>
  );
}
