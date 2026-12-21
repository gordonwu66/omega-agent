"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CompareResult, Run, Stat, WorkflowDiskFile, WorkflowFileContent } from "@omega/contracts";
import { ChevronDownIcon, PlayIcon, RotateCwIcon } from "lucide-react";
import {
  fetchCompare,
  fetchDiff,
  fetchWorkflowDetail,
  fetchWorkflowFile,
  fetchWorkflowFiles,
  runEvals,
  type WorkflowDetailDTO,
} from "@/lib/client-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CodeBlock } from "@/components/code-block";
import { RunTable } from "@/components/run-table";
import { StatusBadge } from "@/components/status-badge";
import { WorkflowRunSheet } from "@/components/workflow-run-sheet";
import { workflowLabel } from "@/components/workflow-table";
import { cn } from "@/lib/utils";
import { formatCost } from "@/lib/workflow-format";

/**
 * Workflow detail page (WORKFLOW_UI.md — Workflow detail): breadcrumb, summary,
 * and launch controls stay in place across Runs / Versions / Files / Compare.
 * Selecting a run opens the standalone run page; Back returns to the workflows
 * list as it was left.
 */

type DetailTab = "runs" | "versions" | "files" | "compare";
const DETAIL_TABS: DetailTab[] = ["runs", "versions", "files", "compare"];

const RUN_STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "completed", label: "Completed" },
  { value: "running", label: "Running" },
  { value: "queued", label: "Queued" },
  { value: "failed", label: "Failed" },
  { value: "aborted", label: "Aborted" },
];

function fmtStat(stat: Stat | undefined): string {
  if (!stat || stat.mean == null) return "–";
  return stat.n > 1 ? `${stat.mean.toFixed(4)} ±${(stat.sd ?? 0).toFixed(4)} (n=${stat.n})` : stat.mean.toFixed(4);
}

function fmtDelta(d: number | null | undefined, unit = ""): ReactNode {
  if (d == null) return "–";
  const cls = d < 0 ? "text-success" : d > 0 ? "text-destructive" : ""; // down is good for cost/duration
  const body = unit === "$" && Math.abs(d) < 0.0001 ? d.toFixed(5) : d.toFixed(unit === "s" ? 1 : 4);
  return (
    <span className={cls}>
      {d > 0 ? "+" : ""}
      {body}
      {unit}
    </span>
  );
}

