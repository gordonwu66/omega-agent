"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import type { RuntimeId } from "@omega/contracts";
import { SendIcon, SquareIcon } from "lucide-react";
import { AgentLabel } from "@/components/agent-identity";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { ModelSelection } from "@/lib/use-model-selection";

/** Radix Select forbids "" as an item value; this stands in for "runtime default". */
const DEFAULT_VALUE = "__default";

const pickerTrigger =
  "h-7 w-auto cursor-pointer gap-1.5 border-0 bg-transparent px-2 font-mono text-xs text-[#a1a1a1] shadow-none hover:bg-[#141414] hover:text-foreground focus:ring-1 focus:ring-ring";
const pickerContent = "chat-mono border-border bg-popover font-mono text-xs text-popover-foreground";

function ModelPickers({ selection, disabled }: { selection: ModelSelection; disabled: boolean }) {
  const { models, model, setModel, efforts, effort, setEffort, defaultModel, defaultEffort } = selection;
  const defaultModelLabel = models.find((m) => m.id === defaultModel)?.label ?? defaultModel;
  return (
    <>
      {models.length > 0 ? (
        <Select
          value={model || DEFAULT_VALUE}
          onValueChange={(v) => setModel(v === DEFAULT_VALUE ? "" : v)}
          disabled={disabled}
        >
          <SelectTrigger aria-label="Model" className={cn(pickerTrigger, "min-w-[84px] max-w-[200px]")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={pickerContent}>
            <SelectItem value={DEFAULT_VALUE} className="font-mono text-xs">
              default{defaultModelLabel ? ` (${defaultModelLabel})` : ""}
            </SelectItem>
            {models.map((m) => (
              <SelectItem key={m.id} value={m.id} title={m.description ?? undefined} className="font-mono text-xs">
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {efforts.length > 0 ? (
        <Select
          value={effort || DEFAULT_VALUE}
          onValueChange={(v) => setEffort(v === DEFAULT_VALUE ? "" : v)}
          disabled={disabled}
        >
          <SelectTrigger aria-label="Effort" className={cn(pickerTrigger, "min-w-[72px]")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={pickerContent}>
            <SelectItem value={DEFAULT_VALUE} className="font-mono text-xs">
              default{defaultEffort ? ` (${defaultEffort})` : ""}
            </SelectItem>
            {efforts.map((e) => (
              <SelectItem key={e} value={e} className="font-mono text-xs">
                {e}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </>
  );
}

export interface SlashCommand {
  /** Includes the leading slash, e.g. "/new". */
  name: string;
  description: string;
  run: () => void;
}

const controlButton =
  "inline-flex h-7 items-center gap-1.5 rounded border border-border px-2.5 font-mono text-xs text-foreground transition-colors hover:bg-[#141414] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";

/**
 * Shared composer: one prompt always visible at the bottom. Handles Enter to
 * submit, Shift+Enter newline, `/` command menu, runtime selection before the
 * first send, Stop during a run, and Steer only when the runtime supports it.
 */
export function ChatComposer({
  value,
  onChange,
  onSubmit,
  onSteer,
  onStop,
  running = false,
  steering = false,
  busy = false,
  runtimeAvailable = true,
  placeholder = "Send a message...",
  runtime,
  isMeta = false,
  selection,
  commands = [],
  error,
  notice,
  folder,
  inputRef,
  autoFocus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onSteer?: () => void;
  onStop?: () => void;
  running?: boolean;
  steering?: boolean;
  busy?: boolean;
  runtimeAvailable?: boolean;
  placeholder?: string;
  runtime?: RuntimeId;
  isMeta?: boolean;
  /** Model + effort pickers; omitted → hidden. */
  selection?: ModelSelection;
  commands?: SlashCommand[];
  error?: string | null;
  notice?: string | null;
  /** Working-folder control shown beside the agent label. */
  folder?: ReactNode;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [active, setActive] = useState(0);
  const localInputRef = useRef<HTMLTextAreaElement>(null);
  const textareaRef = inputRef ?? localInputRef;

  const slashMatch = /^\/(\S*)$/.exec(value);
  const filtered = useMemo(() => {
    if (!slashMatch) return [];
    const token = `/${slashMatch[1]}`;
    return commands.filter((c) => c.name.startsWith(token));
  }, [commands, slashMatch?.[0]]); // eslint-disable-line react-hooks/exhaustive-deps

  const showMenu = menuOpen && !!slashMatch && filtered.length > 0;

  useEffect(() => {
    setActive(0);
  }, [filtered.length]);

  const canSend = !busy && runtimeAvailable && !!value.trim();

  function runCommand(cmd: SlashCommand) {
    setMenuOpen(false);
    onChange("");
    cmd.run();
  }

  function submitOrSteer() {
    const text = value.trim();
    if (!text || busy) return;
    if (running) {
      if (steering && onSteer) {
        textareaRef.current?.focus();
        onSteer();
      }
      return;
    }
    if (!canSend) return;
    textareaRef.current?.focus();
    onSubmit();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (showMenu) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => (i + 1) % filtered.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => (i - 1 + filtered.length) % filtered.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const cmd = filtered[Math.min(active, filtered.length - 1)];
        if (cmd) runCommand(cmd);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMenuOpen(false);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submitOrSteer();
    }
  }

  const placeholderText = running && steering ? "Steer..." : placeholder;

  return (
    <div className="relative">
      {showMenu ? (
        <div
          id="slash-commands"
          role="listbox"
          aria-label="Commands"
          className="absolute bottom-full left-0 right-0 z-30 mb-2 overflow-hidden rounded border border-border bg-[#101010] shadow-lg"
        >
          {filtered.map((cmd, i) => (
            <button
              key={cmd.name}
              id={`slash-cmd-${i}`}
              type="button"
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => runCommand(cmd)}
              className={cn(
                "flex w-full items-baseline gap-3 px-3 py-2 text-left font-mono text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                i === active ? "bg-[#1a1a1a] text-foreground" : "text-[#a1a1a1]",
              )}
            >
              <span className="shrink-0 text-foreground">{cmd.name}</span>
              <span className="truncate">{cmd.description}</span>
            </button>
          ))}
        </div>
      ) : null}

      {folder ? <div className="-mb-2 w-full">{folder}</div> : null}

      <div className="relative z-10 rounded-lg border border-border bg-[#101010]">
        <Textarea
          ref={textareaRef}
          className="min-h-[52px] resize-none border-0 bg-transparent px-3 py-2.5 font-mono text-sm text-foreground shadow-none placeholder:text-[#a1a1a1] focus-visible:ring-0"
          rows={2}
          placeholder={placeholderText}
          value={value}
          readOnly={busy}
          autoFocus={autoFocus}
          aria-label="Prompt"
          aria-expanded={showMenu}
          aria-controls={showMenu ? "slash-commands" : undefined}
          aria-activedescendant={showMenu ? `slash-cmd-${active}` : undefined}
          aria-autocomplete="list"
          onChange={(e) => {
            const next = e.target.value;
            onChange(next);
            setMenuOpen(/^\/\S*$/.test(next));
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setMenuOpen(false)}
        />

        <div className="flex flex-wrap items-center gap-2 px-2 pb-2">
          {runtime ? (
            <span className="px-2 font-mono text-[11px] text-[#a1a1a1]">
              <AgentLabel agent={isMeta ? "meta" : runtime} />
            </span>
          ) : null}
          {selection ? <ModelPickers selection={selection} disabled={busy || running} /> : null}

          <div className="ml-auto flex items-center gap-1.5">
            {running ? (
              <>
                {steering ? (
                  <button
                    type="button"
                    className={controlButton}
                    disabled={busy || !value.trim()}
                    onClick={submitOrSteer}
                  >
                    Steer
                  </button>
                ) : null}
                <button type="button" className={controlButton} onClick={onStop} aria-label="Stop run">
                  <SquareIcon className="size-3 fill-current" />
                  Stop
                </button>
              </>
            ) : (
              <button
                type="button"
                aria-label="Send"
                className="inline-flex size-7 items-center justify-center rounded border border-border text-foreground transition-colors hover:bg-[#141414] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
                disabled={!canSend}
                onClick={() => void submitOrSteer()}
              >
                <SendIcon className="size-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {notice ? (
        <p role="status" className="mt-2 font-mono text-xs text-[#a1a1a1]">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 break-words font-mono text-xs text-foreground [overflow-wrap:anywhere]">
          <span className="text-[#a1a1a1]">error: </span>
          {error}
        </p>
      ) : null}
    </div>
  );
}
