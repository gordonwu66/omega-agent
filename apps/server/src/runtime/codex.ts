import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RuntimeEvent } from "@omega/contracts";
import { env } from "../env.js";
import { killCli, spawnCli } from "./process.js";
import { probeRuntime } from "./probe.js";
import { CodexAppServerSession } from "./codex-app-server.js";
import { AsyncQueue, type AgentRuntime, type RunSpec } from "./types.js";

/**
 * Codex adapter (SYSTEM_DESIGN §5).
 *
 * - Steerable runs (interactive thread turns) go through `codex app-server`
 *   (see codex-app-server.ts): native `turn/steer`, `turn/interrupt`, resume.
 * - Non-steerable runs (workflow agent() spans) keep `codex exec --json`,
 *   unchanged and abort-only.
 *
 * `codex exec --json` adapter (M3.5):
 *
 * Mapper verified against a captured run of codex-cli 0.177.4 (2026-12-15):
 *   thread.started {thread_id}
 *   item.started / item.completed {item: {type, …}}
 *     agent_message {text, phase: "commentary" | "final_answer"}
 *     command_execution {command, aggregated_output, exit_code, status}
 *   turn.completed {usage: {input_tokens, cached_input_tokens, cache_write_input_tokens,
 *                           output_tokens, reasoning_output_tokens}}
 *
 * Notes from the capture:
 * - `agent_message` appears per phase: commentary → thinking.summary,
 *   final_answer → message.delta / result.
 * - input_tokens INCLUDES cached tokens; cached is broken out separately.
 * - `codex exec` is non-interactive: approval requests are rejected
 *   immediately, so no `-a` flag exists anymore and none is needed.
 * - exec has no mid-run input → abort only. Tokens only → cost computed from
 *   model_pricing (`costSource: computed`), "unknown" when the model has no
 *   pricing row.
 * - The model is not in the event stream; fall back to ~/.codex/config.toml.
 */
export class CodexRuntime implements AgentRuntime {
  readonly id = "codex" as const;
  readonly capabilities = { steering: true, resume: true, usageReporting: "tokens-only" as const };

  private sessions = new Map<string, CodexAppServerSession>();

  probe() {
    return probeRuntime("codex");
  }

  /** Tools for codex are a sandbox level, not an allowlist (IDEA.md). */
  private sandbox(spec: RunSpec) {
    return spec.tools && spec.tools.length === 0 ? ("read-only" as const) : env.codexSandbox;
  }

  buildArgs(spec: RunSpec): string[] {
    const args = ["exec", "--json", "--skip-git-repo-check"];
    if (spec.model) args.push("--model", spec.model);
    if (spec.effort) args.push("-c", `model_reasoning_effort="${spec.effort}"`);
    if (spec.resumeSessionId) {
      args.push("resume", spec.resumeSessionId, spec.prompt);
    } else {
      args.push("--cd", spec.cwd, "--sandbox", this.sandbox(spec), spec.prompt);
    }
    return args;
  }

  start(spec: RunSpec): AsyncIterable<RuntimeEvent> {
    return spec.steerable ? this.startAppServer(spec) : this.startExec(spec);
  }

  private startAppServer(spec: RunSpec): AsyncIterable<RuntimeEvent> {
    const session = new CodexAppServerSession(spec, { sandbox: this.sandbox(spec), defaultModel: configuredModel() });
    this.sessions.set(spec.id, session);
    session.start();
    const sessions = this.sessions;
    return {
      async *[Symbol.asyncIterator]() {
        try {
          yield* session.events;
        } finally {
          if (sessions.get(spec.id) === session) sessions.delete(spec.id);
        }
      },
    };
  }

