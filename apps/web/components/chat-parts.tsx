"use client";

import { Children, isValidElement, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ContentBlock, RunEvent } from "@omega/contracts";
import type { ThreadDetailDTO } from "@/lib/client-api";
import { AgentMark, agentNames, type AgentId } from "@/components/agent-identity";
import { CodeBlock } from "@/components/code-block";
import { useSmoothedText } from "@/lib/use-smoothed-text";
import { cn } from "@/lib/utils";

/**
 * Shared chat transcript pieces: event/content folding into user/agent turns
 * and the chat-like renderers (markdown, tool cards with derived diffs). Used
 * by the live chat surface and by the run trace page's chat view.
 */

export function fmtCost(costUsd: number | null | undefined, source?: string | null): string | null {
  if (costUsd == null) return null;
  return `${source === "computed" || source === "mixed" ? "~" : ""}$${costUsd < 0.01 ? costUsd.toFixed(5) : costUsd.toFixed(4)}`;
}

export function fmtTokens(n: number | null | undefined): string {
  if (n == null) return "–";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

export function stringify(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… truncated` : text;
}

export interface ToolView {
  id?: string;
  tool: string;
  input?: unknown;
  output?: unknown;
  isError?: boolean;
}

export type BlockView =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tools"; tools: ToolView[] };

export interface RunMeta {
  runId: string;
  runtime?: string | null;
  status?: string;
  error?: string | null;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  costUsd?: number | null;
  costSource?: string | null;
}

export interface UserItem {
  kind: "user";
  id: string;
  text: string;
  steer?: boolean;
}

export interface AgentItem {
  kind: "agent";
  id: string;
  blocks: BlockView[];
  run?: RunMeta;
}

export type ChatItem = UserItem | AgentItem;

export function pushTool(blocks: BlockView[], tool: ToolView) {
  const last = blocks.at(-1);
  if (last?.kind === "tools") last.tools.push(tool);
  else blocks.push({ kind: "tools", tools: [tool] });
}

/** Map persisted content blocks into the same ordered block model as the live stream. */
export function blocksFromContent(content: unknown): BlockView[] {
  const source = (Array.isArray(content) ? content : []) as ContentBlock[];
  const out: BlockView[] = [];
  const toolsById = new Map<string, ToolView>();
  for (const b of source) {
    if (b.type === "text") {
      if (b.text) out.push({ kind: "text", text: b.text });
    } else if (b.type === "thinking") {
      if (b.text) out.push({ kind: "thinking", text: b.text });
    } else if (b.type === "tool_use") {
      const tool: ToolView = { id: b.id, tool: b.name, input: b.input };
      if (b.id) toolsById.set(b.id, tool);
      pushTool(out, tool);
    } else if (b.type === "tool_result") {
      const target = b.tool_use_id ? toolsById.get(b.tool_use_id) : undefined;
      if (target) {
        target.output = b.content;
        target.isError = b.is_error;
      } else {
        pushTool(out, { id: b.tool_use_id, tool: b.name, output: b.content, isError: b.is_error });
      }
    }
  }
  return out;
}

export function userTextFromContent(content: unknown): string {
  const source = (Array.isArray(content) ? content : []) as ContentBlock[];
  return source
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

/**
 * Fold persisted history and the live event stream into chat items. Runs that
 * the live stream is reconstructing are dropped from history so a reconnect
 * never duplicates a turn.
 */
export function buildItems(events: RunEvent[], history: ThreadDetailDTO | null): ChatItem[] {
  const items: ChatItem[] = [];
  let counter = 0;
  const liveRunIds = new Set(events.map((e) => e.runId));
  const runsById = new Map((history?.runs ?? []).map((r) => [r.id, r]));

  for (const m of history?.messages ?? []) {
    if (m.role === "system") continue;
    if (m.runId && liveRunIds.has(m.runId)) continue;
    if (m.role === "user") {
      const text = userTextFromContent(m.content);
      if (text) items.push({ kind: "user", id: `h${counter++}`, text });
      continue;
    }
    const blocks = blocksFromContent(m.content);
    if (!blocks.length) continue;
    const summary = m.runId ? runsById.get(m.runId) : undefined;
    items.push({
      kind: "agent",
      id: `h${counter++}`,
      blocks,
      run: summary
        ? {
            runId: summary.id,
            runtime: summary.runtime,
            status: summary.status,
            error: summary.error,
            model: summary.model,
            inputTokens: summary.inputTokens,
            outputTokens: summary.outputTokens,
            cacheReadTokens: summary.cacheReadTokens,
            costUsd: summary.costUsd,
            costSource: summary.costSource,
          }
        : m.runId
          ? { runId: m.runId }
          : undefined,
    });
  }

  let current: AgentItem | null = null;
  const agentFor = (runId: string): AgentItem => {
    if (!current || current.run?.runId !== runId) {
      current = { kind: "agent", id: `l${counter++}`, blocks: [], run: { runId, status: "running" } };
      items.push(current);
    }
    return current;
  };

  for (const ev of events) {
    if (ev.type === "user.message") {
      current = null;
      items.push({ kind: "user", id: `l${counter++}`, text: ev.text, steer: ev.steer });
      continue;
    }
    const agent = agentFor(ev.runId);
    switch (ev.type) {
      case "run.started":
        break;
      case "message.delta": {
        const last = agent.blocks.at(-1);
        if (last?.kind === "text") last.text += ev.text;
        else agent.blocks.push({ kind: "text", text: ev.text });
        break;
      }
      case "thinking.summary":
        agent.blocks.push({ kind: "thinking", text: ev.text });
        break;
      case "tool.call":
        pushTool(agent.blocks, { id: ev.id, tool: ev.tool, input: ev.input });
        break;
      case "tool.result": {
        let matched: ToolView | undefined;
        for (let i = agent.blocks.length - 1; i >= 0 && !matched; i--) {
          const b = agent.blocks[i];
          if (b?.kind !== "tools") continue;
          matched =
            (ev.id ? b.tools.find((t) => t.id === ev.id && t.output === undefined) : undefined) ??
            [...b.tools].reverse().find((t) => t.output === undefined && t.tool === ev.tool);
        }
        if (matched) {
          matched.output = ev.output;
          matched.isError = ev.isError;
        } else {
          pushTool(agent.blocks, { id: ev.id, tool: ev.tool, output: ev.output, isError: ev.isError });
        }
        break;
      }
      case "run.usage":
        agent.run = {
          ...agent.run!,
          status: agent.run?.status ?? "running",
          model: ev.model,
          inputTokens: ev.inputTokens,
          outputTokens: ev.outputTokens,
          cacheReadTokens: ev.cacheReadTokens,
          costUsd: ev.costUsd,
          costSource: ev.costSource,
        };
        break;
      case "run.completed":
        agent.run = { ...agent.run!, status: "completed" };
        if (typeof ev.result === "string" && ev.result && !agent.blocks.some((b) => b.kind === "text")) {
          agent.blocks.push({ kind: "text", text: ev.result });
        }
        break;
      case "run.failed":
        agent.run = { ...agent.run!, status: "failed", error: ev.error };
        break;
      case "run.aborted":
        agent.run = { ...agent.run!, status: "aborted" };
        break;
    }
  }

  return items;
}

// ---------------------------------------------------------------------------
// Diffs derived from tool inputs
// ---------------------------------------------------------------------------

export type DiffLine = { kind: "+" | "−" | " "; text: string };
export interface DiffView {
  path?: string;
  lines: DiffLine[];
}

export function parseUnifiedDiff(diff: string): DiffLine[] {
  return diff
    .split("\n")
    .filter((line) => line.length > 0 && !line.startsWith("@@") && !line.startsWith("diff ") && !line.startsWith("index ") && !line.startsWith("--- ") && !line.startsWith("+++ "))
    .map<DiffLine>((line) => {
      if (line.startsWith("+")) return { kind: "+", text: line.slice(1) };
      if (line.startsWith("-")) return { kind: "−", text: line.slice(1) };
      return { kind: " ", text: line };
    });
}

export function deriveDiffs(tool: ToolView): DiffView[] {
  const input = tool.input as Record<string, unknown> | null | undefined;
  if (!input || typeof input !== "object") return [];
  const diffs: DiffView[] = [];

  const edit = (path: unknown, oldText: unknown, newText: unknown) => {
    if (typeof oldText !== "string" || typeof newText !== "string") return;
    const lines: DiffLine[] = [
      ...oldText.split("\n").map<DiffLine>((text) => ({ kind: "−", text })),
      ...newText.split("\n").map<DiffLine>((text) => ({ kind: "+", text })),
    ];
    diffs.push({ path: typeof path === "string" ? path : undefined, lines });
  };

  if (Array.isArray(input.changes)) {
    for (const raw of input.changes) {
      if (!raw || typeof raw !== "object") continue;
      const ch = raw as Record<string, unknown>;
      const path = ch.path ?? ch.file_path;
      if (typeof ch.diff === "string") {
        diffs.push({ path: typeof path === "string" ? path : undefined, lines: parseUnifiedDiff(ch.diff) });
      } else if (typeof ch.old_string === "string" || typeof ch.new_string === "string") {
        edit(path, ch.old_string ?? "", ch.new_string ?? "");
      } else if (typeof ch.old === "string" || typeof ch.new === "string") {
        edit(path, ch.old ?? "", ch.new ?? "");
      } else if (typeof ch.content === "string") {
        diffs.push({
          path: typeof path === "string" ? path : undefined,
          lines: ch.content.split("\n").map<DiffLine>((text) => ({ kind: "+", text })),
        });
      }
    }
  }

  if (typeof input.old_string === "string" || typeof input.new_string === "string") {
    edit(input.file_path ?? input.path, input.old_string ?? "", input.new_string ?? "");
  } else if (typeof input.old_str === "string" || typeof input.new_str === "string") {
    edit(input.file_path ?? input.path, input.old_str ?? "", input.new_str ?? "");
  } else if (typeof input.content === "string" && /write/i.test(tool.tool)) {
    diffs.push({
      path: typeof input.file_path === "string" ? input.file_path : undefined,
      lines: input.content.split("\n").map<DiffLine>((text) => ({ kind: "+", text })),
    });
  }

  return diffs.filter((d) => d.lines.length > 0);
}

// ---------------------------------------------------------------------------
// Transcript rendering
// ---------------------------------------------------------------------------

export const RUN_STATES: Record<string, { symbol: string; label: string }> = {
  queued: { symbol: "◌", label: "queued" },
  running: { symbol: "◌", label: "running" },
  completed: { symbol: "●", label: "completed" },
  failed: { symbol: "✕", label: "failed" },
  aborted: { symbol: "■", label: "aborted" },
};

/**
 * Status icons are drawn in SVG (same 12x12 viewBox and geometry for every
 * state) rather than font glyphs: glyph ink isn't centered in its advance box,
 * so spinning a text symbol rotates around an off-center origin and wobbles.
 */
function StateIcon({ status }: { status: string }) {
  const ring = { cx: 6, cy: 6, r: 4.25, fill: "none", stroke: "currentColor", strokeWidth: 1.5 };
  switch (status) {
    case "running":
      return (
        <svg viewBox="0 0 12 12" aria-hidden className="size-3 shrink-0 animate-spin">
          <circle {...ring} strokeDasharray="18 9" strokeLinecap="round" />
        </svg>
      );
    case "queued":
      return (
        <svg viewBox="0 0 12 12" aria-hidden className="size-3 shrink-0">
          <circle {...ring} strokeDasharray="0.1 2.2" strokeLinecap="round" />
        </svg>
      );
    case "completed":
      return (
        <svg viewBox="0 0 12 12" aria-hidden className="size-3 shrink-0">
          <circle cx={6} cy={6} r={4} fill="currentColor" />
        </svg>
      );
    case "failed":
      return (
        <svg viewBox="0 0 12 12" aria-hidden className="size-3 shrink-0">
          <path
            d="M3.5 3.5 L8.5 8.5 M8.5 3.5 L3.5 8.5"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            strokeLinecap="round"
          />
        </svg>
      );
    case "aborted":
      return (
        <svg viewBox="0 0 12 12" aria-hidden className="size-3 shrink-0">
          <rect x={3.25} y={3.25} width={5.5} height={5.5} rx={1} fill="currentColor" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 12 12" aria-hidden className="size-3 shrink-0">
          <circle {...ring} />
        </svg>
      );
  }
}

export function RunState({ status }: { status: string }) {
  const state = RUN_STATES[status] ?? { symbol: "○", label: status };
  return (
    <span aria-label={`Run status: ${state.label}`} className="inline-flex items-center gap-1 text-foreground">
      <StateIcon status={status} />
      <span>{state.label}</span>
    </span>
  );
}

export function RunMetaLine({ run }: { run: RunMeta }) {
  const hasUsage = run.inputTokens != null || run.outputTokens != null || run.cacheReadTokens != null;
  const cost = fmtCost(run.costUsd, run.costSource);
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[#a1a1a1]">
      {run.status ? <RunState status={run.status} /> : null}
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        {run.model ? <span>{run.model}</span> : null}
        {hasUsage ? (
          <span>
            in {fmtTokens(run.inputTokens)} · out {fmtTokens(run.outputTokens)}
            {run.cacheReadTokens ? ` · cache ${fmtTokens(run.cacheReadTokens)}` : ""}
          </span>
        ) : null}
        {cost ? <span>{cost}</span> : null}
        <Link
          href={`/run?id=${run.runId}`}
          className="rounded-sm underline decoration-[#282828] underline-offset-2 transition-colors hover:text-foreground hover:decoration-[#ededed] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          trace ↗
        </Link>
      </span>
    </div>
  );
}

export function DiffBlock({ diff }: { diff: DiffView }) {
  return (
    <div className="min-w-0">
      {diff.path ? (
        <div className="mb-1 break-all font-mono text-[11px] text-[#a1a1a1]">{diff.path}</div>
      ) : null}
      <div className="overflow-hidden rounded border border-border bg-black/40 py-1 font-mono text-[11px] leading-relaxed">
        {diff.lines.map((line, i) => (
          <div
            key={i}
            className={cn(
              "flex gap-2 px-2",
              line.kind === "+" && "bg-[#0f2a17] text-[#7ee787]",
              line.kind === "−" && "bg-[#2d1214] text-[#ff7b72]",
              line.kind === " " && "text-[#a1a1a1]",
            )}
          >
            <span aria-hidden className="w-3 shrink-0 select-none">
              {line.kind}
            </span>
            <span className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              {line.text || " "}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ToolEntry({ tool }: { tool: ToolView }) {
  const [open, setOpen] = useState(false);
  const diffs = useMemo(() => deriveDiffs(tool), [tool]);
  const inputText = stringify(tool.input);
  const outputText = stringify(tool.output);
  const preview = (outputText || inputText).replace(/\s+/g, " ").slice(0, 100);

  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-1.5 text-left font-mono text-xs transition-colors hover:bg-[#141414] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span aria-hidden className="w-3 shrink-0 select-none text-[#a1a1a1]">
          {open ? "▾" : "▸"}
        </span>
        <span className={cn("shrink-0", tool.isError ? "text-foreground" : "text-foreground/90")}>
          {tool.tool}
        </span>
        {tool.isError ? <span className="shrink-0 text-[#a1a1a1]">[error]</span> : null}
        {diffs.length > 0 ? (
          <span className="shrink-0 text-[#a1a1a1]">
            {diffs.length === 1 ? "1 diff" : `${diffs.length} diffs`}
          </span>
        ) : null}
        <span className="min-w-0 truncate text-[#a1a1a1]">{preview || "…"}</span>
      </button>
      {open ? (
        <div className="flex min-w-0 flex-col gap-3 border-t border-border px-3 py-3">
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-[#a1a1a1]">input</div>
            <pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-black/40 p-2 font-mono text-[11px] leading-relaxed text-[#ededed] [overflow-wrap:anywhere]">
              {inputText ? truncate(inputText, 12000) : "—"}
            </pre>
          </div>
          {diffs.map((diff, i) => (
            <DiffBlock key={i} diff={diff} />
          ))}
          <div className="min-w-0">
            <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-[#a1a1a1]">
              output{tool.isError ? " · error" : ""}
            </div>
            <pre className="max-h-[280px] overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-black/40 p-2 font-mono text-[11px] leading-relaxed text-[#a1a1a1] [overflow-wrap:anywhere]">
              {outputText ? truncate(outputText, 12000) : tool.isError ? "— (no output)" : "—"}
            </pre>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function ToolGroup({ tools }: { tools: ToolView[] }) {
  const [open, setOpen] = useState(false);
  const errors = tools.filter((t) => t.isError).length;
  const names = [...new Set(tools.map((t) => t.tool))].join(", ");
  const count = tools.length;
  return (
    <div className="min-w-0 overflow-hidden rounded border border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full min-w-0 items-center gap-2 bg-[#0c0c0c] px-3 py-1.5 text-left font-mono text-xs transition-colors hover:bg-[#141414] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span aria-hidden className="w-3 shrink-0 select-none text-[#a1a1a1]">
          {open ? "▾" : "▸"}
        </span>
        <span className="shrink-0 text-foreground">
          {count} tool call{count === 1 ? "" : "s"}
        </span>
        {errors > 0 ? <span className="shrink-0 text-[#a1a1a1]">{errors} error{errors === 1 ? "" : "s"}</span> : null}
        <span className="min-w-0 truncate text-[#a1a1a1]">{names}</span>
      </button>
      {open ? (
        <div className="divide-y divide-border border-t border-border">
          {tools.map((tool, i) => (
            <ToolEntry key={tool.id ?? i} tool={tool} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Fenced code blocks render through CodeBlock (highlight.js); inline code stays plain. */
function MarkdownPre({ children }: { children?: ReactNode }) {
  const child = Children.toArray(children).find(isValidElement);
  if (!child) return <pre>{children}</pre>;
  const props = child.props as { className?: string; children?: ReactNode };
  const language = /language-([\w-]+)/.exec(props.className ?? "")?.[1];
  const code = String(props.children ?? "").replace(/\n$/, "");
  return <CodeBlock code={code} language={language} />;
}

function TextBlock({ text }: { text: string }) {
  const content = useSmoothedText(text);
  return (
    <div className="chat-markdown">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer" />,
          pre: MarkdownPre,
        }}
      >
        {content}
      </Markdown>
    </div>
  );
}

export function AgentBlocks({ blocks }: { blocks: BlockView[] }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {blocks.map((b, i) => {
        if (b.kind === "text") {
          return <TextBlock key={i} text={b.text} />;
        }
        if (b.kind === "thinking") {
          return (
            <details key={i} className="font-mono text-xs text-[#a1a1a1]">
              <summary className="cursor-pointer select-none rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                thinking
              </summary>
              <p className="mt-1 whitespace-pre-wrap break-words border-l border-border pl-2.5 [overflow-wrap:anywhere]">
                {b.text}
              </p>
            </details>
          );
        }
        return <ToolGroup key={i} tools={b.tools} />;
      })}
    </div>
  );
}

export function UserMessage({ item }: { item: UserItem }) {
  return (
    <div className="flex min-w-0 justify-end py-2">
      <div className="max-w-[85%] min-w-0 rounded-2xl rounded-br-md bg-secondary px-4 py-2.5">
        {item.steer ? (
          <div className="mb-0.5 font-mono text-[10px] uppercase tracking-wider text-[#a1a1a1]">steer</div>
        ) : null}
        <p className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">
          {item.text}
        </p>
      </div>
    </div>
  );
}

export function AgentTurn({ item, agent }: { item: AgentItem; agent: AgentId }) {
  const runtime = item.run?.runtime;
  const speaker = agent !== "meta" && (runtime === "claude" || runtime === "codex" || runtime === "gpt")
    ? runtime
    : agent;
  return (
    <div className="group flex min-w-0 gap-3 py-3">
      <AgentMark agent={speaker} />
      <div className="min-w-0 flex-1">
        <div className="mb-1 font-mono text-[11px] uppercase tracking-wider text-[#a1a1a1]">
          {agentNames[speaker]}
        </div>
        {item.blocks.length > 0 ? <AgentBlocks blocks={item.blocks} /> : null}
        {item.run?.error ? (
          <p className="mt-2 whitespace-pre-wrap break-words font-mono text-xs text-foreground [overflow-wrap:anywhere]">
            <span className="text-[#a1a1a1]">error: </span>
            {item.run.error}
          </p>
        ) : null}
        {item.run ? <RunMetaLine run={item.run} /> : null}
      </div>
    </div>
  );
}

