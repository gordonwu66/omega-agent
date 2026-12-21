"use client";

import { useEffect, useMemo, useRef, type ReactNode } from "react";
import type { Run, RunEvent } from "@omega/contracts";
import type { AgentId } from "@/components/agent-identity";
import {
  AgentBlocks,
  AgentTurn,
  UserMessage,
  buildItems,
  fmtCost,
  fmtTokens,
  pushTool,
  type BlockView,
  type ToolView,
} from "@/components/chat-parts";
import { StatusBadge } from "@/components/status-badge";
import { cn } from "@/lib/utils";

/**
 * Chat-like views of a run's trace. Thread runs fold their events into the
 * same user/agent bubbles and tool cards the chat surface uses; workflow runs
 * turn each span into an expandable turn (prompt → agent blocks/tools →
 * nested child spans), so a trace reads like the conversation it was.
 */

interface SpanChat {
  callId: string;
  parentCallId: string | null;
  kind: "agent" | "group" | "judge";
  label: string | null;
  runtime: string | null;
  model: string | null;
  prompt: string | null;
  blocks: BlockView[];
  status: string;
  error: string | null;
  costUsd: number | null;
  costSource: string | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  logs: string[];
  children: SpanChat[];
}

function matchToolResult(blocks: BlockView[], ev: Extract<RunEvent, { type: "tool.result" }>): void {
  let matched: ToolView | undefined;
  for (let i = blocks.length - 1; i >= 0 && !matched; i--) {
    const b = blocks[i];
    if (b?.kind !== "tools") continue;
    matched =
      (ev.id ? b.tools.find((t) => t.id === ev.id && t.output === undefined) : undefined) ??
      [...b.tools].reverse().find((t) => t.output === undefined && t.tool === ev.tool);
  }
  if (matched) {
    matched.output = ev.output;
    matched.isError = ev.isError;
  } else {
    pushTool(blocks, { id: ev.id, tool: ev.tool, output: ev.output, isError: ev.isError });
  }
}

