import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { abortError } from "./semaphore.js";

/**
 * The `agent()` SDK (IDEA.md §SDK surface, SYSTEM_DESIGN §2, §6).
 *
 * A workflow is a script plus its span log. `workflow.js` default-exports an
 * async function; it receives a context with `agent`, `span`, `log` and its
 * input, and its return value is the run's output (never its score).
 *
 * Span attribution uses AsyncLocalStorage, so nested and concurrent calls get
 * the right `parentCallId` without the script declaring anything. The host
 * (the Omega server) supplies the actual runtime execution, semaphores and
 * event persistence — this package never spawns a CLI itself.
 */

export type AgentRuntime = "claude" | "codex" | "gpt" | "fake";
export type AgentFormat = "text" | "json" | "bool";

export interface AgentOptions {
  /** Default "claude". "fake" is the zero-cost FakeRuntime. */
  runtime?: AgentRuntime;
  model?: string;
  /** "json" parses the reply into `json`; "bool" parses into `json` as boolean. */
  format?: AgentFormat;
  /**
   * claude: built-in tool allowlist. codex: a sandbox switch — empty is
   * read-only, any non-empty list is workspace-write. Default none.
   */
  tools?: string[];
  /**
   * Defaults to the run's own work directory (`workDir`, under artifactsDir).
   * Relative paths resolve against it and are created on demand. Never point
   * a writing agent at `dir`: it is the version's shared snapshot.
   */
  cwd?: string;
  /** Reasoning effort, passed to `claude --effort` / codex `model_reasoning_effort`. */
  effort?: string;
  timeoutMs?: number;
  /** Human-readable label, shown in the trace and used to group spend. */
  label?: string;
}

export interface AgentResult {
  text: string;
  json?: unknown;
  spanId: string;
  costUsd: number | null;
  durationMs: number;
  /** Template literals get the text: `${await agent(...)}`. */
  toString(): string;
}

/** What the host needs to execute one agent() span. */
export interface SpanRequest {
  callId: string;
  parentCallId: string | null;
  kind: "agent" | "judge";
  label: string | null;
  runtime: AgentRuntime;
  model: string | null;
  prompt: string;
  tools: string[];
  cwd: string;
  effort: string | null;
  timeoutMs: number | null;
}

export interface SpanOutcome {
  text: string;
  costUsd: number | null;
  durationMs: number;
}

export type SpanEvent =
  | { type: "span.started"; label: string | null; kind: "group"; runtime: null; model: null; prompt: null }
  | {
      type: "span.ended";
      status: "completed" | "failed" | "aborted";
      output?: unknown;
      error?: string;
      runtime: null;
      model: null;
      costUsd: null;
      costSource: null;
      durationMs: number;
    }
  | { type: "log"; message: string };

export interface WorkflowHost {
  /** Run one agent() span to completion; reject on failure/abort/timeout. */
  runSpan(req: SpanRequest, signal: AbortSignal): Promise<SpanOutcome>;
  /** Persist a non-agent event (group spans, logs) with span scope. */
  emit(event: SpanEvent, scope: { callId: string | null; parentCallId: string | null }): Promise<void>;
  /**
   * Called after an agent span's text is parsed for `format`. A parse failure
   * is recorded on the span as a failure note.
   */
  onFormatError?(callId: string, error: string): Promise<void>;
}

interface RunContext {
  runId: string;
  host: WorkflowHost;
  dir: string;
  /** Default agent cwd: per run, so agents never write into the shared snapshot. */
  workDir: string;
  signal: AbortSignal;
  /** Current span — parent of any agent() call made beneath it. */
  callId: string | null;
}

const als = new AsyncLocalStorage<RunContext>();

function current(fn: string): RunContext {
  const ctx = als.getStore();
  if (!ctx) throw new Error(`${fn}() called outside a workflow run`);
  return ctx;
}

const FORMAT_SUFFIX: Record<Exclude<AgentFormat, "text">, string> = {
  json: "\n\nRespond with only a JSON value — no prose, no code fences.",
  bool: "\n\nAnswer with only true or false.",
};

export async function agent(prompt: string, opts: AgentOptions = {}): Promise<AgentResult> {
  return callAgent(prompt, opts, "agent");
}

/** Internal: judge spans are agent spans tagged for the trace and for spend breakdown. */
export async function judgeAgent(prompt: string, opts: AgentOptions = {}): Promise<AgentResult> {
  return callAgent(prompt, opts, "judge");
}

async function callAgent(prompt: string, opts: AgentOptions, kind: "agent" | "judge"): Promise<AgentResult> {
  const ctx = current("agent");
  if (ctx.signal.aborted) throw abortError(ctx.signal);
  if (typeof prompt !== "string" || !prompt.trim()) throw new Error("agent() needs a non-empty prompt string");

  const format = opts.format ?? "text";
  if (opts.effort !== undefined && !/^[a-z]{1,32}$/.test(opts.effort)) {
    throw new Error(`agent() effort must be a lowercase level such as "low" or "high", not ${JSON.stringify(opts.effort)}`);
  }
  // An absolute cwd belongs to the script; anything else lives in the run's work dir.
  let cwd = opts.cwd ?? "";
  if (!path.isAbsolute(cwd)) {
    cwd = path.resolve(ctx.workDir, cwd);
    await mkdir(cwd, { recursive: true });
  }
  const callId = `call_${randomUUID().slice(0, 12)}`;
  const req: SpanRequest = {
    callId,
    parentCallId: ctx.callId,
    kind,
    label: opts.label ?? null,
    runtime: opts.runtime ?? "claude",
    model: opts.model ?? null,
    prompt: format === "text" ? prompt : prompt + FORMAT_SUFFIX[format],
    tools: opts.tools ?? [],
    cwd,
    effort: opts.effort ?? null,
    timeoutMs: opts.timeoutMs ?? null,
  };

  const outcome = await ctx.host.runSpan(req, ctx.signal);
  const result: AgentResult = {
    text: outcome.text,
    spanId: callId,
    costUsd: outcome.costUsd,
    durationMs: outcome.durationMs,
    toString() {
      return this.text;
    },
  };
  if (format !== "text") {
    try {
      result.json = format === "json" ? parseJsonReply(outcome.text) : parseBoolReply(outcome.text);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await ctx.host.onFormatError?.(callId, message);
      throw new Error(`agent(${opts.label ?? callId}) format "${format}": ${message}`);
    }
  }
  return result;
}

