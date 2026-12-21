"use client";

import Link from "next/link";
import { ChevronRightIcon, FolderIcon } from "lucide-react";
import type { ThreadFacets, ThreadKindFilter, ThreadListItem } from "@omega/contracts";
import { AgentMark, agentNames } from "@/components/agent-identity";
import { folderLabel, shortenFolder } from "@/components/folder-picker";
import { DeleteThreadButton } from "@/components/delete-thread-button";
import { SearchInput } from "@/components/search-input";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

const chip = (active: boolean) =>
  cn(
    "inline-flex items-center gap-1.5 rounded-sm border px-2.5 py-1 font-mono text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
    active
      ? "border-foreground bg-[#161616] text-foreground"
      : "border-border text-muted-foreground hover:bg-[#121212] hover:text-foreground",
  );

/** Full thread list with server-side workspace/kind/search filters and cursor paging. */
export function AllThreads({
  items,
  facets,
  workspace,
  kind,
  q,
  loading,
  unreachable,
  onWorkspaceChange,
  onKindChange,
  onSearchChange,
  nextCursor,
  loadingMore,
  onLoadMore,
}: {
  items: ThreadListItem[];
  facets: ThreadFacets | null;
  workspace: string;
  kind: ThreadKindFilter;
  q: string;
  loading: boolean;
  unreachable: boolean;
  onWorkspaceChange: (workspace: string) => void;
  onKindChange: (kind: ThreadKindFilter) => void;
  onSearchChange: (q: string) => void;
  nextCursor: string | null;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  const workspaces = [
    ...(facets?.folders ?? []).map((f) => ({
      key: f.folder,
      label: folderLabel(f.folder),
      title: shortenFolder(f.folder),
    })),
    ...(facets && facets.defaultCount > 0
      ? [{ key: "default", label: "Default workspace", title: undefined }]
      : []),
  ];
  const total =
    workspace === "all"
      ? (facets?.total ?? items.length)
      : workspace === "default"
        ? (facets?.defaultCount ?? items.length)
        : (facets?.folders.find((f) => f.folder === workspace)?.count ?? items.length);

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
            All threads · {nextCursor ? `${total}+` : total}
          </CardTitle>
          <SearchInput value={q} onChange={onSearchChange} placeholder="Search threads…" label="Search threads" />
        </div>
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="w-16 shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              Workspace
            </span>
            <button type="button" className={chip(workspace === "all")} onClick={() => onWorkspaceChange("all")}>
              All
            </button>
            {workspaces.map((w) => (
              <button
                key={w.key}
                type="button"
                title={w.title}
                className={chip(workspace === w.key)}
                onClick={() => onWorkspaceChange(w.key)}
              >
                <FolderIcon className="size-3 shrink-0" />
                {w.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="w-16 shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
              Kind
            </span>
            {(["all", "chat", "meta"] as const).map((k) => (
              <button key={k} type="button" className={chip(kind === k)} onClick={() => onKindChange(k)}>
                {k === "all" ? "All" : k === "meta" ? agentNames.meta : "Chats"}
              </button>
            ))}
          </div>
        </div>
      </CardHeader>
      <CardContent>
        {unreachable ? (
          <p className="text-sm text-destructive">Could not reach the Omega server.</p>
        ) : loading && items.length === 0 ? (
          <p className="text-sm text-muted-foreground">loading…</p>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">No threads match these filters.</p>
        ) : (
          <div className="flex flex-col divide-y divide-border/60">
            {items.map((t) => {
              const agent = t.kind === "meta" ? "meta" : t.runtime;
              return (
                <div key={t.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <AgentMark agent={agent} />
                    <div className="flex min-w-0 flex-col gap-1">
                      <Link
                        href={`/thread?id=${t.id}`}
                        className="truncate text-sm font-medium hover:underline"
                      >
                        {t.title}
                      </Link>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        <Badge variant="outline">{agentNames[agent]}</Badge>
                        <span className="inline-flex items-center gap-1" title={t.folder ? shortenFolder(t.folder) : undefined}>
                          <FolderIcon className="size-3 shrink-0" />
                          {t.folder ? folderLabel(t.folder) : "Default workspace"}
                        </span>
                        <span>
                          {t.runCount} run{t.runCount === 1 ? "" : "s"}
                          {t.totalCostUsd != null ? ` · $${t.totalCostUsd.toFixed(4)}` : ""}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusBadge status={t.lastRunStatus} />
                    <DeleteThreadButton id={t.id} title={t.title} />
                    <Link
                      href={`/thread?id=${t.id}`}
                      className="text-muted-foreground transition-colors hover:text-foreground"
                      aria-label="Open thread"
                    >
                      <ChevronRightIcon className="size-4" />
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {nextCursor ? (
          <div className="mt-4 flex justify-center">
            <Button variant="outline" size="sm" onClick={onLoadMore} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Load more"}
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
