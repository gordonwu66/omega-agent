"use client";

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { CheckIcon, FolderIcon, XIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Last path segment, e.g. `~/Projects/omega` → `omega`. */
export function folderLabel(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  return trimmed.split("/").pop() || path;
}

/** Short display form: home-relative paths keep their `~`, others stay as-is. */
export function shortenFolder(path: string): string {
  return path.replace(/^(?:\/Users|\/home)\/[^/]+(?=\/|$)/, "~");
}

const chip =
  "flex h-10 w-full items-center gap-1.5 rounded-t-lg border border-b-0 border-border bg-[#101010] px-3 pb-2 font-mono text-xs text-[#a1a1a1] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/**
 * Composer folder chip: shows the working folder and opens a popover to type
 * a path directly or pick one of the folders remembered in localStorage.
 */
export function FolderPicker({
  value,
  saved,
  defaultPath,
  onChange,
  onRemove,
}: {
  value: string | null;
  saved: string[];
  /** The actual default folder used when none is picked. */
  defaultPath?: string | null;
  onChange: (path: string | null) => void;
  onRemove: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(value ?? "");
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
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
      window.clearTimeout(t);
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, value]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const path = draft.trim();
    if (!path) return;
    onChange(path);
    setOpen(false);
  }

  function pick(path: string | null) {
    onChange(path);
    setOpen(false);
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={value ? shortenFolder(value) : "Default workspace — click to choose a folder"}
        onClick={() => setOpen((v) => !v)}
        className={cn(chip, "text-left", open && "bg-[#141414] text-foreground")}
      >
        <FolderIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{value ? folderLabel(value) : "Default"}</span>
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Working folder"
          className="absolute bottom-full left-0 z-30 mb-2 w-80 overflow-hidden rounded border border-border bg-[#101010] font-mono text-xs shadow-lg"
        >
          <form onSubmit={submit} className="flex items-center gap-1.5 border-b border-border p-2">
            <input
              ref={inputRef}
              type="text"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={defaultPath ? shortenFolder(defaultPath) : "~/Projects/my-app"}
              aria-label="Folder path"
              spellCheck={false}
              autoComplete="off"
              className="h-7 min-w-0 flex-1 rounded border border-border bg-black/40 px-2 font-mono text-xs text-foreground placeholder:text-[#666] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            />
            <button
              type="submit"
              disabled={!draft.trim()}
              className="h-7 shrink-0 rounded border border-border px-2.5 text-foreground transition-colors hover:bg-[#141414] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
            >
              Set
            </button>
          </form>

          <div className="max-h-56 overflow-y-auto py-1">
            {saved.length ? (
              saved.map((path) => {
                const active = path === value;
                return (
                  <div
                    key={path}
                    className={cn(
                      "flex items-center gap-2 px-2 py-1.5",
                      active ? "bg-[#1a1a1a] text-foreground" : "text-[#a1a1a1]",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => pick(path)}
                      title={path}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <FolderIcon className="size-3.5 shrink-0" />
                      <span className="min-w-0 truncate">{folderLabel(path)}</span>
                      <span className="min-w-0 flex-1 truncate text-[10px] text-[#666]">
                        {shortenFolder(path)}
                      </span>
                      {active ? <CheckIcon className="size-3 shrink-0" /> : null}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemove(path)}
                      aria-label={`Remove ${path}`}
                      title="Remove from saved folders"
                      className="shrink-0 rounded-sm p-0.5 text-[#666] transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </div>
                );
              })
            ) : (
              <p className="px-2 py-2 text-[#666]">No saved folders yet — type a path above.</p>
            )}
          </div>

          {value ? (
            <button
              type="button"
              onClick={() => pick(null)}
              className="flex w-full items-center gap-2 border-t border-border px-2 py-2 text-left text-[#a1a1a1] transition-colors hover:bg-[#141414] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <FolderIcon className="size-3.5 shrink-0" />
              Use default folder
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Read-only folder chip for an existing thread's fixed working directory. */
export function FolderBadge({ folder, workspaceDir }: { folder: string | null; workspaceDir: string }) {
  const label = folder ? folderLabel(folder) : "Default";
  return (
    <TooltipProvider delayDuration={400}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            tabIndex={0}
            aria-label={`Folder: ${label}`}
            className="flex h-7 max-w-40 items-center gap-1.5 rounded border border-border px-2 font-mono text-[11px] text-[#a1a1a1] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring @max-md:w-7 @max-md:justify-center @max-md:px-0"
          >
            <FolderIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 truncate @max-md:hidden">{label}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent>
          <div>{label}</div>
          <div className="break-all text-[#a1a1a1]">{workspaceDir}</div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