  private startExec(spec: RunSpec): AsyncIterable<RuntimeEvent> {
    const queue = new AsyncQueue<RuntimeEvent>();
    const model = spec.model ?? configuredModel();
    let finalAnswer = "";
    let commentary = "";
    let sawTerminal = false;

    const usage = (u: Record<string, number | undefined>) => {
      const input = u.input_tokens ?? 0;
      const cached = u.cached_input_tokens ?? 0;
      queue.push({
        type: "run.usage",
        model,
        // OpenAI semantics: cached tokens are a subset of input tokens.
        inputTokens: Math.max(0, input - cached),
        outputTokens: (u.output_tokens ?? 0) + (u.reasoning_output_tokens ?? 0),
        cacheReadTokens: cached,
        cacheCreationTokens: u.cache_write_input_tokens ?? 0,
      });
    };

    const item = (it: Record<string, any>, phase: "started" | "completed") => {
      const id = String(it.id ?? "");
      switch (it.type) {
        case "agent_message":
          if (phase !== "completed" || typeof it.text !== "string") return;
          if (it.phase === "final_answer") {
            queue.push({ type: "message.delta", text: (finalAnswer ? "\n\n" : "") + it.text });
            finalAnswer = it.text;
          } else if (it.text && it.text !== commentary) {
            commentary = it.text;
            queue.push({ type: "thinking.summary", text: it.text });
          }
          return;
        case "command_execution":
          if (phase === "started")
            queue.push({ type: "tool.call", id, tool: "shell", input: { command: it.command } });
          else
            queue.push({
              type: "tool.result",
              id,
              tool: "shell",
              output: it.aggregated_output ?? "",
              isError: typeof it.exit_code === "number" ? it.exit_code !== 0 : it.status === "failed",
            });
          return;
        case "file_change":
          if (phase === "completed") {
            queue.push({ type: "tool.call", id, tool: "apply_patch", input: { changes: it.changes } });
            queue.push({ type: "tool.result", id, tool: "apply_patch", output: it.status ?? "", isError: it.status === "failed" });
          }
          return;
        case "mcp_tool_call": {
          const tool = `mcp__${it.server}__${it.tool}`;
          if (phase === "started") queue.push({ type: "tool.call", id, tool, input: it.arguments });
          else queue.push({ type: "tool.result", id, tool, output: it.result ?? it.error ?? null, isError: it.status === "failed" });
          return;
        }
        case "web_search": {
          // item.started carries a placeholder (`query: ""`, `action: {type: "other"}`);
          // the real query and results arrive on item.completed.
          if (phase !== "completed") return;
          const action = (it.action ?? {}) as Record<string, any>;
          const query = action.query ?? it.query ?? "";
          const input =
            action.type === "open_page"
              ? { url: action.url ?? null }
              : action.type === "find_in_page"
                ? { url: action.url ?? null, pattern: action.pattern ?? null }
                : { query };
          const results = Array.isArray(it.results) ? (it.results as Record<string, any>[]) : [];
          const output = results
            .map((r) => `${r.title ?? r.url ?? ""}${r.url ? ` (${r.url})` : ""}${r.snippet ? `\n${r.snippet}` : ""}`)
            .join("\n\n");
          queue.push({ type: "tool.call", id, tool: "web_search", input });
          queue.push({ type: "tool.result", id, tool: "web_search", output, isError: false });
          return;
        }
        case "error":
          if (phase === "completed") queue.push({ type: "thinking.summary", text: `error: ${it.message}` });
          return;
      }
    };

    const onLine = (line: string) => {
      let ev: Record<string, any>;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      switch (ev.type) {
        case "thread.started":
          queue.push({ type: "run.started", sessionId: ev.thread_id ?? null });
          return;
        case "turn.started":
          return;
        case "item.started":
          if (ev.item) item(ev.item, "started");
          return;
        case "item.completed":
          if (ev.item) item(ev.item, "completed");
          return;
        case "turn.completed":
          if (ev.usage) usage(ev.usage);
          sawTerminal = true;
          queue.push({ type: "run.completed", result: finalAnswer });
          return;
        case "turn.failed":
          sawTerminal = true;
          queue.push({ type: "run.failed", error: ev.error?.message ?? "codex turn failed" });
          return;
        case "error":
          // Transient stream errors are followed by turn.failed; record as a note.
          queue.push({ type: "thinking.summary", text: `codex error: ${ev.message ?? "unknown"}` });
          return;
      }
    };

    let cli: ReturnType<typeof spawnCli>;
    try {
      cli = spawnCli(spec.id, "codex", this.buildArgs(spec), { cwd: spec.cwd }, onLine);
    } catch (err) {
      queue.push({ type: "run.failed", error: err instanceof Error ? err.message : String(err) });
      queue.close();
      return queue;
    }
    void cli.closed.then((code) => {
      if (!sawTerminal) {
        const tail = cli.stderrTail();
        queue.push({ type: "run.failed", error: tail ? tail.split("\n").slice(-6).join("\n") : `codex exited with code ${code}` });
      }
      queue.close();
    });
    return queue;
  }

  async abort(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (session) await session.interrupt();
    else await killCli(id);
  }

  async steer(id: string, text: string): Promise<boolean> {
    const session = this.sessions.get(id);
    return session ? session.steer(text) : false;
  }
}

/** codex records no model in its stream; fall back to ~/.codex/config.toml. */
function configuredModel(): string | null {
  try {
    const toml = readFileSync(path.join(os.homedir(), ".codex", "config.toml"), "utf8");
    const m = /^\s*model\s*=\s*"([^"]+)"/m.exec(toml);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}
