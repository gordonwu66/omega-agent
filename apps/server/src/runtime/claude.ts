import type { RuntimeEvent } from "@omega/contracts";
import { env } from "../env.js";
import { logger } from "../logger.js";
import { killCli, spawnCli } from "./process.js";
import { probeRuntime } from "./probe.js";
import { AsyncQueue, type AgentRuntime, type RunSpec } from "./types.js";

/**
 * `claude -p` adapter (SYSTEM_DESIGN §5). Mapper built from a captured
 * stream-json run of claude 2.1.347 — not from documentation.
 *
 * Always runs with `--input-format stream-json`: the prompt goes in over stdin
 * (no argv length limit), stdin stays open for steering until the `result`
 * event, then closes so the CLI exits. A steering message sent mid-turn is
 * folded into the same turn and yields a single `result` (spike, M3).
 */

interface ClaudeExec {
  stdin: NodeJS.WritableStream | null;
  done: boolean;
}

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

export class ClaudeRuntime implements AgentRuntime {
  readonly id = "claude" as const;
  readonly capabilities = { steering: true, resume: true, usageReporting: "tokens+cost" as const };
  private execs = new Map<string, ClaudeExec>();

  probe() {
    return probeRuntime("claude");
  }

  buildArgs(spec: RunSpec): string[] {
    const args = [
      "-p",
      "--output-format", "stream-json",
      "--input-format", "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--permission-mode", env.claudePermissionMode,
    ];
    if (spec.resumeSessionId) args.push("--resume", spec.resumeSessionId);
    else if (spec.sessionId) args.push("--session-id", spec.sessionId);
    if (spec.model) args.push("--model", spec.model);
    if (spec.effort) args.push("--effort", spec.effort);

    if (spec.tools === undefined) {
      args.push("--allowedTools", env.claudeAllowedTools.join(","));
    } else if (spec.tools.length === 0) {
      args.push("--tools", "");
    } else {
      // MCP tool names (mcp__server__tool) are not built-ins; only allowlist them.
      const builtins = spec.tools.filter((t) => !t.startsWith("mcp__"));
      args.push("--tools", builtins.length ? builtins.join(",") : "");
      args.push("--allowedTools", spec.tools.join(","));
    }
    if (spec.mcpConfig) args.push("--mcp-config", spec.mcpConfig);
    if (spec.strictMcp) args.push("--strict-mcp-config");
    if (spec.appendSystemPrompt) args.push("--append-system-prompt", spec.appendSystemPrompt);
    return args;
  }

  start(spec: RunSpec): AsyncIterable<RuntimeEvent> {
    const queue = new AsyncQueue<RuntimeEvent>();
    const exec: ClaudeExec = { stdin: null, done: false };
    this.execs.set(spec.id, exec);

    const toolNames = new Map<string, string>();
    const totals = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
    let model: string | null = spec.model ?? null;
    // What we asked for (e.g. a nexus alias like `auto[1m]`); modelUsage keys
    // are the requested id, not the upstream model that actually served it.
    let requestedModel: string | null = spec.model ?? null;
    let sawTerminal = false;

    const onLine = (line: string) => {
      let ev: Record<string, any>;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      // Subagent (Task) internals stream with a parent_tool_use_id; the trace
      // shows only the top-level conversation.
      if (ev.parent_tool_use_id) return;

      switch (ev.type) {
        case "system":
          if (ev.subtype === "init") {
            if (typeof ev.model === "string") {
              requestedModel = ev.model;
              model = ev.model;
            }
            queue.push({ type: "run.started", sessionId: ev.session_id ?? spec.sessionId ?? null });
          }
          return;

        case "stream_event": {
          const e = ev.event ?? {};
          if (e.type === "message_start" && e.message?.model) model = e.message.model;
          if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) {
            queue.push({ type: "message.delta", text: e.delta.text });
          }
          if (e.type === "message_delta" && e.usage) {
            const u = e.usage as Usage;
            totals.input += u.input_tokens ?? 0;
            totals.output += u.output_tokens ?? 0;
            totals.cacheRead += u.cache_read_input_tokens ?? 0;
            totals.cacheCreation += u.cache_creation_input_tokens ?? 0;
            queue.push({
              type: "run.usage",
              model,
              inputTokens: totals.input,
              outputTokens: totals.output,
              cacheReadTokens: totals.cacheRead,
              cacheCreationTokens: totals.cacheCreation,
            });
          }
          return;
        }

        case "assistant": {
          if (ev.message?.model) model = ev.message.model;
          for (const block of ev.message?.content ?? []) {
            if (block.type === "tool_use") {
              toolNames.set(block.id, block.name);
              queue.push({ type: "tool.call", id: block.id, tool: block.name, input: block.input });
            } else if (block.type === "thinking" && typeof block.thinking === "string" && block.thinking.trim()) {
              queue.push({ type: "thinking.summary", text: block.thinking });
            }
          }
          return;
        }

        case "user": {
          const content = ev.message?.content;
          if (!Array.isArray(content)) return;
          for (const block of content) {
            if (block.type !== "tool_result") continue;
            queue.push({
              type: "tool.result",
              id: block.tool_use_id,
              tool: toolNames.get(block.tool_use_id) ?? "unknown",
              output: flattenToolContent(block.content),
              isError: Boolean(block.is_error),
            });
          }
          return;
        }

        case "result": {
          sawTerminal = true;
          exec.done = true;
          const u = (ev.usage ?? {}) as Usage;
          const costModel = pickModel(ev.modelUsage, requestedModel) ?? model;
          queue.push({
            type: "run.usage",
            model: costModel,
            inputTokens: u.input_tokens ?? totals.input,
            outputTokens: u.output_tokens ?? totals.output,
            cacheReadTokens: u.cache_read_input_tokens ?? totals.cacheRead,
            cacheCreationTokens: u.cache_creation_input_tokens ?? totals.cacheCreation,
            ...(typeof ev.total_cost_usd === "number"
              ? { costUsd: ev.total_cost_usd, costSource: "reported" as const }
              : {}),
          });
          if (ev.is_error || ev.subtype !== "success") {
            const detail = typeof ev.result === "string" && ev.result ? ev.result : (ev.errors ?? []).join("; ");
            queue.push({ type: "run.failed", error: detail || `claude ended with ${ev.subtype}` });
          } else {
            queue.push({ type: "run.completed", result: ev.result ?? "" });
          }
          exec.stdin?.end();
          return;
        }
      }
    };

