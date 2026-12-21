"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Run, RunDetail, RunEvent, Span } from "@omega/contracts";
import { MoreHorizontalIcon, PlayIcon } from "lucide-react";
import { SERVER_URL, fetchWorkflowDetail } from "@/lib/client-api";
import { fmtTokens } from "@/components/chat-parts";
import { CommentComposer, CommentItem } from "@/components/comments";
import { ReviewPanel } from "@/components/review-panel";
import { RunTranscript, SpanTrace } from "@/components/run-chat";
import { StatusBadge } from "@/components/status-badge";
import { WorkflowRunSheet, type WorkflowRunTarget } from "@/components/workflow-run-sheet";
import { ValuePreview, ValueViewer, rawValueText } from "@/components/value-viewer";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { costDisplay, formatDuration } from "@/lib/workflow-format";

/**
 * RunInspector (WORKFLOW_UI.md — Run inspector): the shared run header,
 * selected tab, and selected span used by the run page and Inbox. Leads with
 * the result for completed runs, the live trace for active runs, and the
 * failing span for failed runs. Execution status, automated evaluation, and
 * human verdict stay separate fields.
 */

export const INSPECTOR_TABS = ["output", "trace", "scores", "events"] as const;
export type InspectorTab = (typeof INSPECTOR_TABS)[number];

const TAB_LABELS: Record<InspectorTab, string> = {
  output: "Output",
  trace: "Trace",
  scores: "Scores",
  events: "Events",
};

function isInspectorTab(value: string | null): value is InspectorTab {
  return value != null && (INSPECTOR_TABS as readonly string[]).includes(value);
}

function isActiveStatus(status: Run["status"]): boolean {
  return status === "running" || status === "queued";
}

function isFailedStatus(status: Run["status"]): boolean {
  return status === "failed" || status === "aborted";
}

function findFailingSpanId(spans: Span[], events: RunEvent[]): string | null {
  const walk = (list: Span[]): string | null => {
    for (const span of list) {
      if (span.status === "failed" || span.error) return span.callId;
      const nested = walk(span.children ?? []);
      if (nested) return nested;
    }
    return null;
  };
  const fromSpans = walk(spans);
  if (fromSpans) return fromSpans;
  for (const event of events) {
    if (event.type === "span.ended" && event.status === "failed" && event.callId) return event.callId;
  }
  return null;
}

function summarizeEvent(e: RunEvent): string {
  switch (e.type) {
    case "message.delta":
      return e.text.slice(0, 100);
    case "tool.call":
      return `${e.tool} ${JSON.stringify(e.input).slice(0, 80)}`;
    case "tool.result":
      return `${e.tool} ${String(typeof e.output === "string" ? e.output : JSON.stringify(e.output)).slice(0, 80)}`;
    case "run.usage":
      return `${e.model ?? "?"} in=${e.inputTokens} out=${e.outputTokens} cost=${e.costUsd ?? "?"}`;
    case "span.started":
      return `${e.label ?? e.kind} (${e.runtime ?? "group"})`;
    case "span.ended":
      return `${e.status} ${costDisplay(e.costUsd, e.costSource).text}`;
    case "score":
      return `${e.source}=${e.value}`;
    case "log":
      return e.message.slice(0, 100);
    default:
      return "";
  }
}

function SignalField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">{label}</span>
      <div className="min-w-0 text-sm">{children}</div>
    </div>
  );
}

interface MenuItem {
  label: string;
  href?: string;
  external?: boolean;
  onClick?: () => void;
}

function MoreMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const itemClass =
    "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-accent";

  return (
    <div className="relative">
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More actions"
        title="More actions"
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontalIcon />
      </Button>
      {open ? (
        <>
          <button
            type="button"
            aria-label="Close menu"
            tabIndex={-1}
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div
            role="menu"
            className="absolute right-0 top-full z-50 mt-1 flex min-w-48 flex-col rounded-lg border border-border bg-popover p-1 shadow-md"
          >
            {items.map((item) =>
              item.href ? (
                item.external ? (
                  <a
                    key={item.label}
                    role="menuitem"
                    href={item.href}
                    target="_blank"
                    rel="noreferrer"
                    className={itemClass}
                    onClick={() => setOpen(false)}
                  >
                    {item.label}
                  </a>
                ) : (
                  <Link
                    key={item.label}
                    role="menuitem"
                    href={item.href}
                    className={itemClass}
                    onClick={() => setOpen(false)}
                  >
                    {item.label}
                  </Link>
                )
              ) : (
                <button
                  key={item.label}
                  type="button"
                  role="menuitem"
                  className={itemClass}
                  onClick={() => {
                    item.onClick?.();
                    setOpen(false);
                  }}
                >
                  {item.label}
                </button>
              ),
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

export type RunUsage = Pick<
  Run,
  "inputTokens" | "outputTokens" | "cacheReadTokens" | "costUsd" | "costSource"
>;

export interface RunInspectorProps {
  detail: RunDetail;
  /** Reload the run detail after comments, reviews, or scores change. */
  onChanged: () => void | Promise<void>;
  /** Turn-level usage for thread runs (from the thread detail), when available. */
  usageRun?: RunUsage | null;
  className?: string;
  /** Increment to open the run-level comment composer (keyboard shortcut `C`). */
  openCommentSignal?: number;
  /**
   * Independent review (Inbox): keep automated scores behind the Scores tab
   * until the reviewer opens it.
   */
  concealAutomatedScores?: boolean;
}

export function RunInspector({
  detail,
  onChanged,
  usageRun,
  className,
  openCommentSignal,
  concealAutomatedScores,
}: RunInspectorProps) {
  const { run, spans, events, scores, review, comments, criteria } = detail;
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [scoresRevealed, setScoresRevealed] = useState(false);
  useEffect(() => {
    setScoresRevealed(false);
  }, [run.id]);

  const [rerunOpen, setRerunOpen] = useState(false);
  const [rerunTarget, setRerunTarget] = useState<WorkflowRunTarget | null>(null);
  const [rerunRevisions, setRerunRevisions] = useState<
    { sha: string; shortSha: string; message: string; committedAt: string }[] | undefined
  >(undefined);
  const [rerunLoading, setRerunLoading] = useState(false);
  const [rerunError, setRerunError] = useState<string | null>(null);

  async function openRerun() {
    if (!run.workflowName) return;
    setRerunError(null);
    if (rerunTarget?.name === run.workflowName) {
      setRerunOpen(true);
      return;
    }
    setRerunLoading(true);
    try {
      const wf = await fetchWorkflowDetail(run.workflowName);
      setRerunTarget({ name: wf.name, title: wf.title, latestVersion: wf.latestVersion });
      setRerunRevisions(wf.versions);
      setRerunOpen(true);
    } catch (err) {
      setRerunError(err instanceof Error ? err.message : String(err));
    } finally {
      setRerunLoading(false);
    }
  }

  const failingSpanId = useMemo(() => findFailingSpanId(spans, events), [spans, events]);
  const hasSpans = useMemo(() => events.some((e) => !!e.callId), [events]);
  const defaultTab: InspectorTab =
    isActiveStatus(run.status) || isFailedStatus(run.status) ? "trace" : "output";

  const tabParam = searchParams.get("tab");
  // Legacy links used ?tab=transcript; it now lives inside Trace.
  const explicitTab = isInspectorTab(tabParam) ? tabParam : tabParam === "transcript" ? "trace" : null;
  const resolvedTab: InspectorTab = explicitTab ?? defaultTab;
  const spanParam = searchParams.get("span");
  const resolvedSpan =
    spanParam ?? (resolvedTab === "trace" && isFailedStatus(run.status) ? failingSpanId : null);

  useEffect(() => {
    if (resolvedTab === "scores") setScoresRevealed(true);
  }, [resolvedTab]);
  const hideAutomatedScores = Boolean(concealAutomatedScores) && !scoresRevealed && resolvedTab !== "scores";

  // Keep the resolved tab (and the focused failing span) in the URL so refresh
  // and links land on the same evidence.
  useEffect(() => {
    const missingTab = !explicitTab;
    const missingFailedSpan =
      resolvedTab === "trace" && isFailedStatus(run.status) && !spanParam && failingSpanId != null;
    if (!missingTab && !missingFailedSpan) return;
    const params = new URLSearchParams(searchParams.toString());
    if (missingTab) params.set("tab", resolvedTab);
    if (missingFailedSpan && failingSpanId) params.set("span", failingSpanId);
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [explicitTab, resolvedTab, run.status, spanParam, failingSpanId, searchParams, pathname, router]);

  function hrefWith(updates: { tab?: InspectorTab; span?: string | null }): string {
    const params = new URLSearchParams(searchParams.toString());
    if (updates.tab) params.set("tab", updates.tab);
    if (updates.span !== undefined) {
      if (updates.span) params.set("span", updates.span);
      else params.delete("span");
    }
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  }

  function selectTab(next: InspectorTab) {
    if (next === resolvedTab) return;
    router.push(hrefWith({ tab: next }), { scroll: false });
  }

  function selectSpan(callId: string) {
    router.push(hrefWith({ tab: "trace", span: callId }), { scroll: false });
  }

  const runComments = comments.filter((c) => !c.callId);
  const spanCommentCounts: Record<string, number> = {};
  for (const c of comments) {
    if (c.callId) spanCommentCounts[c.callId] = (spanCommentCounts[c.callId] ?? 0) + 1;
  }
  const commentsSlot = (callId: string, label: string | null) => (
    <div className="flex flex-col gap-1.5 py-1">
      {comments
        .filter((c) => c.callId === callId)
        .map((c) => (
          <CommentItem key={c.id} comment={c} onChanged={onChanged} />
        ))}
      <div>
        <CommentComposer runId={run.id} callId={callId} spanLabel={label} onChanged={onChanged} />
      </div>
    </div>
  );

  const usage = {
    inputTokens: usageRun?.inputTokens ?? run.inputTokens,
    outputTokens: usageRun?.outputTokens ?? run.outputTokens,
    cacheReadTokens: usageRun?.cacheReadTokens ?? run.cacheReadTokens,
    costUsd: usageRun?.costUsd ?? run.costUsd,
    costSource: usageRun?.costSource ?? run.costSource,
  };
  const cost = costDisplay(usage.costUsd, usage.costSource);
  const hasTokens =
    usage.inputTokens != null || usage.outputTokens != null || usage.cacheReadTokens != null;
  const totalTokens =
    (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) + (usage.cacheReadTokens ?? 0);
  const tokenText = hasTokens ? `${fmtTokens(totalTokens)} tokens` : "–";
  const tokenTitle = hasTokens
    ? `in ${usage.inputTokens ?? "–"} · out ${usage.outputTokens ?? "–"} · cache read ${usage.cacheReadTokens ?? "–"}`
    : undefined;

  const automatedScores = scores.filter((s) => s.source === "deterministic" || s.source === "judge");
  const verdictLabel = review?.verdict
    ? review.verdict.charAt(0).toUpperCase() + review.verdict.slice(1)
    : review?.status === "pending"
      ? "Pending"
      : "–";
  const verdictVariant: "success" | "destructive" | "warning" | "outline" = review?.verdict
    ? review.verdict === "accept"
      ? "success"
      : review.verdict === "reject"
        ? "destructive"
        : "warning"
    : review?.status === "pending"
      ? "warning"
      : "outline";

  const runAgainHref = run.workflowName
    ? `/workflow?name=${encodeURIComponent(run.workflowName)}`
    : run.threadId
      ? `/thread?id=${run.threadId}`
      : null;

  const menuItems: MenuItem[] = [];
  if (run.workflowName) {
    menuItems.push({ label: "Open workflow", href: `/workflow?name=${encodeURIComponent(run.workflowName)}` });
  }
  if (run.threadId) menuItems.push({ label: "Open thread", href: `/thread?id=${run.threadId}` });
  menuItems.push({ label: "Raw events ↗", href: `${SERVER_URL}/runs/${run.id}/events`, external: true });
  menuItems.push({
    label: "Copy run ID",
    onClick: () => void navigator.clipboard?.writeText(run.id).catch(() => undefined),
  });
  if (run.result != null) {
    menuItems.push({
      label: "Copy result",
      onClick: () => void navigator.clipboard?.writeText(rawValueText(run.result)).catch(() => undefined),
    });
  }

  const inputFieldCount =
    run.input != null && typeof run.input === "object" && !Array.isArray(run.input)
      ? Object.keys(run.input as Record<string, unknown>).length
      : null;

  return (
    <div className={cn("flex w-full flex-col gap-4", className)}>
      <header className="flex flex-col gap-4">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0">
            <h1 className="truncate text-xl font-semibold tracking-tight">
              {run.workflowName ? (
                <>
                  {run.workflowName} <span className="text-muted-foreground">/</span>{" "}
                </>
              ) : (
                "Run "
              )}
              <span className="font-mono">{run.id.slice(0, 8)}</span>
            </h1>
            {run.workflowName ? (
              <p className="mt-0.5 text-xs text-muted-foreground">
                {run.workflowName}
                {run.workflowVersion ? ` @ ${run.workflowVersion.slice(0, 7)}` : ""}
              </p>
            ) : null}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {run.workflowName ? (
              <Button
                type="button"
                size="sm"
                className="gap-1"
                disabled={rerunLoading}
                onClick={() => void openRerun()}
              >
                <PlayIcon />
                {rerunLoading ? "Loading…" : "Run again"}
              </Button>
            ) : runAgainHref ? (
              <Button asChild size="sm" className="gap-1">
                <Link href={runAgainHref}>
                  <PlayIcon />
                  Run again
                </Link>
              </Button>
            ) : (
              <Button size="sm" className="gap-1" disabled title="This run has no workflow or thread to rerun">
                <PlayIcon />
                Run again
              </Button>
            )}
            <MoreMenu items={menuItems} />
          </div>
        </div>

        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border border-border bg-card px-4 py-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Status</dt>
            <dd>
              <StatusBadge status={run.status} />
            </dd>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Revision</dt>
            <dd className="truncate font-mono text-sm" title={run.workflowVersion ?? undefined}>
              {run.workflowVersion ? run.workflowVersion.slice(0, 7) : "–"}
            </dd>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Case</dt>
            <dd className="truncate text-sm" title={run.evalCase ?? undefined}>
              {run.evalCase ?? "–"}
            </dd>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Duration</dt>
            <dd className="font-mono text-sm">{formatDuration(run.startedAt, run.endedAt)}</dd>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Cost</dt>
            <dd className="flex flex-wrap items-baseline gap-1.5 font-mono text-sm" title={usage.costSource ?? undefined}>
              <span>{cost.text}</span>
              {cost.estimated ? (
                <span className="font-sans text-[10px] text-muted-foreground">estimated</span>
              ) : null}
            </dd>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Tokens</dt>
            <dd className="font-mono text-sm" title={tokenTitle}>
              {tokenText}
            </dd>
          </div>
        </dl>

        <div className="grid gap-3 rounded-xl border border-border bg-card px-4 py-3 sm:grid-cols-3">
          <SignalField label="Execution status">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={run.status} />
              <span className="font-mono text-xs text-muted-foreground">
                {formatDuration(run.startedAt, run.endedAt)}
              </span>
            </div>
          </SignalField>
          <SignalField label="Automated evaluation">
            {hideAutomatedScores ? (
              <span className="text-xs text-muted-foreground">Hidden · open Scores to view</span>
            ) : automatedScores.length ? (
              <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs">
                {automatedScores.map((s) => (
                  <span key={s.id}>
                    {s.source}
                    {s.scorer ? ` · ${s.scorer}` : ""} {s.value.toFixed(2)}
                  </span>
                ))}
              </div>
            ) : (
              <span className="text-muted-foreground">–</span>
            )}
          </SignalField>
          <SignalField label="Human verdict">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={verdictVariant}>{verdictLabel}</Badge>
              {review ? (
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                  {review.status}
                </span>
              ) : null}
            </div>
          </SignalField>
        </div>
      </header>

      {run.error ? (
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {run.error}
        </p>
      ) : null}
      {rerunError ? (
        <p className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {rerunError}
        </p>
      ) : null}

      <Tabs value={resolvedTab} onValueChange={(v) => selectTab(v as InspectorTab)}>
        <TabsList className="self-start">
          {INSPECTOR_TABS.map((id) => (
            <TabsTrigger key={id} value={id}>
              {TAB_LABELS[id]}
              {id === "events" ? ` · ${events.length}` : id === "scores" ? ` · ${scores.length}` : ""}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="output">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
            <Card className="min-w-0">
              <CardHeader className="pb-3">
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">Result</CardTitle>
              </CardHeader>
              <CardContent>
                {run.result != null ? (
                  <ValueViewer value={run.result} label="result" />
                ) : isActiveStatus(run.status) ? (
                  <p className="text-sm text-muted-foreground">Run is still {run.status}; the result appears here when it finishes.</p>
                ) : (
                  <p className="text-sm text-muted-foreground">No result recorded for this run.</p>
                )}
              </CardContent>
            </Card>

            <aside className="flex min-w-0 flex-col gap-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">Input</CardTitle>
                </CardHeader>
                <CardContent>
                  {run.input == null ? (
                    <p className="text-sm text-muted-foreground">No input</p>
                  ) : (
                    <details>
                      <summary className="cursor-pointer text-sm text-muted-foreground">
                        {inputFieldCount != null
                          ? `${inputFieldCount} field${inputFieldCount === 1 ? "" : "s"}`
                          : "raw input"}
                      </summary>
                      <div className="mt-2">
                        <ValuePreview value={run.input} />
                      </div>
                    </details>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">Evaluation</CardTitle>
                </CardHeader>
                <CardContent>
                  {hideAutomatedScores ? (
                    <p className="text-sm text-muted-foreground">
                      Automated scores are hidden for independent review.{" "}
                      <button
                        type="button"
                        className="underline underline-offset-4 hover:text-foreground"
                        onClick={() => selectTab("scores")}
                      >
                        Open Scores
                      </button>
                    </p>
                  ) : automatedScores.length ? (
                    <div className="flex flex-col divide-y divide-border/60">
                      {automatedScores.map((s) => (
                        <div key={s.id} className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
                          <div className="flex items-baseline justify-between gap-2 text-sm">
                            <span className="font-mono text-xs text-muted-foreground">
                              {s.source}
                              {s.scorer ? ` · ${s.scorer}` : ""}
                            </span>
                            <span className="font-mono text-xs font-medium">{s.value.toFixed(2)}</span>
                          </div>
                          {s.note ? (
                            <p className="text-xs text-muted-foreground">{s.note.slice(0, 160)}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">No automated scores.</p>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">Review</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-muted-foreground">Verdict</span>
                    <Badge variant={verdictVariant}>{verdictLabel}</Badge>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-muted-foreground">Status</span>
                    <span className="font-mono text-xs">{review?.status ?? "no review"}</span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="mt-1 h-7 self-start px-2 text-xs text-muted-foreground"
                    onClick={() => selectTab("scores")}
                  >
                    Open scores & review
                  </Button>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                    Comments · {runComments.length}
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-1.5">
                  {runComments.map((c) => (
                    <CommentItem
                      key={c.id}
                      comment={c}
                      onChanged={onChanged}
                      onOpenSpan={(callId) => selectSpan(callId)}
                    />
                  ))}
                  <div>
                    <CommentComposer
                      runId={run.id}
                      onChanged={onChanged}
                      placeholder="Overall feedback on this run…"
                      openSignal={openCommentSignal}
                    />
                  </div>
                </CardContent>
              </Card>
            </aside>
          </div>
        </TabsContent>

        <TabsContent value="trace">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
              <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                Trace{hasSpans ? ` · ${spans.length}` : ""}
              </CardTitle>
              {failingSpanId ? (
                <span className="font-mono text-[10px] uppercase tracking-wider text-destructive">
                  failing span: {failingSpanId}
                </span>
              ) : null}
            </CardHeader>
            <CardContent>
              {hasSpans ? (
                <SpanTrace
                  events={events}
                  commentsSlot={commentsSlot}
                  commentCounts={spanCommentCounts}
                  selectedCallId={resolvedSpan}
                  onSelectSpan={selectSpan}
                />
              ) : (
                <RunTranscript run={run} events={events} />
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="scores">
          <div className="flex flex-col gap-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  Scores · {scores.length}
                </CardTitle>
              </CardHeader>
              <CardContent>
                {scores.length ? (
                  <div className="flex flex-col divide-y divide-border/60">
                    {scores.map((s) => (
                      <div key={s.id} className="flex items-baseline justify-between gap-4 py-2 text-sm first:pt-0 last:pb-0">
                        <span className="min-w-0 font-mono text-xs text-muted-foreground">
                          {s.source}
                          {s.scorer ? ` · ${s.scorer}` : ""}
                          {s.evalCase ? ` · ${s.evalCase}` : ""}
                        </span>
                        <span className="min-w-0 text-right">
                          <span className="font-medium">{s.value.toFixed(2)}</span>
                          {s.note ? (
                            <span className="text-muted-foreground"> — {s.note.slice(0, 160)}</span>
                          ) : null}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">No scores recorded for this run.</p>
                )}
              </CardContent>
            </Card>

            {run.kind === "workflow" ? (
              <Card>
                <CardHeader className="pb-3">
                  <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                    Review · human feedback
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <ReviewPanel
                    runId={run.id}
                    review={review}
                    scores={scores}
                    criteria={criteria}
                    onChanged={onChanged}
                  />
                </CardContent>
              </Card>
            ) : null}
          </div>
        </TabsContent>

        <TabsContent value="events">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-2 pb-3">
              <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                Events · {events.length}
              </CardTitle>
              <a
                className="text-xs text-muted-foreground transition-colors hover:text-foreground"
                href={`${SERVER_URL}/runs/${run.id}/events`}
                target="_blank"
                rel="noreferrer"
              >
                raw ↗
              </a>
            </CardHeader>
            <CardContent>
              {events.length ? (
                <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs leading-relaxed">
                  {events
                    .map((e) => `${e.seq} ${e.type}${e.callId ? ` [${e.callId}]` : ""} ${summarizeEvent(e)}`)
                    .join("\n")}
                </pre>
              ) : (
                <p className="text-sm text-muted-foreground">No events recorded.</p>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <WorkflowRunSheet
        workflow={rerunTarget}
        open={rerunOpen}
        onOpenChange={setRerunOpen}
        initialInput={run.input}
        initialVersion={run.workflowVersion}
        initialRunId={run.id}
        revisions={rerunRevisions}
        variant="dialog"
      />
    </div>
  );
}
