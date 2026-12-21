import type { RuntimeEvent } from "@omega/contracts";
import { logger } from "../logger.js";
import { killCli, spawnCli, type SpawnedCli } from "./process.js";
import { AsyncQueue, type RunSpec } from "./types.js";

/**
 * One interactive codex turn over `codex app-server` (JSON-RPC over stdio).
 *
 * Unlike `codex exec`, the app server accepts input while a turn runs, so
 * thread turns get native steering (`turn/steer`) and a clean interrupt
 * (`turn/interrupt`). One app-server process per Omega run: it is spawned,
 * drives exactly one turn, and exits — concurrent threads never share a
 * process, session, or steering target.
 *
 * Protocol verified against codex-cli 0.177.4 (2026-12-17, live spike):
 *   → initialize {clientInfo}            ← {userAgent, codexHome, …}
 *   → initialized (notification)
 *   → thread/start {cwd, model, sandbox, approvalPolicy} | thread/resume {threadId, …}
 *                                        ← {thread: {id}, model, …}
 *   → turn/start {threadId, input, model?, effort?}   ← {turn: {id, status}}
 *   → turn/steer {threadId, expectedTurnId, input}    ← {turnId} | error -32600 "no active turn to steer"
 *   → turn/interrupt {threadId, turnId}               ← {} then turn/completed status "interrupted"
 *   notifications: item/started, item/completed, item/agentMessage/delta,
 *     item/commandExecution/outputDelta, thread/tokenUsage/updated
 *     {turnId, tokenUsage: {total, last}}, error {error, willRetry}, turn/completed {turn}
 *
 * Notes from the spike:
 * - `thread/resume` loads sessions created by `codex exec`, so existing
 *   Omega codex threads keep their history.
 * - An accepted steer shows up as a `userMessage` item at the next model-call
 *   boundary of the same turn. Omega persists the steer itself on accept, so
 *   userMessage items are ignored here (exactly once).
 * - tokenUsage `total` is thread-cumulative (resume replays the old total);
 *   per-turn usage is the sum of `last` for notifications tagged with our turn.
 */

interface Pending {
  resolve: (result: any) => void;
  reject: (err: Error) => void;
}

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export interface AppServerOptions {
  sandbox: "read-only" | "workspace-write" | "danger-full-access";
  /** Fallback when the server does not report a model. */
  defaultModel: string | null;
}

export class CodexAppServerSession {
  readonly events = new AsyncQueue<RuntimeEvent>();
  private cli: SpawnedCli | null = null;
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private threadId: string | null = null;
  private turnId: string | null = null;
  private turnReady: Promise<string | null>;
  private resolveTurn!: (id: string | null) => void;
  private done = false;
  private model: string | null;

  // Mapping state
  private finalAnswer = "";
  private phases = new Map<string, string | null>();
  private streamed = new Map<string, string>();
  private commandOutput = new Map<string, string>();
  private usage = { input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 };
  private lastError: string | null = null;

  constructor(
    private readonly spec: RunSpec,
    private readonly opts: AppServerOptions,
  ) {
    this.model = spec.model ?? opts.defaultModel;
    this.turnReady = new Promise((r) => (this.resolveTurn = r));
  }

  start(): void {
    try {
      this.cli = spawnCli(this.spec.id, "codex", ["app-server"], { cwd: this.spec.cwd, stdin: "pipe" }, (l) => this.onLine(l));
    } catch (err) {
      this.fail(err instanceof Error ? err.message : String(err));
      this.events.close();
      return;
    }
    const cli = this.cli;
    cli.child.stdin?.on("error", () => {});
    void cli.closed.then((code) => {
      for (const p of this.pending.values()) p.reject(new Error("codex app-server exited"));
      this.pending.clear();
      if (!this.done) {
        const tail = cli.stderrTail();
        this.fail(this.lastError ?? (tail ? tail.split("\n").slice(-6).join("\n") : `codex app-server exited with code ${code}`));
      }
      this.resolveTurn(null);
      this.events.close();
    });
    void this.run().catch((err) => {
      if (this.done) return;
      this.fail(err instanceof Error ? err.message : String(err));
      this.shutdown();
    });
  }

  /** Resolves true once codex accepted the input into the active turn. */
  async steer(text: string): Promise<boolean> {
    if (this.done) return false;
    const turnId = await this.turnReady;
    if (!turnId || this.done || !this.threadId) return false;
    try {
      await this.request("turn/steer", { threadId: this.threadId, expectedTurnId: turnId, input: [textInput(text)] });
      return true;
    } catch (err) {
      logger.debug({ err, id: this.spec.id }, "codex steer rejected");
      return false;
    }
  }

  /** Interrupt the active turn, then make sure the process is gone. */
  async interrupt(): Promise<void> {
    const cli = this.cli;
    if (!cli) return;
    if (!this.done && this.threadId && this.turnId) {
      try {
        await withTimeout(this.request("turn/interrupt", { threadId: this.threadId, turnId: this.turnId }), 3_000);
        await withTimeout(cli.closed, 3_000);
      } catch {
        /* fall through to kill */
      }
    }
    await killCli(this.spec.id);
  }

