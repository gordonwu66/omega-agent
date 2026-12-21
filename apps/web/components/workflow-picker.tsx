"use client";

import { useEffect, useRef, useState } from "react";
import type { WorkflowSummary } from "@omega/contracts";
import { CheckIcon, ChevronDownIcon, WorkflowIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type WorkflowOption = Pick<WorkflowSummary, "name" | "title">;

/** Human-facing name: the workflow's title when set, else its slug. */
export function workflowLabel(w: WorkflowOption): string {
  return w.title?.trim() || w.name;
}

const SELECTED_KEY = "omega:workflow";

/** Remembers the last workflow picked for the next meta chat (localStorage). */
export function useWorkflowSelection(): {
  workflow: string | null;
  setWorkflow: (name: string | null) => void;
} {
  const [workflow, setWorkflowState] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(SELECTED_KEY);
      setWorkflowState(raw && raw.trim() ? raw : null);
    } catch {
      // storage unavailable
    }
  }, []);

  return {
    workflow,
    setWorkflow: (name) => {
      const next = name?.trim() || null;
      setWorkflowState(next);
      try {
        if (next) window.localStorage.setItem(SELECTED_KEY, next);
        else window.localStorage.removeItem(SELECTED_KEY);
      } catch {
        // storage unavailable: the pick still applies for this session
      }
    },
  };
}

const chip =
  "flex h-10 w-full items-center gap-1.5 rounded-t-lg border border-b-0 border-border bg-[#101010] px-3 pb-2 font-mono text-xs text-[#a1a1a1] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/**
 * Composer workflow chip for the meta agent: the Omega root holds every
 * workflow as a subdirectory, so instead of a folder path the user scopes the
 * chat to one workflow (or none → all workflows).
 */
export function WorkflowPicker({
  workflows,
  value,
  onChange,
}: {
  workflows: WorkflowOption[];
  value: string | null;
  onChange: (name: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = value ? workflows.find((w) => w.name === value) ?? null : null;
  const label = selected ? workflowLabel(selected) : value ?? null;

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

  function pick(name: string | null) {
    onChange(name);
    setOpen(false);
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={selected ? `workflows/${selected.name}` : "All workflows — click to scope this chat to one"}
        onClick={() => setOpen((v) => !v)}
        className={cn(chip, "text-left", open && "bg-[#141414] text-foreground")}
      >
        <WorkflowIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label ?? "All workflows"}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Workflow"
          className="absolute bottom-full left-0 z-30 mb-2 w-80 overflow-hidden rounded border border-border bg-[#101010] font-mono text-xs shadow-lg"
        >
          <div className="max-h-56 overflow-y-auto py-1">
            {workflows.length ? (
              workflows.map((w) => {
                const active = w.name === value;
                return (
                  <button
                    key={w.name}
                    type="button"
                    onClick={() => pick(w.name)}
                    title={`workflows/${w.name}`}
                    className={cn(
                      "flex w-full items-center gap-2 px-2 py-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
                      active ? "bg-[#1a1a1a] text-foreground" : "text-[#a1a1a1] hover:bg-[#141414] hover:text-foreground",
                    )}
                  >
                    <WorkflowIcon className="size-3.5 shrink-0" />
                    <span className="min-w-0 truncate">{workflowLabel(w)}</span>
                    <span className="min-w-0 flex-1 truncate text-[10px] text-[#666]">workflows/{w.name}</span>
                    {active ? <CheckIcon className="size-3 shrink-0" /> : null}
                  </button>
                );
              })
            ) : (
              <p className="px-2 py-2 text-[#666]">No workflows yet — ask the meta agent to create one.</p>
            )}
          </div>

          {value ? (
            <button
              type="button"
              onClick={() => pick(null)}
              className="flex w-full items-center gap-2 border-t border-border px-2 py-2 text-left text-[#a1a1a1] transition-colors hover:bg-[#141414] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <WorkflowIcon className="size-3.5 shrink-0" />
              All workflows
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Read-only workflow chip for an existing meta thread's scoped workflow. */
export function WorkflowBadge({ name, title }: { name: string; title?: string | null }) {
  const label = title?.trim() || name;
  return (
    <TooltipProvider delayDuration={400}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            aria-label={`Workflow: ${label}`}
            className="flex h-7 max-w-40 items-center gap-1.5 rounded border border-border px-2 font-mono text-[11px] text-[#a1a1a1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring @max-md:w-7 @max-md:justify-center @max-md:px-0"
          >
            <WorkflowIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate @max-md:hidden">{label}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>
          <div>{label}</div>
          <div className="break-all text-[#a1a1a1]">workflows/{name}</div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