/**
 * Group span: agent() calls inside `fn` get this span as their parent. Use it
 * to label phases ("critics", "synthesis") so the trace and spend breakdown
 * read like the script.
 */
export async function span<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const ctx = current("span");
  const callId = `group_${randomUUID().slice(0, 12)}`;
  const scope = { callId, parentCallId: ctx.callId };
  const started = Date.now();
  await ctx.host.emit({ type: "span.started", label, kind: "group", runtime: null, model: null, prompt: null }, scope);
  try {
    const out = await als.run({ ...ctx, callId }, fn);
    await ctx.host.emit(endGroup("completed", started), scope);
    return out;
  } catch (err) {
    await ctx.host.emit(
      { ...endGroup(ctx.signal.aborted ? "aborted" : "failed", started), error: err instanceof Error ? err.message : String(err) },
      scope,
    );
    throw err;
  }
}

function endGroup(status: "completed" | "failed" | "aborted", started: number): Extract<SpanEvent, { type: "span.ended" }> {
  return { type: "span.ended", status, runtime: null, model: null, costUsd: null, costSource: null, durationMs: Date.now() - started };
}

/** Trace note, emitted as a `log` run event under the current span. */
export function log(message: unknown): void {
  const ctx = als.getStore();
  if (!ctx) return;
  const text = typeof message === "string" ? message : JSON.stringify(message);
  void ctx.host.emit({ type: "log", message: text }, { callId: ctx.callId, parentCallId: null });
}

export interface WorkflowContext {
  input: unknown;
  agent: typeof agent;
  span: typeof span;
  log: typeof log;
  runId: string;
  version: string;
  /** The workflow directory (repo, or a snapshot of an older version). */
  dir: string;
  /** Per-run output directory (gitignored). */
  artifactsDir: string;
  /** Per-run agent working directory (`artifactsDir/work`): the default agent() cwd. */
  workDir: string;
  /** Read a file relative to the workflow directory, e.g. "knowledge/rubric.md". */
  readFile(rel: string): Promise<string>;
  signal: AbortSignal;
}

export type WorkflowFn = (ctx: WorkflowContext) => unknown;

export interface ExecuteOptions {
  fn: WorkflowFn;
  input: unknown;
  runId: string;
  version: string;
  dir: string;
  artifactsDir: string;
  /** Default `artifactsDir/work`. */
  workDir?: string;
  host: WorkflowHost;
  signal: AbortSignal;
}

/** The per-run default agent cwd. */
export function runWorkDir(artifactsDir: string): string {
  return path.join(artifactsDir, "work");
}

/** Run a workflow function with the span context installed. */
export function executeWorkflow(opts: ExecuteOptions): Promise<unknown> {
  const workDir = opts.workDir ?? runWorkDir(opts.artifactsDir);
  const ctx: RunContext = { runId: opts.runId, host: opts.host, dir: opts.dir, workDir, signal: opts.signal, callId: null };
  const wctx: WorkflowContext = {
    input: opts.input,
    agent,
    span,
    log,
    runId: opts.runId,
    version: opts.version,
    dir: opts.dir,
    artifactsDir: opts.artifactsDir,
    workDir,
    readFile: (rel) => readFile(path.resolve(opts.dir, rel), "utf8"),
    signal: opts.signal,
  };
  return als.run(ctx, async () => opts.fn(wctx));
}

/** Run arbitrary code (e.g. eval judges) inside an existing run's span context. */
export function withRunContext<T>(
  opts: { runId: string; host: WorkflowHost; dir: string; workDir: string; signal: AbortSignal },
  fn: () => Promise<T>,
): Promise<T> {
  return als.run({ ...opts, callId: null }, fn);
}

export function parseJsonReply(text: string): unknown {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    /* fall through */
  }
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence?.[1]) {
    try {
      return JSON.parse(fence[1].trim());
    } catch {
      /* fall through */
    }
  }
  const start = t.search(/[[{]/);
  if (start >= 0) {
    const open = t[start];
    const close = open === "{" ? "}" : "]";
    const end = t.lastIndexOf(close);
    if (end > start) {
      try {
        return JSON.parse(t.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
  }
  throw new Error(`reply is not JSON: ${t.slice(0, 120)}`);
}

export function parseBoolReply(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[*_`."']/g, "");
  if (/^(true|yes)\b/.test(t)) return true;
  if (/^(false|no)\b/.test(t)) return false;
  throw new Error(`reply is not a boolean: ${text.slice(0, 80)}`);
}

export { Semaphore, abortError } from "./semaphore.js";
export * as gitOps from "./git.js";
export * from "./evals.js";