  // -------------------------------------------------------------------------

  private async run(): Promise<void> {
    await this.request("initialize", {
      clientInfo: { name: "omega", title: "Omega", version: "0.0.0" },
      capabilities: null,
    });
    this.notify("initialized");

    const threadParams = {
      cwd: this.spec.cwd,
      sandbox: this.opts.sandbox,
      // Omega runs are unattended: never ask, the sandbox is the boundary.
      approvalPolicy: "never",
      ...(this.spec.model ? { model: this.spec.model } : {}),
    };
    const res = this.spec.resumeSessionId
      ? await this.request("thread/resume", { threadId: this.spec.resumeSessionId, excludeTurns: true, ...threadParams })
      : await this.request("thread/start", threadParams);
    this.threadId = String(res?.thread?.id ?? this.spec.resumeSessionId ?? "");
    if (!this.threadId) throw new Error("codex app-server returned no thread id");
    if (typeof res?.model === "string" && res.model) this.model = res.model;
    this.events.push({ type: "run.started", sessionId: this.threadId });

    try {
      const turn = await this.request("turn/start", {
        threadId: this.threadId,
        input: [textInput(this.spec.prompt)],
        ...(this.spec.model ? { model: this.spec.model } : {}),
        ...(this.spec.effort ? { effort: this.spec.effort } : {}),
      });
      this.turnId = String(turn?.turn?.id ?? "") || null;
    } finally {
      this.resolveTurn(this.turnId);
    }
    if (!this.turnId) throw new Error("codex app-server returned no turn id");
  }

