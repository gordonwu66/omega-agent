"use client";

import type { RefObject } from "react";
import type { ReviewItem } from "@omega/contracts";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatRelativeTime } from "@/lib/workflow-format";

/**
 * ReviewQueue (WORKFLOW_UI.md — Inbox): the left-hand queue grouped by day.
 * Selection, position, and scroll are owned by the page; the list stays mounted
 * on narrow screens (hidden with CSS) so returning restores the row and scroll.
 */

function dayBucket(iso: string): "Today" | "Yesterday" | "Earlier" {
  const d = new Date(iso);
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const t = d.getTime();
  if (t >= startOfToday) return "Today";
  if (t >= startOfToday - 86_400_000) return "Yesterday";
  return "Earlier";
}

/** One-line gist shown under the case name: run error, else the review summary. */
function rowHeadline(run: { status: string; error: string | null }, summary: string | null): string | null {
  const raw =
    (run.status === "failed" || run.status === "aborted") && run.error
      ? run.error
      : summary;
  const line = raw?.split("\n").find((l) => l.trim().length > 0)?.trim();
  if (!line) return null;
  return line.length > 72 ? `${line.slice(0, 71)}…` : line;
}

export function ReviewQueue({
  items,
  selectedRunId,
  onSelect,
  loading,
  unreachable,
  emptyMessage,
  nextCursor,
  loadingMore,
  onLoadMore,
  scrollRef,
  className,
}: {
  items: ReviewItem[];
  selectedRunId: string | null;
  onSelect: (runId: string) => void;
  loading: boolean;
  unreachable: boolean;
  emptyMessage: string;
  nextCursor?: string | null;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  scrollRef?: RefObject<HTMLDivElement | null>;
  className?: string;
}) {
  const groups: { label: string; items: ReviewItem[] }[] = [];
  for (const item of items) {
    const label = dayBucket(item.run.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }

  return (
    <div ref={scrollRef} className={cn("min-h-0 flex-1 overflow-y-auto", className)} data-testid="review-queue-scroll">
      {unreachable ? (
        <p className="px-3 py-4 text-sm text-destructive">Could not reach the Omega server.</p>
      ) : loading && items.length === 0 ? (
        <p className="px-3 py-4 text-sm text-muted-foreground">loading…</p>
      ) : items.length === 0 ? (
        <p className="px-3 py-4 text-sm text-muted-foreground">{emptyMessage}</p>
      ) : (
        <div role="listbox" aria-label="Review queue">
          {groups.map((g) => (
            <div key={g.label}>
              <div className="sticky top-0 z-10 bg-background/95 px-3 py-1.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground backdrop-blur">
                {g.label}
              </div>
              {g.items.map(({ run, review }) => {
                const selected = run.id === selectedRunId;
                const headline = rowHeadline(run, review.summary);
                return (
                  <button
                    key={run.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => onSelect(run.id)}
                    className={cn(
                      "flex w-full flex-col gap-0.5 border-l-2 border-l-transparent px-3 py-2 text-left transition-colors",
                      selected ? "border-l-primary bg-accent/70" : "hover:bg-muted/50",
                    )}
                  >
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-medium">{run.workflowName ?? "Thread run"}</span>
                      <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground" title={run.createdAt}>
                        {formatRelativeTime(run.createdAt)}
                      </span>
                    </span>
                    <span className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                      {run.evalCase ? (
                        <span className="font-mono">{run.evalCase}</span>
                      ) : (
                        <span className="font-mono">{run.id.slice(0, 8)}</span>
                      )}
                      {review.verdict ? (
                        <span className="rounded-full border border-border px-1.5 text-[10px]">{review.verdict}</span>
                      ) : review.status === "skipped" ? (
                        <span className="rounded-full border border-border px-1.5 text-[10px]">skipped</span>
                      ) : null}
                    </span>
                    {headline ? <span className="truncate text-xs text-muted-foreground">{headline}</span> : null}
                  </button>
                );
              })}
            </div>
          ))}
          {nextCursor && onLoadMore ? (
            <div className="px-3 py-3">
              <Button variant="outline" size="sm" className="w-full" onClick={onLoadMore} disabled={loadingMore}>
                {loadingMore ? "Loading…" : "Load more"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
