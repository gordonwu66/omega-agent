import type { RunRuntimeId, RuntimeCapabilities, RuntimeEvent, RuntimeProbe } from "@omega/contracts";

/** One CLI invocation: a thread turn, or one agent() span. */
export interface RunSpec {
  /** Execution key — the run id for a thread turn, the call id for a span. Abort/steer target. */
  id: string;
  prompt: string;
  cwd: string;
  model?: string;
  /** Reasoning effort level, passed through to the runtime's own flag/param. */
  effort?: string;
  /** Start a new CLI session with this id (claude accepts ours; codex assigns its own). */
  sessionId?: string;
  /** Continue an existing CLI session. */
  resumeSessionId?: string;
  /**
   * Tool allowlist. `undefined` → the runtime's configured default (threads);
   * `[]` → no tools (the agent() default).
   */
  tools?: string[];
  /** Interactive thread turn: accept mid-run user messages (claude stdin, codex app-server). */
  steerable?: boolean;
  /** Extra claude flags for the meta-agent: MCP server + system prompt. */
  mcpConfig?: string;
  appendSystemPrompt?: string;
  strictMcp?: boolean;
  /** gpt harness only: expose Omega's meta-agent tools (meta thread turns, not spans). */
  harnessTools?: boolean;
  /**
   * Prior conversation for sessionless runtimes (gpt harness): replayed as the
   * model's input before this turn's prompt. CLI runtimes resume their own
   * session instead.
   */
  history?: { role: "user" | "assistant"; content: string }[];
}

export interface AgentRuntime {
  readonly id: RunRuntimeId;
  readonly capabilities: RuntimeCapabilities;
  probe(): Promise<RuntimeProbe>;
  start(spec: RunSpec): AsyncIterable<RuntimeEvent>;
  abort(id: string): Promise<void>;
  /**
   * Resolves true once the runtime has accepted the message into the active
   * turn; false when the execution is gone, finishing, or not steerable.
   */
  steer(id: string, text: string): Promise<boolean>;
}

/** Minimal async queue bridging callback-style process output to an AsyncIterable. */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private closed = false;

  push(item: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ value: item, done: false });
    else this.items.push(item);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined as never, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        const item = this.items.shift();
        if (item !== undefined) return Promise.resolve({ value: item, done: false });
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true });
        return new Promise((resolve) => this.waiters.push(resolve));
      },
      return: () => {
        this.close();
        return Promise.resolve({ value: undefined as never, done: true });
      },
    };
  }
}