function fmtScoreDelta(d: number | null | undefined): ReactNode {
  if (d == null) return "–";
  return (
    <span className={d > 0 ? "text-success" : d < 0 ? "text-destructive" : ""}>
      {d > 0 ? "+" : ""}
      {d.toFixed(2)}
    </span>
  );
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isDetailTab(v: string | null): v is DetailTab {
  return v != null && (DETAIL_TABS as readonly string[]).includes(v);
}

interface RunSheetState {
  open: boolean;
  input?: unknown;
  version?: string | null;
  runId?: string | null;
}

export function WorkflowDetail({ name }: { name: string }) {
  const router = useRouter();

  const [detail, setDetail] = useState<WorkflowDetailDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<DetailTab>("runs");
  const [v1, setV1] = useState<string>("");
  const [v2, setV2] = useState<string>("");
  const [compare, setCompare] = useState<CompareResult | null>(null);
  const [diff, setDiff] = useState<string | null>(null);
  const [files, setFiles] = useState<WorkflowDiskFile[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>("");
  const [fileContent, setFileContent] = useState<WorkflowFileContent | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [runSearch, setRunSearch] = useState("");
  const [runStatus, setRunStatus] = useState("all");
  const [runVersion, setRunVersion] = useState("all");
  const [runCase, setRunCase] = useState("all");
  const [sheet, setSheet] = useState<RunSheetState>({ open: false });
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);

  const reload = useCallback(async () => {
    try {
      const [d, list] = await Promise.all([fetchWorkflowDetail(name), fetchWorkflowFiles(name).catch(() => null)]);
      setDetail(d);
      if (list) {
        setFiles(list.files);
        setSelectedPath((prev) => {
          if (prev && list.files.some((f) => f.path === prev)) return prev;
          return list.files.find((f) => f.path === "workflow.js")?.path ?? list.files[0]?.path ?? "";
        });
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [name]);

  const loadFile = useCallback(
    async (path: string) => {
      if (!path) {
        setFileContent(null);
        return;
      }
      try {
        setFileContent(await fetchWorkflowFile(name, path));
        setFileError(null);
      } catch (err) {
        setFileError(err instanceof Error ? err.message : String(err));
      }
    },
    [name],
  );

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), 4_000);
    return () => clearInterval(timer);
  }, [reload]);

  useEffect(() => {
    void loadFile(selectedPath);
    const timer = setInterval(() => {
      if (selectedPath) void loadFile(selectedPath);
    }, 4_000);
    return () => clearInterval(timer);
  }, [loadFile, selectedPath]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!actionsOpen) return;
    function onPointerDown(e: MouseEvent) {
      if (actionsRef.current && !actionsRef.current.contains(e.target as Node)) setActionsOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [actionsOpen]);

  const versions = detail?.versions ?? [];

  useEffect(() => {
    if (versions.length >= 2 && !v1 && !v2) {
      setV2(versions[0]!.sha.slice(0, 7));
      setV1(versions[1]!.sha.slice(0, 7));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [versions.length]);

  const filteredRuns = useMemo(() => {
    if (!detail) return [];
    const needle = runSearch.trim().toLowerCase();
    return detail.runs.filter((r) => {
      if (needle) {
        const hay = `${r.id} ${r.evalCase ?? ""} ${r.workflowVersion ?? ""} ${r.status}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      if (runStatus !== "all" && r.status !== runStatus) return false;
      if (runVersion !== "all" && !(r.workflowVersion ?? "").startsWith(runVersion)) return false;
      if (runCase !== "all" && r.evalCase !== runCase) return false;
      return true;
    });
  }, [detail, runSearch, runStatus, runVersion, runCase]);

  const runCases = useMemo(() => {
    const set = new Set<string>();
    for (const r of detail?.runs ?? []) if (r.evalCase) set.add(r.evalCase);
    return [...set].sort();
  }, [detail]);

  async function doCompare(nextV1 = v1, nextV2 = v2) {
    if (!nextV1 || !nextV2) return;
    setBusy(true);
    setError(null);
    try {
      const [c, d] = await Promise.all([fetchCompare(name, nextV1, nextV2), fetchDiff(name, nextV1, nextV2)]);
      setCompare(c);
      setDiff(d.diff);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRunEvals() {
    if (!detail) return;
    try {
      await runEvals(detail.name);
      await reload();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleCopyName() {
    if (!detail) return;
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(detail.name);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : String(err));
    }
  }

  function filterRunsByVersion(sha: string) {
    setRunVersion(sha.slice(0, 7));
    setTab("runs");
  }

  if (!detail) {
    return (
      <div className="mx-auto w-full max-w-5xl px-6 pb-12">
        {error ? <p className="text-sm text-destructive">{error}</p> : <p className="text-sm text-muted-foreground">Loading…</p>}
      </div>
    );
  }

  const label = workflowLabel(detail);
  const dirty = detail.dirty.length > 0;
  const dirtySet = new Set(detail.dirty);
  const isDirtyFile = (path: string) =>
    dirtySet.has(path) || [...dirtySet].some((d) => path.endsWith(`/${d}`) || d.endsWith(`/${path}`));

  return (
    <div className="mx-auto w-full max-w-5xl px-4 pb-8 sm:px-6">
      <nav aria-label="Breadcrumb" className="mb-3 flex items-center gap-1.5 text-sm text-muted-foreground">
        <Link href="/workflows" className="transition-colors hover:text-foreground">
          Workflows
        </Link>
        <span aria-hidden>/</span>
        <span className="truncate text-foreground">{label}</span>
      </nav>

      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight">{label}</h1>
          {detail.description ? (
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{detail.description}</p>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void reload()} disabled={busy}>
            <RotateCwIcon />
            Refresh
          </Button>
          <div ref={actionsRef} className="relative">
            <Button
              variant="outline"
              size="sm"
              aria-haspopup="menu"
              aria-expanded={actionsOpen}
              onClick={() => setActionsOpen((v) => !v)}
            >
              Actions
              <ChevronDownIcon />
            </Button>
            {actionsOpen ? (
              <div
                role="menu"
                className="absolute right-0 top-full z-40 mt-1 flex w-48 flex-col rounded-lg border border-border bg-popover p-1 text-sm shadow-md"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                  onClick={() => {
                    setActionsOpen(false);
                    void handleRunEvals();
                  }}
                >
                  Run evals
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                  onClick={() => {
                    setActionsOpen(false);
                    setTab("compare");
                  }}
                >
                  Compare versions
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent"
                  onClick={() => {
                    setActionsOpen(false);
                    void handleCopyName();
                  }}
                >
                  Copy workflow name
                </button>
              </div>
            ) : null}
          </div>
          <Button
            size="sm"
            disabled={dirty}
            title={dirty ? "Local changes block execution" : "Open the run configuration dialog"}
            onClick={() => setSheet({ open: true })}
          >
            <PlayIcon />
            Run
          </Button>
        </div>
      </div>

      {dirty ? (
        <p className="mb-3 text-xs text-destructive" role="status">
          Local changes block execution — commit or revert {detail.dirty.join(", ")} before running.
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mb-3 text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}
      {error ? <p className="mb-3 text-sm text-destructive">{error}</p> : null}

      <dl className="mb-4 grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl border border-border bg-card px-4 py-3 sm:grid-cols-4">
        <div className="min-w-0">
          <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Name</dt>
          <dd className="truncate font-mono text-sm">workflows/{detail.name}</dd>
        </div>
        <div className="min-w-0">
          <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Latest SHA</dt>
          <dd className="truncate font-mono text-sm" title={detail.latestVersion ?? undefined}>
            {detail.latestVersion?.slice(0, 7) ?? "–"}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Total runs</dt>
          <dd className="font-mono text-sm tabular-nums">{detail.runCount}</dd>
        </div>
        <div className="min-w-0">
          <dt className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Lifetime cost</dt>
          <dd className="font-mono text-sm tabular-nums">{formatCost(detail.totalCostUsd)}</dd>
        </div>
      </dl>

      <Tabs value={tab} onValueChange={(v) => setTab(v as DetailTab)}>
        <TabsList className="self-start">
          {DETAIL_TABS.map((id) => (
            <TabsTrigger key={id} value={id}>
              {id === "runs"
                ? `Runs · ${detail.runs.length}`
                : id === "versions"
                  ? `Versions · ${detail.versions.length}`
                  : id === "files"
                    ? `Files · ${files.length}`
                    : "Compare"}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="runs">
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
              <Input
                className="h-8 w-48 text-xs"
                placeholder="Search runs…"
                aria-label="Search runs"
                value={runSearch}
                onChange={(e) => setRunSearch(e.target.value)}
              />
              <Select value={runStatus} onValueChange={setRunStatus}>
                <SelectTrigger className="h-8 w-36 text-xs" aria-label="Filter by status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RUN_STATUS_OPTIONS.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={runVersion} onValueChange={setRunVersion}>
                <SelectTrigger className="h-8 w-36 text-xs" aria-label="Filter by version">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All versions</SelectItem>
                  {versions.map((v) => (
                    <SelectItem key={v.sha} value={v.shortSha}>
                      {v.shortSha}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={runCase} onValueChange={setRunCase}>
                <SelectTrigger className="h-8 w-36 text-xs" aria-label="Filter by case">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All cases</SelectItem>
                  {runCases.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {runSearch || runStatus !== "all" || runVersion !== "all" || runCase !== "all" ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={() => {
                    setRunSearch("");
                    setRunStatus("all");
                    setRunVersion("all");
                    setRunCase("all");
                  }}
                >
                  Clear filters
                </Button>
              ) : null}
            </div>
            <RunTable
              runs={filteredRuns}
              emptyMessage={detail.runs.length ? "No runs match these filters." : "No runs yet."}
              onSelect={(r) => router.push(`/run?id=${encodeURIComponent(r.id)}`)}
            />
          </Card>
        </TabsContent>

        <TabsContent value="versions">
          <Card>
            <CardContent className="p-5">
              {versions.length === 0 ? (
                <p className="text-sm text-muted-foreground">No versions.</p>
              ) : (
                <div className="flex flex-col divide-y divide-border/60">
                  {versions.map((v) => (
                    <div key={v.sha} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                      <button
                        type="button"
                        className="font-mono text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                        title="Filter the run history to this version"
                        onClick={() => filterRunsByVersion(v.sha)}
                      >
                        {v.shortSha}
                      </button>
                      <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                        {v.message} · {new Date(v.committedAt).toLocaleString()}
                      </span>
                      <span className="flex items-center gap-3 text-xs">
                        <button
                          type="button"
                          className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                          onClick={() => filterRunsByVersion(v.sha)}
                        >
                          View runs
                        </button>
                        <button
                          type="button"
                          className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                          onClick={() => {
                            setV1(v.shortSha);
                            setTab("compare");
                            if (v2) void doCompare(v.shortSha, v2);
                          }}
                        >
                          set v1
                        </button>
                        <button
                          type="button"
                          className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                          onClick={() => {
                            setV2(v.shortSha);
                            setTab("compare");
                            if (v1) void doCompare(v1, v.shortSha);
                          }}
                        >
                          set v2
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="files">
          <div className="flex flex-col gap-4">
            {dirty ? (
              <Card className="border-destructive/30">
                <CardHeader className="pb-2">
                  <CardTitle className="text-xs uppercase tracking-wider text-destructive">
                    Local changes · {detail.dirty.length}
                  </CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-1.5">
                  <p className="text-xs text-muted-foreground">
                    Uncommitted changes on disk. Runs execute committed source, so they are refused until these are
                    committed or reverted.
                  </p>
                  {detail.dirty.map((p) => (
                    <div key={p} className="flex items-center gap-2 font-mono text-xs">
                      <Badge variant="destructive">local</Badge>
                      <span className="truncate">{p}</span>
                    </div>
                  ))}
                </CardContent>
              </Card>
            ) : null}

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  Committed source @ {detail.version?.slice(0, 7) ?? "–"}
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-2">
                <details open className="rounded-lg border border-border">
                  <summary className="cursor-pointer px-3 py-2 font-mono text-xs">workflow.js</summary>
                  <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-b-lg border-t border-border bg-muted/30 p-3 font-mono text-xs leading-relaxed">
                    {detail.source ?? "(missing)"}
                  </pre>
                </details>
                {detail.evals.filter((f) => !f.path.endsWith(".gitkeep")).map((f) => (
                  <details key={f.path} className="rounded-lg border border-border">
                    <summary className="cursor-pointer px-3 py-2 font-mono text-xs">{f.path}</summary>
                    <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-b-lg border-t border-border p-3 font-mono text-xs">
                      {f.content}
                    </pre>
                  </details>
                ))}
                {detail.knowledge.map((f) => (
                  <details key={f.path} className="rounded-lg border border-border">
                    <summary className="cursor-pointer px-3 py-2 font-mono text-xs">{f.path}</summary>
                    <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap rounded-b-lg border-t border-border p-3 font-mono text-xs">
                      {f.content}
                    </pre>
                  </details>
                ))}
              </CardContent>
            </Card>

            <Card className="overflow-hidden">
              <CardHeader className="pb-2">
                <CardTitle className="text-xs uppercase tracking-wider text-muted-foreground">
                  Files on disk
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <div className="border-b border-border px-4 py-2 font-mono text-xs text-muted-foreground">
                  {detail.path} · files on disk (excluding .git)
                </div>
                {files.length === 0 ? (
                  <p className="p-5 text-sm text-muted-foreground">No files on disk.</p>
                ) : (
                  <div className="grid min-h-[320px] grid-cols-1 md:grid-cols-[240px_1fr]">
                    <div className="max-h-[560px] overflow-auto border-b border-border p-2 md:border-b-0 md:border-r">
                      {files.map((f) => {
                        const local = isDirtyFile(f.path);
                        return (
                          <button
                            key={f.path}
                            type="button"
                            onClick={() => setSelectedPath(f.path)}
                            title={`${f.path} · ${fmtSize(f.size)}${local ? " · local changes" : ""}`}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left font-mono text-xs transition-colors hover:bg-muted/50",
                              selectedPath === f.path ? "bg-muted text-foreground" : "text-muted-foreground",
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              {local ? <Badge variant="destructive">local</Badge> : null}
                              <span className="truncate">{f.path}</span>
                            </span>
                            <span className="shrink-0 text-[10px] text-muted-foreground">{fmtSize(f.size)}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="min-w-0 p-4">
                      {fileError ? <p className="text-sm text-destructive">{fileError}</p> : null}
                      {fileContent ? (
                        <>
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-muted-foreground">
                            <span className="flex items-center gap-1.5">
                              {isDirtyFile(fileContent.path) ? <Badge variant="destructive">local</Badge> : null}
                              {fileContent.path}
                            </span>
                            <span>
                              {fmtSize(fileContent.size)} · {new Date(fileContent.mtime).toLocaleString()}
                              {fileContent.truncated ? " · truncated" : ""}
                            </span>
                          </div>
                          {fileContent.binary ? (
                            <p className="text-sm text-muted-foreground">(binary file)</p>
                          ) : (
                            <CodeBlock
                              className="max-h-[520px]"
                              code={fileContent.content ?? ""}
                              path={fileContent.path}
                            />
                          )}
                        </>
                      ) : !fileError ? (
                        <p className="text-sm text-muted-foreground">Select a file to read it.</p>
                      ) : null}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="compare">
          <Card>
            <CardContent className="p-5">
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <Select value={v1} onValueChange={setV1}>
                  <SelectTrigger className="w-[260px]">
                    <SelectValue placeholder="v1" />
                  </SelectTrigger>
                  <SelectContent>
                    {versions.map((v) => (
                      <SelectItem key={v.sha} value={v.shortSha}>
                        v1 · {v.shortSha} · {v.message.slice(0, 40)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={v2} onValueChange={setV2}>
                  <SelectTrigger className="w-[260px]">
                    <SelectValue placeholder="v2" />
                  </SelectTrigger>
                  <SelectContent>
                    {versions.map((v) => (
                      <SelectItem key={v.sha} value={v.shortSha}>
                        v2 · {v.shortSha} · {v.message.slice(0, 40)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button type="button" disabled={busy || !v1 || !v2} onClick={() => void doCompare()}>
                  Compare
                </Button>
              </div>

              {compare ? (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>metric</TableHead>
                        <TableHead>{compare.v1.version.slice(0, 7)}</TableHead>
                        <TableHead>{compare.v2.version.slice(0, 7)}</TableHead>
                        <TableHead>Δ</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow>
                        <TableCell>runs (completed)</TableCell>
                        <TableCell>
                          {compare.v1.runs} ({compare.v1.completed})
                        </TableCell>
                        <TableCell>
                          {compare.v2.runs} ({compare.v2.completed})
                        </TableCell>
                        <TableCell>–</TableCell>
                      </TableRow>
                      <TableRow>
                        <TableCell>mean cost</TableCell>
                        <TableCell>{fmtStat(compare.v1.costUsd)}</TableCell>
                        <TableCell>{fmtStat(compare.v2.costUsd)}</TableCell>
                        <TableCell>{fmtDelta(compare.delta.meanCostUsd, "$")}</TableCell>
                      </TableRow>
                      <TableRow>
                        <TableCell>mean duration</TableCell>
                        <TableCell>{fmtStat(compare.v1.durationMs)}</TableCell>
                        <TableCell>{fmtStat(compare.v2.durationMs)}</TableCell>
                        <TableCell>
                          {fmtDelta(compare.delta.meanDurationMs ? compare.delta.meanDurationMs / 1000 : null, "s")}
                        </TableCell>
                      </TableRow>
                      <TableRow>
                        <TableCell>success rate</TableCell>
                        <TableCell>{compare.v1.successRate?.toFixed(2) ?? "–"}</TableCell>
                        <TableCell>{compare.v2.successRate?.toFixed(2) ?? "–"}</TableCell>
                        <TableCell>{fmtDelta(compare.delta.successRate)}</TableCell>
                      </TableRow>
                      <TableRow>
                        <TableCell>pass rate (deterministic)</TableCell>
                        <TableCell>{compare.v1.passRate?.toFixed(2) ?? "–"}</TableCell>
                        <TableCell>{compare.v2.passRate?.toFixed(2) ?? "–"}</TableCell>
                        <TableCell>{fmtDelta(compare.delta.passRate)}</TableCell>
                      </TableRow>
                      {(["deterministic", "judge", "human"] as const).map((source) =>
                        compare.v1.scores[source] || compare.v2.scores[source] ? (
                          <TableRow key={source}>
                            <TableCell>score · {source}</TableCell>
                            <TableCell>{fmtStat(compare.v1.scores[source])}</TableCell>
                            <TableCell>{fmtStat(compare.v2.scores[source])}</TableCell>
                            <TableCell>{fmtScoreDelta(compare.delta.scores[source] ?? null)}</TableCell>
                          </TableRow>
                        ) : null,
                      )}
                      {compare.delta.scoreBreakdown
                        .filter(
                          (b) =>
                            [...compare.v1.scoresByScorer, ...compare.v2.scoresByScorer].filter(
                              (x) => x.source === b.source,
                            ).length > 1,
                        )
                        .map((b) => {
                          const s1 = compare.v1.scoresByScorer.find(
                            (x) => x.source === b.source && x.scorer === b.scorer,
                          )?.stat;
                          const s2 = compare.v2.scoresByScorer.find(
                            (x) => x.source === b.source && x.scorer === b.scorer,
                          )?.stat;
                          return (
                            <TableRow key={`${b.source}:${b.scorer}`}>
                              <TableCell className="pl-6 text-xs text-muted-foreground">
                                ↳ {b.source} · {b.scorer}
                              </TableCell>
                              <TableCell className="text-xs">{fmtStat(s1)}</TableCell>
                              <TableCell className="text-xs">{fmtStat(s2)}</TableCell>
                              <TableCell className="text-xs">{fmtScoreDelta(b.delta)}</TableCell>
                            </TableRow>
                          );
                        })}
                    </TableBody>
                  </Table>

                  {compare.v1.feedback.total + compare.v2.feedback.total > 0 ? (
                    <div className="mt-5">
                      <div className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        Human feedback
                      </div>
                      {(["v1", "v2"] as const).map((side) => {
                        const m = side === "v1" ? compare.v1 : compare.v2;
                        if (m.feedback.total === 0) return null;
                        return (
                          <div key={side} className="mb-2 text-sm">
                            <span className="font-mono text-xs">{m.version.slice(0, 7)}</span>
                            <span className="text-muted-foreground">
                              {" "}
                              · {m.feedback.open} open / {m.feedback.total} comment
                              {m.feedback.total === 1 ? "" : "s"}
                            </span>
                            {m.feedback.bySpanLabel.map((l) => (
                              <div key={l.label ?? "(run)"} className="ml-4 flex justify-between text-xs text-muted-foreground">
                                <span className="font-mono">{l.label ?? "(run)"}</span>
                                <span>
                                  {l.open} open / {l.total}
                                </span>
                              </div>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}

                  {compare.v2.spansByLabel.length ? (
                    <div className="mt-5">
                      <div className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        Where the money goes (v2)
                      </div>
                      {compare.v2.spansByLabel.map((s) => (
                        <div
                          key={s.label}
                          className="flex items-baseline justify-between gap-4 border-b border-border/60 py-2 text-sm last:border-0"
                        >
                          <span className="font-mono text-xs">{s.label}</span>
                          <span className="text-right text-xs text-muted-foreground">
                            {s.spans} span{s.spans === 1 ? "" : "s"} · mean {formatCost(s.meanCostUsd)}/run
                            {s.share != null ? ` · ${(s.share * 100).toFixed(0)}% of spend` : ""} · mean{" "}
                            {s.meanDurationMs ? `${(s.meanDurationMs / 1000).toFixed(1)}s` : "–"}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {compare.notes.length ? (
                    <div className="mt-4 rounded-lg border border-warning/30 bg-warning/10 p-3">
                      {compare.notes.map((n, i) => (
                        <p key={i} className="text-xs text-warning">
                          ⚠ {n}
                        </p>
                      ))}
                    </div>
                  ) : null}
                </>
              ) : null}

              {diff ? (
                <div className="mt-5">
                  <div className="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                    Diff {v1} → {v2}
                  </div>
                  <pre className="max-h-[600px] overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs leading-relaxed">
                    {diff.slice(0, 60_000)}
                  </pre>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <WorkflowRunSheet
        workflow={detail}
        open={sheet.open}
        onOpenChange={(open) => setSheet((prev) => (open ? { ...prev, open } : { open: false }))}
        initialInput={sheet.input}
        initialVersion={sheet.version}
        initialRunId={sheet.runId}
        revisions={detail.versions}
        variant="dialog"
        onStarted={() => void reload()}
      />

    </div>
  );
}
