"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import type { ReviewItem, RunDetail, ReviewsQuery } from "@omega/contracts";
import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, ExpandIcon, FilterIcon } from "lucide-react";
import { fetchReviews, fetchRun } from "@/lib/client-api";
import { SidebarToggles } from "@/components/app-shell";
import { markInboxSeen } from "@/lib/use-review-unread";
import { usePagedList } from "@/lib/use-paged-list";
import { RunInspector } from "@/components/run-inspector";
import {
  ReviewComposer,
  initialReviewDraft,
  type ReviewDraft,
} from "@/components/review-composer";
import { ReviewQueue } from "@/components/review-queue";
import { SearchInput } from "@/components/search-input";
import { StatusBadge } from "@/components/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatRelativeTime } from "@/lib/workflow-format";

const PAGE_SIZE = 25;
const DESKTOP_QUERY = "(min-width: 768px)";

const STATUS_OPTIONS: { value: "pending" | "submitted" | "skipped" | "all"; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "submitted", label: "Submitted" },
  { value: "skipped", label: "Skipped" },
  { value: "all", label: "All reviews" },
];

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

function InboxContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const runParam = searchParams.get("run");
  const statusParam = searchParams.get("status");
  const status: "pending" | "submitted" | "skipped" | "all" =
    statusParam === "submitted" || statusParam === "skipped" || statusParam === "all" ? statusParam : "pending";
  const q = searchParams.get("q") ?? "";
  const workflowFilter = searchParams.get("workflow") ?? "";
  const versionFilter = searchParams.get("version") ?? "";
  const tabParam = searchParams.get("tab");

  const [filterOpen, setFilterOpen] = useState(Boolean(workflowFilter || versionFilter));
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [commentSignal, setCommentSignal] = useState(0);
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({});
  const queueScrollRef = useRef<HTMLDivElement>(null);

  const query: Partial<ReviewsQuery> = useMemo(
    () => ({
      status: status === "all" ? undefined : status,
      q: q || undefined,
      workflow: workflowFilter || undefined,
      version: versionFilter || undefined,
    }),
    [status, q, workflowFilter, versionFilter],
  );

  const {
    items,
    nextCursor,
    loading,
    loadingMore,
    unreachable,
    reload: reloadQueue,
    loadMore,
  } = usePagedList<ReviewItem>(
    (cursor) => fetchReviews({ ...query, cursor, limit: PAGE_SIZE }),
    [status, q, workflowFilter, versionFilter],
  );

  const selectedRunId = runParam && items.some((i) => i.run.id === runParam) ? runParam : null;
  const selectedIndex = selectedRunId ? items.findIndex((i) => i.run.id === selectedRunId) : -1;
  const prevItem = selectedIndex > 0 ? items[selectedIndex - 1] : null;
  const nextItem = selectedIndex >= 0 && selectedIndex < items.length - 1 ? items[selectedIndex + 1] : null;

  const pushParams = useCallback(
    (updates: Record<string, string | null>, replace = false) => {
      const params = new URLSearchParams(searchParams.toString());
      for (const [k, v] of Object.entries(updates)) {
        if (v == null || v === "") params.delete(k);
        else params.set(k, v);
      }
      const qs = params.toString();
      const href = qs ? `${pathname}?${qs}` : pathname;
      if (replace) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    },
    [searchParams, pathname, router],
  );

  const selectRun = useCallback(
    (runId: string | null, replace = false) => {
      pushParams({ run: runId, tab: null, span: null }, replace);
    },
    [pushParams],
  );

  // Keep the selected run valid for the current queue: when a filter hides it
  // (or after a verdict moves it out of Pending), pick the first item on wide
  // screens or return to the queue on narrow ones.
  useEffect(() => {
    if (loading || unreachable) return;
    if (runParam && items.some((i) => i.run.id === runParam)) return;
    if (items.length === 0) {
      if (runParam) selectRun(null, true);
      return;
    }
    const wide = typeof window !== "undefined" && window.matchMedia(DESKTOP_QUERY).matches;
    if (wide) selectRun(items[0]!.run.id, true);
    else if (runParam) selectRun(null, true);
  }, [items, loading, unreachable, runParam, selectRun]);

  useEffect(() => {
    if (!loading && !loadingMore) markInboxSeen();
  }, [loading, loadingMore]);

  const reloadDetail = useCallback(async () => {
    if (!selectedRunId) return;
    try {
      const next = await fetchRun(selectedRunId);
      setDetail(next);
      setDetailError(next ? null : "Run not found.");
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : String(err));
    }
  }, [selectedRunId]);

  useEffect(() => {
    setDetail(null);
    setDetailError(null);
    if (!selectedRunId) return;
    let alive = true;
    setDetailLoading(true);
    fetchRun(selectedRunId)
      .then((next) => {
        if (!alive) return;
        setDetail(next);
        if (!next) setDetailError("Run not found.");
      })
      .catch((err) => {
        if (!alive) return;
        setDetailError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (alive) setDetailLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedRunId]);

  // Poll active runs so the inspector and composer follow a live execution.
  useEffect(() => {
    if (!detail) return;
    if (detail.run.status !== "running" && detail.run.status !== "queued") return;
    const timer = setInterval(() => {
      void reloadDetail();
      reloadQueue();
    }, 3000);
    return () => clearInterval(timer);
  }, [detail, reloadDetail, reloadQueue]);

  // Seed the per-run draft the first time a run is opened; keep edits across switches.
  useEffect(() => {
    if (!detail) return;
    const id = detail.run.id;
    setDrafts((prev) =>
      prev[id] ? prev : { ...prev, [id]: initialReviewDraft(detail.review, detail.criteria, detail.scores) },
    );
  }, [detail]);

  const reloadAll = useCallback(async () => {
    await Promise.all([reloadDetail(), Promise.resolve(reloadQueue())]);
  }, [reloadDetail, reloadQueue]);

  const defaultTab = useMemo(() => {
    const s = detail?.run.status;
    return s === "running" || s === "queued" || s === "failed" || s === "aborted" ? "trace" : "output";
  }, [detail?.run.status]);
  const resolvedTab = tabParam ?? defaultTab;

  // Keyboard shortcuts (disabled while typing): J/K move, T switches output/trace,
  // C starts a comment, ? shows this help.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      const key = e.key;
      if (key === "?") {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      } else if (key === "j" || key === "J") {
        if (nextItem) {
          e.preventDefault();
          selectRun(nextItem.run.id);
        }
      } else if (key === "k" || key === "K") {
        if (prevItem) {
          e.preventDefault();
          selectRun(prevItem.run.id);
        }
      } else if (key === "t" || key === "T") {
        if (!selectedRunId) return;
        e.preventDefault();
        pushParams({ tab: resolvedTab === "output" ? "trace" : "output" });
      } else if (key === "c" || key === "C") {
        if (!selectedRunId) return;
        e.preventDefault();
        if (resolvedTab !== "output") pushParams({ tab: "output" });
        setCommentSignal((n) => n + 1);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [nextItem, prevItem, selectRun, pushParams, resolvedTab, selectedRunId]);

  const selectedItem = selectedRunId ? items.find((i) => i.run.id === selectedRunId) ?? null : null;
  const countLabel = loading && items.length === 0 ? "…" : `${items.length}${nextCursor ? "+" : ""}`;

  const draft = detail ? drafts[detail.run.id] ?? initialReviewDraft(detail.review, detail.criteria, detail.scores) : null;

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <div className="titlebar-drag flex h-12 shrink-0 items-center gap-2 border-b border-border px-3 sm:px-4">
        <SidebarToggles />
        <div className="flex items-baseline gap-2 leading-none">
          <h1 className="text-sm leading-none font-semibold tracking-tight">Inbox</h1>
          <span className="font-mono text-xs leading-none text-muted-foreground tabular-nums">{countLabel}</span>
        </div>
        <Select
          value={status}
          onValueChange={(v) => pushParams({ status: v === "pending" ? null : v, run: null, tab: null, span: null })}
        >
          <SelectTrigger className="h-8 w-32 text-xs" aria-label="Review status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_OPTIONS.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <SearchInput
          value={q}
          onChange={(next) => pushParams({ q: next || null, run: null, tab: null, span: null })}
          placeholder="Search reviews…"
          label="Search reviews"
        />
        <Button
          variant={filterOpen || workflowFilter || versionFilter ? "default" : "outline"}
          size="icon"
          className="h-8 w-8"
          aria-expanded={filterOpen}
          aria-label="Filter"
          title="Filter"
          onClick={() => setFilterOpen((v) => !v)}
        >
          <FilterIcon />
        </Button>
      </div>

      {filterOpen ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <Input
            className="h-8 w-48 text-xs"
            placeholder="Workflow name"
            aria-label="Filter by workflow"
            defaultValue={workflowFilter}
            onKeyDown={(e) => {
              if (e.key === "Enter") pushParams({ workflow: e.currentTarget.value.trim() || null, run: null });
            }}
            onBlur={(e) => {
              const v = e.currentTarget.value.trim() || null;
              if (v !== (workflowFilter || null)) pushParams({ workflow: v, run: null });
            }}
          />
          <Input
            className="h-8 w-32 font-mono text-xs"
            placeholder="Version SHA"
            aria-label="Filter by version"
            defaultValue={versionFilter}
            onKeyDown={(e) => {
              if (e.key === "Enter") pushParams({ version: e.currentTarget.value.trim() || null, run: null });
            }}
            onBlur={(e) => {
              const v = e.currentTarget.value.trim() || null;
              if (v !== (versionFilter || null)) pushParams({ version: v, run: null });
            }}
          />
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        <aside
          className={`w-full shrink-0 flex-col border-r border-border md:flex md:w-72 ${
            selectedItem ? "hidden" : "flex"
          }`}
          aria-label="Review queue"
        >
          <ReviewQueue
            items={items}
            selectedRunId={selectedRunId}
            onSelect={(id) => selectRun(id)}
            loading={loading}
            unreachable={unreachable}
            emptyMessage={
              q || workflowFilter || versionFilter
                ? "No reviews match these filters."
                : status === "pending"
                  ? "Nothing pending — run some workflows with evals."
                  : "No reviews yet."
            }
            nextCursor={nextCursor}
            loadingMore={loadingMore}
            onLoadMore={loadMore}
            scrollRef={queueScrollRef}
          />
        </aside>

        <section
          className={`min-w-0 flex-1 flex-col ${selectedItem ? "flex" : "hidden md:flex"}`}
          aria-label="Selected review"
        >
          {!selectedItem ? (
            <div className="flex flex-1 items-center justify-center px-6">
              <p className="text-sm text-muted-foreground">Select a review from the queue.</p>
            </div>
          ) : (
            <>
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 md:hidden"
                  onClick={() => selectRun(null)}
                  aria-label="Back to queue"
                >
                  <ArrowLeftIcon />
                  Queue
                </Button>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-semibold">
                    {selectedItem.run.workflowName ?? "Thread run"}
                    {selectedItem.run.evalCase ? ` · ${selectedItem.run.evalCase}` : ""}
                  </span>
                  <span
                    className="shrink-0 font-mono text-[10px] text-muted-foreground"
                    title={selectedItem.run.createdAt}
                  >
                    {formatRelativeTime(selectedItem.run.createdAt)}
                  </span>
                  <StatusBadge status={selectedItem.run.status} />
                  {selectedItem.review.verdict ? (
                    <Badge
                      variant={
                        selectedItem.review.verdict === "accept"
                          ? "success"
                          : selectedItem.review.verdict === "reject"
                            ? "destructive"
                            : "warning"
                      }
                    >
                      {selectedItem.review.verdict}
                    </Badge>
                  ) : null}
                  <Button
                    asChild
                    variant="outline"
                    size="icon"
                    className="h-7 w-7 shrink-0"
                    title="Open run page"
                    aria-label="Open run page"
                  >
                    <Link href={`/run?id=${encodeURIComponent(selectedItem.run.id)}`}>
                      <ExpandIcon />
                    </Link>
                  </Button>
                </div>
                <div className="ml-auto flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    disabled={!prevItem}
                    onClick={() => prevItem && selectRun(prevItem.run.id)}
                    title="Previous review (K)"
                    aria-label="Previous review"
                  >
                    <ChevronLeftIcon />
                  </Button>
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8"
                    disabled={!nextItem}
                    onClick={() => nextItem && selectRun(nextItem.run.id)}
                    title="Next review (J)"
                    aria-label="Next review"
                  >
                    <ChevronRightIcon />
                  </Button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" data-testid="review-evidence-scroll">
                {detailError ? (
                  <p className="text-sm text-destructive">{detailError}</p>
                ) : detailLoading && !detail ? (
                  <p className="text-sm text-muted-foreground">Loading…</p>
                ) : detail && detail.run.id === selectedItem.run.id ? (
                  <RunInspector
                    detail={detail}
                    onChanged={reloadAll}
                    openCommentSignal={commentSignal}
                    concealAutomatedScores
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">Loading…</p>
                )}
              </div>

              {detail && detail.run.id === selectedItem.run.id && draft ? (
                <div className="max-h-[45%] shrink-0 overflow-y-auto border-t border-border bg-card px-4 pt-3 pb-5">
                  <ReviewComposer
                    runId={detail.run.id}
                    review={detail.review}
                    criteria={detail.criteria}
                    scores={detail.scores}
                    draft={draft}
                    onDraftChange={(next) =>
                      setDrafts((prev) => ({ ...prev, [detail.run.id]: next }))
                    }
                    onChanged={reloadAll}
                    onSaved={() => {
                      if (nextItem) selectRun(nextItem.run.id);
                    }}
                    allowSkip
                  />
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>

      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Keyboard shortcuts</DialogTitle>
            <DialogDescription>Disabled while typing in a field.</DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="font-mono">J / K</dt>
            <dd>Next / previous review</dd>
            <dt className="font-mono">T</dt>
            <dd>Switch between output and trace</dd>
            <dt className="font-mono">C</dt>
            <dd>Start a comment on the selected run</dd>
            <dt className="font-mono">?</dt>
            <dd>Show shortcuts</dd>
          </dl>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function InboxPage() {
  return (
    <Suspense fallback={null}>
      <InboxContent />
    </Suspense>
  );
}
