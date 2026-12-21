import type { RuntimeEvent } from "@omega/contracts";
import { defaultGptModel, describeGptAuth, resolveGptAuth } from "./auth.js";
import { getGptMaxIterations } from "../settings.js";
import { createResponse } from "./openai.js";
import { findTool, toolDefinitions } from "./tools.js";
import { AsyncQueue, type AgentRuntime, type RunSpec } from "../runtime/types.js";

/**
 * The in-process GPT harness (SYSTEM_DESIGN §5, M9). A minimal agent loop:
 * call a GPT model with native function tools, execute the tool calls against
 * Omega's REST API, append the results, repeat. No MCP server, no CLI — the
 * loop, tool dispatch and iteration cap live here.
 *
 * The turn is capped at `OMEGA_HARNESS_MAX_ITERATIONS` model calls (default 40).
 * History is replayed from `messages` each turn (no CLI session); steering is a
 * user message injected at the next iteration.
 */

interface GptExec {
  queue: AsyncQueue<RuntimeEvent>;
  controller: AbortController;
  aborted: boolean;
  steers: string[];
}

export class GptRuntime implements AgentRuntime {
  readonly id = "gpt" as const;
  readonly capabilities = { steering: true, resume: false, usageReporting: "tokens-only" as const };
  private execs = new Map<string, GptExec>();

  async probe() {
    const auth = await describeGptAuth();
    return {
      id: this.id,
      available: auth.available,
      version: auth.available ? `harness (${auth.detail})` : null,
      error: auth.error,
    };
  }

  start(spec: RunSpec): AsyncIterable<RuntimeEvent> {
    const exec: GptExec = {
      queue: new AsyncQueue(),
      controller: new AbortController(),
      aborted: false,
      steers: [],
    };
    this.execs.set(spec.id, exec);
    void this.drive(spec, exec)
      .catch((err) => {
        if (!exec.aborted) {
          exec.queue.push({ type: "run.failed", error: err instanceof Error ? err.message : String(err) });
        }
      })
      .finally(() => {
        exec.queue.close();
        this.execs.delete(spec.id);
      });
    return exec.queue;
  }

  async abort(id: string): Promise<void> {
    const exec = this.execs.get(id);
    if (!exec) return;
    exec.aborted = true;
    exec.controller.abort();
    exec.queue.close();
  }

  async steer(id: string, text: string): Promise<boolean> {
    const exec = this.execs.get(id);
    if (!exec || exec.aborted) return false;
    exec.steers.push(text);
    return true;
  }

  private async drive(spec: RunSpec, exec: GptExec): Promise<void> {
    const emit = (event: RuntimeEvent): void => {
      if (!exec.aborted) exec.queue.push(event);
    };

    emit({ type: "run.started", sessionId: spec.sessionId ?? null });

    const auth = await resolveGptAuth();
    const model = spec.model ?? (await defaultGptModel(auth));
    const tools = spec.harnessTools ? toolDefinitions() : [];

    const input: Record<string, unknown>[] = [];
    for (const turn of spec.history ?? []) input.push({ role: turn.role, content: turn.content });
    input.push({ role: "user", content: spec.prompt });

    const totals = { input: 0, output: 0, cacheRead: 0 };
    const maxIterations = getGptMaxIterations();

    for (let iteration = 1; iteration <= maxIterations; iteration++) {
      if (exec.aborted) return;

      for (const steer of exec.steers.splice(0)) input.push({ role: "user", content: steer });

      const result = await createResponse({
        auth,
        model,
        effort: spec.effort,
        instructions: spec.appendSystemPrompt,
        input,
        tools,
        signal: exec.controller.signal,
        onTextDelta: (text) => emit({ type: "message.delta", text }),
      });

      totals.input += result.usage.inputTokens;
      totals.output += result.usage.outputTokens;
      totals.cacheRead += result.usage.cacheReadTokens;
      emit({
        type: "run.usage",
        model,
        inputTokens: totals.input,
        outputTokens: totals.output,
        cacheReadTokens: totals.cacheRead,
      });

      // Everything the model produced goes back in: messages, reasoning, and
      // function calls. Function-call outputs are appended below, in order.
      input.push(...result.output);

      const calls = result.output.filter(
        (item): item is Record<string, unknown> & { call_id: string; name: string; arguments: string } =>
          item.type === "function_call" && typeof item.call_id === "string" && typeof item.name === "string",
      );

      if (calls.length === 0) {
        emit({ type: "run.completed", result: result.text });
        return;
      }

      for (const call of calls) {
        if (exec.aborted) return;
        const parsed = parseArgs(call.arguments);
        emit({ type: "tool.call", id: call.call_id, tool: call.name, input: parsed ?? call.arguments });

        let output: string;
        let isError = false;
        const t = findTool(call.name);
        if (!t) {
          isError = true;
          output = `unknown tool "${call.name}"`;
        } else if (parsed === null) {
          isError = true;
          output = "tool arguments are not valid JSON";
        } else {
          try {
            output = await t.run(parsed, { cwd: spec.cwd, signal: exec.controller.signal });
          } catch (err) {
            isError = true;
            output = err instanceof Error ? err.message : String(err);
          }
        }

        emit({ type: "tool.result", id: call.call_id, tool: call.name, output, isError });
        input.push({ type: "function_call_output", call_id: call.call_id, output });
      }
    }

    emit({
      type: "run.failed",
      error: `iteration limit reached (${maxIterations} model calls) — stop and report where you are`,
    });
  }
}

function parseArgs(raw: unknown): Record<string, any> | null {
  if (typeof raw !== "string" || raw.trim() === "") return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : null;
  } catch {
    return null;
  }
}