/** Fold a workflow run's span-scoped events into a tree of chat-like turns. */
function buildSpanChat(events: RunEvent[]): SpanChat[] {
  const byId = new Map<string, SpanChat>();
  const order: SpanChat[] = [];

  const ensure = (callId: string, parentCallId?: string | null): SpanChat => {
    let node = byId.get(callId);
    if (!node) {
      node = {
        callId,
        parentCallId: parentCallId ?? null,
        kind: "agent",
        label: null,
        runtime: null,
        model: null,
        prompt: null,
        blocks: [],
        status: "running",
        error: null,
        costUsd: null,
        costSource: null,
        durationMs: null,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        logs: [],
        children: [],
      };
      byId.set(callId, node);
      order.push(node);
    }
    return node;
  };

  for (const ev of events) {
    if (!ev.callId) continue;
    const node = ensure(ev.callId, ev.parentCallId);
    switch (ev.type) {
      case "span.started":
        node.kind = ev.kind;
        node.label = ev.label;
        node.runtime = ev.runtime;
        node.model = ev.model;
        node.prompt = ev.prompt;
        break;
      case "span.ended":
        node.status = ev.status;
        node.error = ev.error ?? null;
        node.model = ev.model ?? node.model;
        node.costUsd = ev.costUsd;
        node.costSource = ev.costSource;
        node.durationMs = ev.durationMs;
        if (ev.status === "completed" && ev.output != null && !node.blocks.some((b) => b.kind === "text")) {
          const text = typeof ev.output === "string" ? ev.output : JSON.stringify(ev.output, null, 2);
          if (text) node.blocks.push({ kind: "text", text });
        }
        break;
      case "message.delta": {
        const last = node.blocks.at(-1);
        if (last?.kind === "text") last.text += ev.text;
        else node.blocks.push({ kind: "text", text: ev.text });
        break;
      }
      case "thinking.summary":
        node.blocks.push({ kind: "thinking", text: ev.text });
        break;
      case "tool.call":
        pushTool(node.blocks, { id: ev.id, tool: ev.tool, input: ev.input });
        break;
      case "tool.result":
        matchToolResult(node.blocks, ev);
        break;
      case "run.usage":
        node.model = ev.model ?? node.model;
        node.inputTokens = ev.inputTokens;
        node.outputTokens = ev.outputTokens;
        node.cacheReadTokens = ev.cacheReadTokens ?? null;
        node.costUsd = ev.costUsd ?? node.costUsd;
        node.costSource = ev.costSource ?? node.costSource;
        break;
      case "log":
        node.logs.push(ev.message);
        break;
    }
  }

  const roots: SpanChat[] = [];
  for (const node of order) {
    const parent = node.parentCallId ? byId.get(node.parentCallId) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

function fmtMs(ms: number | null | undefined): string {
  if (ms == null) return "–";
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function subtreeHasSpan(span: SpanChat, callId: string): boolean {
  if (span.callId === callId) return true;
  return span.children.some((child) => subtreeHasSpan(child, callId));
}

function SpanSummary({
  span,
  commentCount,
  selected,
  onSelect,
}: {
  span: SpanChat;
  commentCount?: number;
  selected?: boolean;
  onSelect?: (callId: string) => void;
}) {
  return (
    <summary
      onClick={() => onSelect?.(span.callId)}
      data-span-id={span.callId}
      className={cn(
        "flex cursor-pointer flex-wrap items-center gap-2 rounded-sm py-1.5",
        selected && "bg-muted px-1.5 ring-1 ring-border",
      )}
    >
      <StatusBadge status={span.status} />
      <code className="font-mono text-xs text-foreground">{span.label ?? span.callId}</code>
      <span className="text-xs text-muted-foreground">
        {span.kind === "group" ? "group" : `${span.runtime ?? "?"}${span.model ? ` · ${span.model}` : ""}`} ·{" "}
        {fmtMs(span.durationMs)} · {fmtCost(span.costUsd, span.costSource) ?? "?"}
        {span.inputTokens != null ? ` · in ${fmtTokens(span.inputTokens)} out ${fmtTokens(span.outputTokens)}` : ""}
      </span>
      {commentCount ? (
        <span className="rounded-full border border-border px-1.5 text-[10px] text-muted-foreground">
          {commentCount} comment{commentCount === 1 ? "" : "s"}
        </span>
      ) : null}
    </summary>
  );
}

export function SpanChatNode({
  span,
  depth,
  defaultOpen,
  commentsSlot,
  commentCounts,
  selectedCallId,
  onSelectSpan,
}: {
  span: SpanChat;
  depth: number;
  defaultOpen?: boolean;
  commentsSlot?: (callId: string, label: string | null) => ReactNode;
  commentCounts?: Record<string, number>;
  selectedCallId?: string | null;
  onSelectSpan?: (callId: string) => void;
}) {
  const open = defaultOpen ?? depth < 1;
  const ref = useRef<HTMLDetailsElement>(null);
  const selected = selectedCallId === span.callId;
  const containsSelected = selectedCallId != null && subtreeHasSpan(span, selectedCallId);

  useEffect(() => {
    if (containsSelected && ref.current) ref.current.open = true;
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [containsSelected, selected]);

  return (
    <details ref={ref} open={open} className="text-sm">
      <SpanSummary
        span={span}
        commentCount={commentCounts?.[span.callId]}
        selected={selected}
        onSelect={onSelectSpan}
      />
      <div className="ml-2 border-l-2 border-border pl-3 pb-1">
        {span.kind !== "group" ? (
          <>
            {span.prompt ? (
              <div className="flex min-w-0 flex-col py-1">
                <div className="font-mono text-[10px] uppercase tracking-wider text-[#a1a1a1]">prompt</div>
                <UserMessage item={{ kind: "user", id: `p-${span.callId}`, text: span.prompt }} />
              </div>
            ) : null}
            {span.blocks.length > 0 ? (
              <div className="py-1">
                <AgentBlocks blocks={span.blocks} />
              </div>
            ) : span.status === "completed" ? (
              <p className="py-1 text-xs text-muted-foreground">(no output)</p>
            ) : null}
            {span.error ? (
              <p className="mt-1 whitespace-pre-wrap break-words font-mono text-xs text-destructive [overflow-wrap:anywhere]">
                error: {span.error}
              </p>
            ) : null}
          </>
        ) : null}
        {span.logs.map((line, i) => (
          <p key={i} className="py-0.5 whitespace-pre-wrap break-words font-mono text-[11px] text-[#a1a1a1]">
            log: {line}
          </p>
        ))}
        {commentsSlot?.(span.callId, span.label)}
        {span.children.map((child) => (
          <SpanChatNode
            key={child.callId}
            span={child}
            depth={depth + 1}
            commentsSlot={commentsSlot}
            commentCounts={commentCounts}
            selectedCallId={selectedCallId}
            onSelectSpan={onSelectSpan}
          />
        ))}
      </div>
    </details>
  );
}

/** The whole run as a chat-like transcript (thread turns → bubbles; workflow → span turns). */
export function RunTranscript({ run, events }: { run: Run; events: RunEvent[] }) {
  const hasSpans = useMemo(() => events.some((e) => !!e.callId), [events]);
  const spans = useMemo(() => (hasSpans ? buildSpanChat(events) : []), [hasSpans, events]);
  const items = useMemo(() => {
    if (hasSpans) return [];
    return buildItems(events, null).map((item) =>
      item.kind === "agent"
        ? {
            ...item,
            run: {
              runId: item.run?.runId ?? run.id,
              ...item.run,
              runtime: item.run?.runtime ?? run.runtime,
              model: item.run?.model ?? run.model,
              status: run.status,
              error: item.run?.error ?? run.error,
              inputTokens: item.run?.inputTokens ?? run.inputTokens,
              outputTokens: item.run?.outputTokens ?? run.outputTokens,
              cacheReadTokens: item.run?.cacheReadTokens ?? run.cacheReadTokens,
              costUsd: item.run?.costUsd ?? run.costUsd,
              costSource: item.run?.costSource ?? run.costSource,
            },
          }
        : item,
    );
  }, [hasSpans, events, run]);

  if (hasSpans) {
    if (spans.length === 0) return <p className="text-sm text-muted-foreground">No spans recorded.</p>;
    return (
      <div className="flex flex-col">
        {spans.map((span) => (
          <SpanChatNode key={span.callId} span={span} depth={0} defaultOpen />
        ))}
      </div>
    );
  }

  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">No transcript events recorded.</p>;
  }
  const agent: AgentId =
    run.runtime === "claude" ? "claude" : run.runtime === "codex" ? "codex" : "meta";
  return (
    <div className="flex min-w-0 flex-col">
      {items.map((item) =>
        item.kind === "user" ? (
          <UserMessage key={item.id} item={item} />
        ) : (
          <AgentTurn key={item.id} item={item} agent={agent} />
        ),
      )}
    </div>
  );
}

/** Collapsible span trace for the Spans card — each span expands into its chat-like turn. */
export function SpanTrace({
  events,
  commentsSlot,
  commentCounts,
  selectedCallId,
  onSelectSpan,
}: {
  events: RunEvent[];
  commentsSlot?: (callId: string, label: string | null) => ReactNode;
  commentCounts?: Record<string, number>;
  selectedCallId?: string | null;
  onSelectSpan?: (callId: string) => void;
}) {
  const spans = useMemo(() => buildSpanChat(events), [events]);
  if (spans.length === 0) {
    return <p className="text-sm text-muted-foreground">No spans — this was a thread turn (events only).</p>;
  }
  return (
    <div className="flex flex-col">
      {spans.map((span) => (
        <SpanChatNode
          key={span.callId}
          span={span}
          depth={0}
          commentsSlot={commentsSlot}
          commentCounts={commentCounts}
          selectedCallId={selectedCallId}
          onSelectSpan={onSelectSpan}
        />
      ))}
    </div>
  );
}
