import { randomUUID } from "node:crypto";
import type { RuntimeEvent } from "@omega/contracts";
import { AsyncQueue, type AgentRuntime, type RunSpec } from "./types.js";

interface FakeExec {
  queue: AsyncQueue<RuntimeEvent>;
  aborted: boolean;
  steers: string[];
}

/**
 * Canned events with delays (SYSTEM_DESIGN §5, M2). Proves the whole run
 * lifecycle — streaming, abort, steering, reconnect replay, usage — at zero
 * cost. Also usable from workflows as `agent(p, { runtime: "fake" })`.
 *
 * Prompt directives for tests: `[fake:fail]` fails the run, `[fake:slow]`
 * stretches it to ~10s, `[fake:json]`/`[fake:bool]` shape the reply.
 */
export class FakeRuntime implements AgentRuntime {
  readonly id = "fake" as const;
  readonly capabilities = { steering: true, resume: true, usageReporting: "tokens+cost" as const };
  private execs = new Map<string, FakeExec>();

  async probe() {
    // Not a probeable runtime (tests only); the cast keeps the shared interface.
    return { id: this.id as "claude", available: true, version: "fake 1.0", error: null };
  }

  start(spec: RunSpec): AsyncIterable<RuntimeEvent> {
    const exec: FakeExec = { queue: new AsyncQueue(), aborted: false, steers: [] };
    this.execs.set(spec.id, exec);
    void this.drive(spec, exec).finally(() => {
      exec.queue.close();
      this.execs.delete(spec.id);
    });
    return exec.queue;
  }

  async abort(id: string): Promise<void> {
    const exec = this.execs.get(id);
    if (!exec) return;
    exec.aborted = true;
    exec.queue.close();
  }

  async steer(id: string, text: string): Promise<boolean> {
    const exec = this.execs.get(id);
    if (!exec || exec.aborted) return false;
    exec.steers.push(text);
    return true;
  }

  private async drive(spec: RunSpec, exec: FakeExec): Promise<void> {
    const slow = spec.prompt.includes("[fake:slow]");
    const tick = slow ? 400 : 60;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const emit = (e: RuntimeEvent) => {
      if (!exec.aborted) exec.queue.push(e);
    };

    emit({ type: "run.started", sessionId: spec.resumeSessionId ?? spec.sessionId ?? randomUUID() });
    await sleep(tick);
    emit({ type: "thinking.summary", text: "Considering the request (fake runtime)." });
    await sleep(tick);

    const toolId = `fake_tool_${randomUUID().slice(0, 8)}`;
    emit({ type: "tool.call", id: toolId, tool: "Read", input: { file_path: "README.md" } });
    await sleep(tick * 2);
    emit({ type: "tool.result", id: toolId, tool: "Read", output: "(fake file contents)", isError: false });

    let reply: string;
    if (/"score"/.test(spec.prompt) && /rubric/i.test(spec.prompt)) {
      // Judge-shaped prompt: answer as a judge so the eval loop is testable at zero cost.
      reply = JSON.stringify({ score: 0.9, reason: "fake judge verdict" });
    } else if (/\[fake:json\]|respond with (only )?(a )?json/i.test(spec.prompt)) {
      reply = JSON.stringify({ fake: true, ok: true, echo: spec.prompt.slice(0, 60) });
    } else if (/\[fake:bool\]|answer (only )?(with )?(true|yes) or (false|no)/i.test(spec.prompt)) {
      reply = "true";
    } else {
      reply = `Fake reply to: "${spec.prompt.slice(0, 120)}". This turn streamed from FakeRuntime with canned delays; nothing was spent.`;
    }

    const words = reply.split(/(?<= )/);
    let text = "";
    for (const w of words) {
      if (exec.aborted) return;
      emit({ type: "message.delta", text: w });
      text += w;
      await sleep(tick / 2);
      const steer = exec.steers.shift();
      if (steer) {
        const ack = ` [steered: ${steer}] `;
        emit({ type: "message.delta", text: ack });
        text += ack;
      }
      if (slow) await sleep(tick);
    }

    const inputTokens = Math.ceil(spec.prompt.length / 4) + 50;
    const outputTokens = Math.ceil(text.length / 4);
    emit({
      type: "run.usage",
      model: spec.model ?? "fake-model",
      inputTokens,
      outputTokens,
      cacheReadTokens: 1000,
      cacheCreationTokens: 0,
      costUsd: 0,
      costSource: "reported",
    });
    await sleep(tick);

    if (spec.prompt.includes("[fake:fail]")) {
      emit({ type: "run.failed", error: "fake failure requested by prompt" });
      return;
    }
    emit({ type: "run.completed", result: text });
  }
}
