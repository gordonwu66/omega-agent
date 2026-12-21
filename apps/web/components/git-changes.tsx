"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { GitBranchIcon, Maximize2Icon, RefreshCwIcon, XIcon } from "lucide-react";
import type { GitFileStatus, GitStatus } from "@omega/contracts";
import { fetchThreadGit, fetchThreadGitDiff } from "@/lib/client-api";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const chip =
  "flex h-7 items-center gap-1.5 rounded border border-border px-2 font-mono text-[11px] text-[#a1a1a1] transition-colors hover:bg-[#141414] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const STATUS_LABEL: Record<GitFileStatus["status"], string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  typechange: "T",
  conflicted: "U",
  untracked: "?",
};

/**
 * Composer chip for the thread's home directory git state. Renders nothing
 * when the directory is not a git repo. Clicking toggles the side panel.
 */
export function GitChanges({
  threadId,
  refreshKey,
  open,
  onToggle,
}: {
  threadId: string;
  refreshKey?: string | number;
  open: boolean;
  onToggle: () => void;
}) {
  const [status, setStatus] = useState<GitStatus | null>(null);

  const load = useCallback(async () => {
    try {
      setStatus(await fetchThreadGit(threadId));
    } catch {
      setStatus(null);
    }
  }, [threadId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  if (!status?.isRepo) return null;

  const dirtyCount = status.files.length;
  const branchLabel = `${status.branch ?? "detached HEAD"}${status.ahead ? ` ↑${status.ahead}` : ""}${status.behind ? ` ↓${status.behind}` : ""}`;
  return (
    <TooltipProvider delayDuration={400}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-pressed={open}
            aria-label={`Git: ${branchLabel}${dirtyCount ? `, ${dirtyCount} changed` : ""}`}
            onClick={onToggle}
            className={cn(chip, "shrink-0 text-left @max-md:px-1.5", open && "bg-[#141414] text-foreground")}
          >
            <GitBranchIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 max-w-40 truncate @max-md:hidden">{status.branch ?? "detached"}</span>
            {dirtyCount > 0 ? (
              <span className="shrink-0 rounded-full bg-[#2a2a2a] px-1.5 text-[10px] text-foreground">
                {dirtyCount}
              </span>
            ) : null}
          </button>
        </TooltipTrigger>
        <TooltipContent>{branchLabel}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Read-only git split view for a thread's home directory: branch header,
 * Working tree / Staged tabs, file list, and unified diff. Width is driven by
 * the parent so the chat and code panes share the viewport.
 */
export function GitPanel({
  threadId,
  refreshKey,
  onClose,
}: {
  threadId: string;
  refreshKey?: string | number;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [staged, setStaged] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [diff, setDiff] = useState<string>("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // File list size: width in the side-by-side layout, height when stacked.
  const [listWidth, setListWidth] = useState(224);
  const [listHeight, setListHeight] = useState(160);

  const load = useCallback(async () => {
    try {
      setStatus(await fetchThreadGit(threadId));
    } catch {
      setStatus(null);
    }
  }, [threadId]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  useEffect(() => {
    if (!expanded) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setExpanded(false);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [expanded]);

  const files = useMemo(
    () => (status?.files ?? []).filter((f) => (staged ? f.staged : !f.staged)),
    [status, staged],
  );

  // Keep the selection valid as the tab or file list changes.
  useEffect(() => {
    if (!selected || !files.some((f) => f.path === selected)) {
      setSelected(files[0]?.path ?? null);
    }
  }, [files, selected]);

  useEffect(() => {
    if (!selected) {
      setDiff("");
      return;
    }
    const file = status?.files.find((f) => f.path === selected);
    if (file?.status === "untracked") {
      setDiff("");
      return;
    }
    let cancelled = false;
    setDiffLoading(true);
    fetchThreadGitDiff(threadId, { staged, path: selected })
      .then((r) => !cancelled && setDiff(r.diff))
      .catch(() => !cancelled && setDiff(""))
      .finally(() => !cancelled && setDiffLoading(false));
    return () => {
      cancelled = true;
    };
  }, [selected, staged, status, threadId]);

  const stagedCount = status?.files.filter((f) => f.staged).length ?? 0;
  const dirtyCount = status?.files.length ?? 0;
  const selectedFile = status?.files.find((f) => f.path === selected) ?? null;

  return (
    <section
      aria-label="Git changes"
      className="chat-mono flex h-full min-h-0 min-w-0 flex-col border-l border-border bg-background text-foreground"
    >
      <div className="titlebar-drag flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        <GitBranchIcon className="size-4 shrink-0 text-[#a1a1a1]" />
        <span className="min-w-0 truncate font-mono text-sm">{status?.branch ?? "detached HEAD"}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-[#666]" title={status?.repoRoot ?? undefined}>
          {status?.repoRoot}
        </span>
        <button
          type="button"
          onClick={() => void load()}
          title="Refresh"
          aria-label="Refresh git status"
          className="rounded-sm p-1 text-[#a1a1a1] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <RefreshCwIcon className="size-3.5" />
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Close changes panel"
          aria-label="Close changes panel"
          className="rounded-sm p-1 text-[#a1a1a1] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <XIcon className="size-4" />
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1.5 font-mono text-xs">
        {(
          [
            ["Working tree", false, dirtyCount - stagedCount],
            ["Staged", true, stagedCount],
          ] as const
        ).map(([label, value, count]) => (
          <button
            key={label}
            type="button"
            onClick={() => setStaged(value)}
            className={cn(
              "rounded px-2 py-1 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              staged === value ? "bg-[#1f1f1f] text-foreground" : "text-[#a1a1a1] hover:text-foreground",
            )}
          >
            {label}
            {count > 0 ? <span className="ml-1 text-[#666]">{count}</span> : null}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setExpanded(true)}
          disabled={!selectedFile}
          title={selectedFile ? `Open ${selectedFile.path} full screen` : "Select a file to expand"}
          aria-label="Open selected file full screen"
          className="ml-auto rounded-sm p-1 text-[#a1a1a1] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
        >
          <Maximize2Icon className="size-3.5" />
        </button>
      </div>

      {!status?.isRepo ? (
        <p className="p-4 font-mono text-xs text-[#666]">Not a git repository.</p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
          <div
            className="h-[var(--list-h)] shrink-0 overflow-y-auto py-1 font-mono text-xs lg:h-auto lg:w-[var(--list-w)]"
            style={{ "--list-h": `${listHeight}px`, "--list-w": `${listWidth}px` } as CSSProperties}
            data-file-list
          >
            {files.length === 0 ? (
              <p className="px-3 py-3 text-[#666]">No {staged ? "staged" : "uncommitted"} changes.</p>
            ) : (
              files.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => setSelected(f.path)}
                  title={f.path}
                  className={cn(
                    "flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                    selected === f.path ? "bg-[#1a1a1a] text-foreground" : "text-[#a1a1a1] hover:text-foreground",
                  )}
                >
                  <span className="w-3 shrink-0 text-center text-[10px] text-[#666]">
                    {STATUS_LABEL[f.status]}
                  </span>
                  <HoverScrollText text={f.path} />
                </button>
              ))
            )}
          </div>
          <FileListResizeHandle
            width={listWidth}
            height={listHeight}
            onResize={(w, h) => {
              setListWidth(w);
              setListHeight(h);
            }}
          />

          <div className="min-h-0 min-w-0 flex-1 overflow-auto">
            {!selectedFile ? (
              <p className="p-4 font-mono text-xs text-[#666]">Nothing to show.</p>
            ) : selectedFile.status === "untracked" ? (
              <p className="p-4 font-mono text-xs text-[#666]">Untracked file — no diff yet.</p>
            ) : diffLoading ? (
              <p className="p-4 font-mono text-xs text-[#666]">Loading diff…</p>
            ) : diff.trim() ? (
              <DiffText diff={diff} />
            ) : (
              <p className="p-4 font-mono text-xs text-[#666]">No diff for this file.</p>
            )}
          </div>
        </div>
      )}

      {expanded && selectedFile ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`${selectedFile.path} full screen`}
          className="fixed inset-0 z-50 flex flex-col bg-background text-foreground"
        >
          <div className="titlebar-drag flex h-12 shrink-0 items-center gap-2 border-b border-border px-4">
            <span className="w-3 shrink-0 text-center font-mono text-[10px] text-[#666]">
              {STATUS_LABEL[selectedFile.status]}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono text-sm" title={selectedFile.path}>
              {selectedFile.path}
            </span>
            <span className="hidden shrink-0 font-mono text-[11px] text-[#666] sm:inline">
              {staged ? "staged" : "working tree"} · {status?.branch ?? "detached HEAD"}
            </span>
            <button
              type="button"
              onClick={() => setExpanded(false)}
              title="Exit full screen (Esc)"
              aria-label="Exit full screen"
              className="rounded-sm p-1 text-[#a1a1a1] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <XIcon className="size-4" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto">
            {selectedFile.status === "untracked" ? (
              <p className="p-4 font-mono text-xs text-[#666]">Untracked file — no diff yet.</p>
            ) : diffLoading ? (
              <p className="p-4 font-mono text-xs text-[#666]">Loading diff…</p>
            ) : diff.trim() ? (
              <DiffText diff={diff} />
            ) : (
              <p className="p-4 font-mono text-xs text-[#666]">No diff for this file.</p>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

const FILE_LIST_MIN_W = 120;
const FILE_LIST_MIN_H = 72;
const FILE_LIST_MAX_FRACTION = 0.6;

/**
 * Drag handle on the file list's edge. Resizes width in the side-by-side
 * layout and height in the stacked layout.
 */
function FileListResizeHandle({
  width,
  height,
  onResize,
}: {
  width: number;
  height: number;
  onResize: (w: number, h: number) => void;
}) {
  const drag = useRef<{ startX: number; startY: number; w: number; h: number; cw: number; ch: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const container = e.currentTarget.parentElement;
    drag.current = {
      startX: e.clientX,
      startY: e.clientY,
      w: width,
      h: height,
      cw: container?.clientWidth ?? 1,
      ch: container?.clientHeight ?? 1,
    };
    setDragging(true);
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    if (window.matchMedia("(min-width: 1024px)").matches) {
      const max = Math.max(FILE_LIST_MIN_W, Math.round(d.cw * FILE_LIST_MAX_FRACTION));
      onResize(Math.min(max, Math.max(FILE_LIST_MIN_W, Math.round(d.w + e.clientX - d.startX))), d.h);
    } else {
      const max = Math.max(FILE_LIST_MIN_H, Math.round(d.ch * FILE_LIST_MAX_FRACTION));
      onResize(d.w, Math.min(max, Math.max(FILE_LIST_MIN_H, Math.round(d.h + e.clientY - d.startY))));
    }
  }
  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
    setDragging(false);
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize file list"
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onResize(Math.max(FILE_LIST_MIN_W, width - 16), height);
        else if (e.key === "ArrowRight") onResize(width + 16, height);
        else if (e.key === "ArrowUp") onResize(width, Math.max(FILE_LIST_MIN_H, height - 16));
        else if (e.key === "ArrowDown") onResize(width, height + 16);
      }}
      title="Drag to resize file list"
      className={cn(
        "group relative h-1.5 w-full shrink-0 cursor-row-resize touch-none select-none border-b border-border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring lg:h-auto lg:w-px lg:cursor-col-resize lg:border-b-0 lg:border-r",
        dragging ? "bg-[#333]" : "hover:bg-[#333]",
      )}
    >
      {/* Wider hit areas: horizontal drag when stacked, vertical drag side-by-side. */}
      <span className="absolute inset-x-0 -bottom-1.5 h-4 lg:hidden" />
      <span className="absolute inset-y-0 -right-1.5 hidden w-4 lg:block" />
    </div>
  );
}

/**
 * Drag handle between the chat and the git panel; resizes the right pane.
 * Widths and bounds are percentages of the parent container.
 */
export function GitResizeHandle({
  width,
  onWidthChange,
  onDoubleClick,
  min = 25,
  max = 75,
}: {
  width: number;
  onWidthChange: (w: number) => void;
  onDoubleClick?: () => void;
  min?: number;
  max?: number;
}) {
  const drag = useRef<{ startX: number; startW: number; containerW: number } | null>(null);

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const containerW = e.currentTarget.parentElement?.clientWidth ?? 1;
    drag.current = { startX: e.clientX, startW: width, containerW };
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!drag.current) return;
    const { startX, startW, containerW } = drag.current;
    const deltaPct = ((e.clientX - startX) / containerW) * 100;
    const next = startW - deltaPct;
    onWidthChange(Math.round(Math.min(max, Math.max(min, next))));
  }
  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drag.current = null;
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize changes panel"
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") onWidthChange(Math.min(max, width + 3));
        else if (e.key === "ArrowRight") onWidthChange(Math.max(min, width - 3));
      }}
      title="Drag to resize · double-click to reset"
      className="group relative z-30 -ml-px w-px shrink-0 cursor-col-resize touch-none select-none bg-border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <span className="absolute inset-y-0 -left-1.5 w-3 group-hover:bg-[#333]" />
    </div>
  );
}

/**
 * Single-line text that truncates when it fits, and on hover waits briefly
 * then glides left at a constant speed to reveal the hidden tail.
 */
function HoverScrollText({ text }: { text: string }) {
  const viewportRef = useRef<HTMLSpanElement>(null);
  const contentRef = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);
  const [scrolling, setScrolling] = useState(false);
  const timer = useRef<number | null>(null);

  useEffect(() => {
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!viewport || !content) return;
    const measure = () => setOverflow(Math.max(0, content.scrollWidth - viewport.clientWidth));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(viewport);
    ro.observe(content);
    return () => ro.disconnect();
  }, [text]);

  const clearTimer = () => {
    if (timer.current !== null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
  };

  const start = () => {
    if (overflow <= 0) return;
    clearTimer();
    // Brief delay so a passing cursor doesn't trigger motion.
    timer.current = window.setTimeout(() => setScrolling(true), 350);
  };

  const stop = () => {
    clearTimer();
    setScrolling(false);
  };

  useEffect(() => () => clearTimer(), []);

  // Constant reading speed (~60px/s), with a short floor for tiny overflows.
  const duration = Math.max(600, Math.round((overflow / 60) * 1000));
  const moving = scrolling && overflow > 0;

  return (
    <span
      ref={viewportRef}
      onPointerEnter={start}
      onPointerLeave={stop}
      className="min-w-0 flex-1 overflow-hidden"
    >
      <span
        ref={contentRef}
        className={cn("block whitespace-nowrap", moving ? "w-max" : "truncate")}
        style={{
          transform: moving ? `translateX(-${overflow}px)` : "translateX(0)",
          transition: moving ? `transform ${duration}ms linear` : "none",
        }}
      >
        {text}
      </span>
    </span>
  );
}

function DiffText({ diff }: { diff: string }) {
  return (
    <pre className="min-w-max px-3 py-2 font-mono text-[11px] leading-5">
      {diff.split("\n").map((line, i) => {
        const cls = line.startsWith("+++") || line.startsWith("---")
          ? "text-[#666]"
          : line.startsWith("@@")
            ? "text-[#6aa3ff]"
            : line.startsWith("diff ") || line.startsWith("index ")
              ? "text-[#666]"
              : line.startsWith("+")
                ? "bg-[#0f2a17] text-[#7ee787]"
                : line.startsWith("-")
                  ? "bg-[#2d1214] text-[#ff7b72]"
                  : "text-[#a1a1a1]";
        return (
          <div key={i} className={cls}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}
