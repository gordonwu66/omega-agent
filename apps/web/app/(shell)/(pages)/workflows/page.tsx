"use client";

import { useEffect, useRef, useState } from "react";
import type { WorkflowListSort, WorkflowListStatus, WorkflowSummary } from "@omega/contracts";
import { ChevronDownIcon } from "lucide-react";
import { fetchWorkflows } from "@/lib/client-api";
import { usePagedList } from "@/lib/use-paged-list";
import { PageHeader } from "@/components/page-header";
import { SearchInput } from "@/components/search-input";
import { WorkflowTable, WORKFLOW_COLUMNS, type WorkflowColumnId } from "@/components/workflow-table";
import { WorkflowToolbar } from "@/components/workflow-toolbar";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const PAGE_SIZE = 25;
const COLUMNS_KEY = "omega:workflows:columns";
const STATE_KEY = "omega:workflows:state";

interface SavedListState {
  q?: string;
  status?: "all" | WorkflowListStatus;
  sort?: WorkflowListSort;
  dir?: "asc" | "desc";
  scrollTop?: number;
}

const STATUS_OPTIONS: { value: "all" | WorkflowListStatus; label: string }[] = [
  { value: "all", label: "All statuses" },
  { value: "completed", label: "Completed" },
  { value: "running", label: "Running" },
  { value: "failed", label: "Failed" },
  { value: "aborted", label: "Aborted" },
  { value: "queued", label: "Queued" },
  { value: "never", label: "Never run" },
];