    let cli: ReturnType<typeof spawnCli>;
    try {
      cli = spawnCli(spec.id, "claude", this.buildArgs(spec), { cwd: spec.cwd, stdin: "pipe" }, onLine);
    } catch (err) {
      queue.push({ type: "run.failed", error: err instanceof Error ? err.message : String(err) });
      queue.close();
      this.execs.delete(spec.id);
      return queue;
    }
    exec.stdin = cli.child.stdin;
    cli.child.stdin?.on("error", () => {});
    writeUserMessage(cli.child.stdin, spec.prompt);
    // Non-steerable runs (workflow spans) will never send more input.
    if (!spec.steerable) cli.child.stdin?.end();

    void cli.closed.then((code) => {
      if (!sawTerminal) {
        const tail = cli.stderrTail();
        queue.push({
          type: "run.failed",
          error: tail ? lastLines(tail, 6) : `claude exited with code ${code} before a result`,
        });
      }
      exec.done = true;
      this.execs.delete(spec.id);
      queue.close();
    });

    return queue;
  }

  async abort(id: string): Promise<void> {
    await killCli(id);
  }

  async steer(id: string, text: string): Promise<boolean> {
    const exec = this.execs.get(id);
    if (!exec || exec.done || !exec.stdin || (exec.stdin as any).writableEnded) return false;
    writeUserMessage(exec.stdin, text);
    return true;
  }
}

function writeUserMessage(stdin: NodeJS.WritableStream | null, text: string): void {
  if (!stdin) return;
  try {
    stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
  } catch (err) {
    logger.warn({ err }, "claude stdin write failed");
  }
}

function flattenToolContent(content: unknown): unknown {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const texts = content.map((c: any) => (c?.type === "text" ? c.text : null));
    if (texts.every((t) => typeof t === "string")) return texts.join("\n");
  }
  return content;
}

/**
 * The model that cost the most is the one the turn "ran on". Skip the
 * requested id: a router alias (e.g. nexus `auto[1m]`) appears in modelUsage
 * under the alias rather than the upstream model the stream reported.
 */
function pickModel(modelUsage: unknown, requestedModel: string | null): string | null {
  if (!modelUsage || typeof modelUsage !== "object") return null;
  let best: string | null = null;
  let bestCost = -1;
  for (const [name, u] of Object.entries(modelUsage as Record<string, { costUSD?: number }>)) {
    if (name === requestedModel) continue;
    const c = u?.costUSD ?? 0;
    if (c > bestCost) {
      best = name;
      bestCost = c;
    }
  }
  return best;
}

function lastLines(text: string, n: number): string {
  return text.split("\n").slice(-n).join("\n");
}