  private onLine(line: string): void {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const hasId = msg.id !== undefined && msg.id !== null;
    if (hasId && !msg.method) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new RpcError(msg.error.code ?? -1, msg.error.message ?? "codex rpc error"));
      else p.resolve(msg.result);
      return;
    }
    if (hasId && msg.method) return this.onServerRequest(msg.id, msg.method);
    if (msg.method) this.onNotification(msg.method, msg.params ?? {});
  }

  /** Unattended: decline every approval, refuse anything else. */
  private onServerRequest(id: number | string, method: string): void {
    switch (method) {
      case "item/commandExecution/requestApproval":
      case "item/fileChange/requestApproval":
        return this.respond(id, { decision: "decline" });
      case "applyPatchApproval":
      case "execCommandApproval":
        return this.respond(id, { decision: "denied" });
      default:
        this.write({ id, error: { code: -32601, message: `omega does not handle ${method}` } });
    }
  }

  private onNotification(method: string, p: Record<string, any>): void {
    if (p.threadId && this.threadId && p.threadId !== this.threadId) return;
    // Ignore stragglers from earlier turns (e.g. usage replayed on resume).
    const ours = !p.turnId || p.turnId === this.turnId;
    switch (method) {
      case "item/started":
        if (ours && p.item) this.item(p.item, "started");
        return;
      case "item/completed":
        if (ours && p.item) this.item(p.item, "completed");
        return;
      case "item/agentMessage/delta":
        if (ours) this.agentDelta(String(p.itemId), String(p.delta ?? ""));
        return;
      case "item/commandExecution/outputDelta":
        if (ours) this.commandOutput.set(String(p.itemId), (this.commandOutput.get(String(p.itemId)) ?? "") + String(p.delta ?? ""));
        return;
      case "thread/tokenUsage/updated":
        if (this.turnId && p.turnId === this.turnId && p.tokenUsage?.last) this.addUsage(p.tokenUsage.last);
        return;
      case "model/rerouted":
        if (ours && typeof p.toModel === "string") this.model = p.toModel;
        return;
      case "error": {
        const message = p.error?.message ?? "unknown";
        if (p.willRetry) this.events.push({ type: "thinking.summary", text: `codex error (retrying): ${message}` });
        else this.lastError = message;
        return;
      }
      case "turn/completed": {
        const turn = p.turn ?? {};
        if (this.turnId && turn.id !== this.turnId) return;
        this.done = true;
        if (turn.status === "completed") {
          this.events.push({ type: "run.completed", result: this.finalAnswer });
        } else if (turn.status === "interrupted") {
          this.events.push({ type: "run.failed", error: "codex turn interrupted" });
        } else {
          this.events.push({ type: "run.failed", error: turn.error?.message ?? this.lastError ?? `codex turn ${turn.status ?? "failed"}` });
        }
        this.shutdown();
        return;
      }
    }
  }

  private agentDelta(itemId: string, delta: string): void {
    if (!delta) return;
    const phase = this.phases.get(itemId) ?? null;
    if (phase === "commentary") return; // emitted whole on completion as thinking
    const prev = this.streamed.get(itemId);
    if (prev === undefined && this.finalAnswer) delta = `\n\n${delta}`;
    this.streamed.set(itemId, (prev ?? "") + delta);
    this.events.push({ type: "message.delta", text: delta });
  }

  private item(it: Record<string, any>, phase: "started" | "completed"): void {
    const id = String(it.id ?? "");
    switch (it.type) {
      case "agentMessage": {
        if (phase === "started") {
          this.phases.set(id, it.phase ?? null);
          return;
        }
        const text = typeof it.text === "string" ? it.text : "";
        const kind = it.phase ?? this.phases.get(id) ?? null;
        if (kind === "commentary") {
          if (text.trim()) this.events.push({ type: "thinking.summary", text });
        } else {
          // Streamed already → only fill in what deltas missed.
          if (!this.streamed.has(id) && text) {
            this.events.push({ type: "message.delta", text: (this.finalAnswer ? "\n\n" : "") + text });
          }
          if (text) this.finalAnswer = text;
        }
        this.phases.delete(id);
        this.streamed.delete(id);
        return;
      }
      case "reasoning": {
        if (phase !== "completed") return;
        const summary = (Array.isArray(it.summary) ? it.summary : []).filter((s: unknown) => typeof s === "string" && s.trim());
        if (summary.length) this.events.push({ type: "thinking.summary", text: summary.join("\n\n") });
        return;
      }
      case "commandExecution":
        if (phase === "started") {
          this.events.push({ type: "tool.call", id, tool: "shell", input: { command: it.command } });
        } else {
          const output = it.aggregatedOutput ?? this.commandOutput.get(id) ?? "";
          this.commandOutput.delete(id);
          this.events.push({
            type: "tool.result",
            id,
            tool: "shell",
            output,
            isError: typeof it.exitCode === "number" ? it.exitCode !== 0 : it.status === "failed" || it.status === "declined",
          });
        }
        return;
      case "fileChange":
        if (phase === "completed") {
          this.events.push({ type: "tool.call", id, tool: "apply_patch", input: { changes: it.changes } });
          this.events.push({
            type: "tool.result",
            id,
            tool: "apply_patch",
            output: it.status ?? "",
            isError: it.status === "failed" || it.status === "declined",
          });
        }
        return;
      case "mcpToolCall": {
        const tool = `mcp__${it.server}__${it.tool}`;
        if (phase === "started") this.events.push({ type: "tool.call", id, tool, input: it.arguments });
        else this.events.push({ type: "tool.result", id, tool, output: it.result ?? it.error ?? null, isError: it.status === "failed" });
        return;
      }
      case "dynamicToolCall":
        if (phase === "started") this.events.push({ type: "tool.call", id, tool: String(it.tool), input: it.arguments });
        else this.events.push({ type: "tool.result", id, tool: String(it.tool), output: it.contentItems ?? null, isError: it.success === false });
        return;
      case "webSearch":
        // The query is only final on completion.
        if (phase === "completed") {
          this.events.push({ type: "tool.call", id, tool: "web_search", input: { query: it.query, action: it.action ?? null } });
          this.events.push({ type: "tool.result", id, tool: "web_search", output: it.results ?? "", isError: false });
        }
        return;
      case "contextCompaction":
        if (phase === "completed") this.events.push({ type: "thinking.summary", text: "Context compacted." });
        return;
      // userMessage: steers are persisted by Omega on accept; the prompt by the executor.
    }
  }

  private addUsage(last: Record<string, number | undefined>): void {
    this.usage.input += last.inputTokens ?? 0;
    this.usage.cached += last.cachedInputTokens ?? 0;
    this.usage.cacheWrite += last.cacheWriteInputTokens ?? 0;
    this.usage.output += last.outputTokens ?? 0;
    this.usage.reasoning += last.reasoningOutputTokens ?? 0;
    // Same semantics as the exec adapter: cached tokens are a subset of input.
    this.events.push({
      type: "run.usage",
      model: this.model,
      inputTokens: Math.max(0, this.usage.input - this.usage.cached),
      outputTokens: this.usage.output + this.usage.reasoning,
      cacheReadTokens: this.usage.cached,
      cacheCreationTokens: this.usage.cacheWrite,
    });
  }

  private fail(error: string): void {
    if (this.done) return;
    this.done = true;
    this.events.push({ type: "run.failed", error });
  }

  /** Close stdin so the server exits; kill it if it lingers. */
  private shutdown(): void {
    this.done = true;
    this.resolveTurn(null);
    try {
      this.cli?.child.stdin?.end();
    } catch {
      /* already closed */
    }
    const cli = this.cli;
    if (!cli) return;
    const timer = setTimeout(() => void killCli(this.spec.id), 5_000);
    timer.unref?.();
    void cli.closed.then(() => clearTimeout(timer));
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      if (!this.write({ id, method, params })) {
        this.pending.delete(id);
        reject(new Error("codex app-server stdin closed"));
      }
    });
  }

  private notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  private respond(id: number | string, result: unknown): void {
    this.write({ id, result });
  }

  private write(msg: unknown): boolean {
    const stdin = this.cli?.child.stdin;
    if (!stdin || stdin.writableEnded || stdin.destroyed) return false;
    try {
      stdin.write(JSON.stringify(msg) + "\n");
      return true;
    } catch (err) {
      logger.warn({ err }, "codex app-server stdin write failed");
      return false;
    }
  }
}

function textInput(text: string) {
  return { type: "text", text, text_elements: [] };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}