function ColumnsMenu({
  hidden,
  onToggle,
}: {
  hidden: readonly WorkflowColumnId[];
  onToggle: (id: WorkflowColumnId) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative ml-auto">
      <Button
        variant="outline"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        Columns
        <ChevronDownIcon />
      </Button>
      {open ? (
        <div
          role="menu"
          aria-label="Columns"
          className="absolute right-0 z-40 mt-1 w-48 rounded-md border border-border bg-popover p-1 text-sm shadow-md"
        >
          {WORKFLOW_COLUMNS.map((c) => {
            const visible = c.required || !hidden.includes(c.id);
            return (
              <label
                key={c.id}
                className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 transition-colors hover:bg-accent"
              >
                <input
                  type="checkbox"
                  className="size-3.5 accent-primary"
                  checked={visible}
                  disabled={c.required}
                  onChange={() => onToggle(c.id)}
                />
                <span>{c.label}</span>
                {c.required ? <span className="ml-auto text-[10px] text-muted-foreground">required</span> : null}
              </label>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export default function WorkflowsPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | WorkflowListStatus>("all");
  const [sort, setSort] = useState<WorkflowListSort>("lastRun");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [hiddenColumns, setHiddenColumns] = useState<WorkflowColumnId[]>([]);
  const [columnsReady, setColumnsReady] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const savedScrollRef = useRef<number | null>(null);
  const scrollRestoredRef = useRef(false);

  const { items: workflows, nextCursor, loading, loadingMore, unreachable, reload, loadMore } =
    usePagedList<WorkflowSummary>(
      (cursor) =>
        fetchWorkflows({
          q: q || undefined,
          status: status === "all" ? undefined : status,
          sort,
          dir,
          cursor,
          limit: PAGE_SIZE,
        }),
      [q, status, sort, dir],
    );

  // Restore saved column choices after mount (static export has no localStorage at build time).
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(COLUMNS_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const valid = parsed.filter(
            (id): id is WorkflowColumnId =>
              typeof id === "string" && WORKFLOW_COLUMNS.some((c) => c.id === id && !c.required),
          );
          setHiddenColumns(valid);
        }
      }
    } catch {
      /* storage unavailable */
    }
    // Restore the list state left behind before opening a workflow (Back from detail).
    try {
      const raw = window.sessionStorage.getItem(STATE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as SavedListState;
        if (typeof saved.q === "string") setQ(saved.q);
        if (saved.status) setStatus(saved.status);
        if (saved.sort) setSort(saved.sort);
        if (saved.dir) setDir(saved.dir);
        if (typeof saved.scrollTop === "number") savedScrollRef.current = saved.scrollTop;
      }
    } catch {
      /* storage unavailable */
    }
    setColumnsReady(true);
  }, []);

  // Persist filters and scroll position for the trip back from detail.
  useEffect(() => {
    if (!columnsReady) return;
    const scrollEl = rootRef.current?.parentElement ?? null;
    const save = () => {
      try {
        const state: SavedListState = {
          q,
          status,
          sort,
          dir,
          scrollTop: scrollEl?.scrollTop ?? 0,
        };
        window.sessionStorage.setItem(STATE_KEY, JSON.stringify(state));
      } catch {
        /* storage unavailable */
      }
    };
    save();
    if (!scrollEl) return;
    scrollEl.addEventListener("scroll", save, { passive: true });
    return () => scrollEl.removeEventListener("scroll", save);
  }, [columnsReady, q, status, sort, dir]);

  // Restore scroll once the rows are on screen.
  useEffect(() => {
    if (scrollRestoredRef.current || loading) return;
    const target = savedScrollRef.current;
    const scrollEl = rootRef.current?.parentElement;
    if (target == null || !scrollEl || workflows.length === 0) return;
    scrollRestoredRef.current = true;
    scrollEl.scrollTop = target;
  }, [loading, workflows.length]);

  useEffect(() => {
    if (!columnsReady) return;
    try {
      window.localStorage.setItem(COLUMNS_KEY, JSON.stringify(hiddenColumns));
    } catch {
      /* storage unavailable */
    }
  }, [hiddenColumns, columnsReady]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const countLabel = loading && workflows.length === 0 ? "…" : `${workflows.length}${nextCursor ? "+" : ""}`;
  const hasFilters = q !== "" || status !== "all";

  function handleSort(key: WorkflowListSort) {
    if (sort === key) {
      setDir((d) => (d === "asc" ? "desc" : "asc"));
      return;
    }
    setSort(key);
    setDir(key === "name" || key === "latestSha" ? "asc" : "desc");
  }

  function toggleColumn(id: WorkflowColumnId) {
    const def = WORKFLOW_COLUMNS.find((c) => c.id === id);
    if (!def || def.required) return;
    setHiddenColumns((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  return (
    <div ref={rootRef} className="w-full px-4 pb-6 sm:px-6">
      <PageHeader
        title={`Workflows (${countLabel})`}
        description="One git repo per workflow — every edit a version, every run a record."
        actions={
          <WorkflowToolbar
            loading={loading}
            onRefresh={reload}
            onCreated={() => {
              reload();
              setNotice("Workflow created");
            }}
          />
        }
      />

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchInput value={q} onChange={setQ} placeholder="Find workflows by name…" label="Find workflows" />
        <Select value={status} onValueChange={(v) => setStatus(v as "all" | WorkflowListStatus)}>
          <SelectTrigger className="h-8 w-44 text-xs" aria-label="Last status">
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
        <ColumnsMenu hidden={hiddenColumns} onToggle={toggleColumn} />
      </div>

      {notice ? (
        <p role="status" className="mb-3 text-xs text-muted-foreground">
          {notice}
        </p>
      ) : null}

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <WorkflowTable
          workflows={workflows}
          hiddenColumns={hiddenColumns}
          sort={sort}
          dir={dir}
          onSort={handleSort}
          loading={loading}
          unreachable={unreachable}
          emptyMessage={
            hasFilters
              ? "No workflows match these filters."
              : "No workflows yet. Create one with New workflow or the meta agent."
          }
        />

        {nextCursor ? (
          <div className="flex justify-center border-t border-border px-4 py-3">
            <Button variant="outline" size="sm" onClick={loadMore} disabled={loadingMore}>
              {loadingMore ? "Loading…" : "Load more"}
            </Button>
          </div>
        ) : null}

      </div>
    </div>
  );
}
