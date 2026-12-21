import type { Server as SocketServer } from "socket.io";
import {
  RUN_EVENT_CHANNEL,
  RUN_STATUS_CHANNEL,
  type RunCostSource,
  type RunEvent,
  type RunEventBody,
  type RunStatus,
  type RunStatusPayload,
  type Usage,
} from "@omega/contracts";
import { insertEvent, maxEventSeq, setRunUsage, type Db, type EventSpanColumns } from "@omega/db";
import { logger } from "../logger.js";

let io: SocketServer | null = null;

export function setSocketServer(server: SocketServer): void {
  io = server;
}

export function runRoom(runId: string): string {
  return `run:${runId}`;
}

export function broadcastThreadUpdated(threadId: string, title: string): void {
  io?.emit("thread.updated", { threadId, title });
}

export function broadcastStatus(runId: string, status: RunStatus, error: string | null = null): void {
  const payload: RunStatusPayload = { runId, status, error };
  io?.to(runRoom(runId)).emit(RUN_STATUS_CHANNEL, payload);
  io?.emit("runs.changed", payload);
}

/**
 * One writer per run (SYSTEM_DESIGN §2, §6): appends are serialized, so `seq`
 * is monotonic and the socket broadcast order equals the persisted order.
 * Insert happens before emit — a client that misses a live event will always
 * find it on replay.
 */
export class RunWriter {
  private chain: Promise<unknown>;
  private seq = 0;

  constructor(
    private readonly sql: Db,
    readonly runId: string,
  ) {
    this.chain = maxEventSeq(sql, runId).then((s) => {
      this.seq = s;
    });
  }

  append(body: RunEventBody, span: EventSpanColumns = {}): Promise<RunEvent> {
    const next = this.chain.then(async () => {
      const seq = ++this.seq;
      const createdAt = await insertEvent(this.sql, this.runId, seq, body, span);
      const event = {
        ...body,
        runId: this.runId,
        seq,
        callId: span.callId ?? null,
        parentCallId: span.parentCallId ?? null,
        createdAt: createdAt.toISOString(),
      } as RunEvent;
      io?.to(runRoom(this.runId)).emit(RUN_EVENT_CHANNEL, event);
      return event;
    });
    // Keep the chain alive past a failed insert; surface the error to the caller.
    this.chain = next.catch((err) => logger.error({ err, runId: this.runId }, "event append failed"));
    return next;
  }

  async flush(): Promise<void> {
    await this.chain;
  }
}

/**
 * Usage aggregation (§5, §10). `run.usage` events are cumulative snapshots
 * per scope (the thread turn, or one span); run totals are the sum of the
 * latest snapshot of each scope. Written to `runs` incrementally, so an
 * aborted run keeps whatever was reported.
 */
export class UsageTracker {
  private scopes = new Map<string, Usage>();

  constructor(
    private readonly sql: Db,
    private readonly runId: string,
  ) {}

  snapshot(scope: string): Usage | undefined {
    return this.scopes.get(scope);
  }

  async record(scope: string, usage: Usage): Promise<void> {
    const prev = this.scopes.get(scope);
    // A later snapshot without cost must not erase a cost already reported.
    const merged: Usage =
      usage.costUsd === undefined && prev?.costUsd !== undefined
        ? { ...usage, costUsd: prev.costUsd, costSource: prev.costSource }
        : usage;
    this.scopes.set(scope, merged);
    await setRunUsage(this.sql, this.runId, this.totals());
  }

  totals() {
    let input = 0, output = 0, cacheRead = 0, cacheCreation = 0, cost = 0;
    let anyCost = false;
    const sources = new Set<string>();
    const models = new Set<string>();
    for (const u of this.scopes.values()) {
      input += u.inputTokens;
      output += u.outputTokens;
      cacheRead += u.cacheReadTokens ?? 0;
      cacheCreation += u.cacheCreationTokens ?? 0;
      if (u.costUsd !== undefined) {
        anyCost = true;
        cost += u.costUsd;
        if (u.costSource) sources.add(u.costSource);
      }
      if (u.model) models.add(u.model);
    }
    const costSource: RunCostSource | null =
      sources.size === 0 ? null : sources.size > 1 ? "mixed" : ([...sources][0] as RunCostSource);
    return {
      model: models.size === 0 ? null : models.size === 1 ? [...models][0]! : "mixed",
      inputTokens: this.scopes.size ? input : null,
      outputTokens: this.scopes.size ? output : null,
      cacheReadTokens: this.scopes.size ? cacheRead : null,
      cacheCreationTokens: this.scopes.size ? cacheCreation : null,
      costUsd: anyCost ? Number(cost.toFixed(6)) : null,
      costSource,
    };
  }
}

// ---------------------------------------------------------------------------
// Active runs: abort / steer targets
// ---------------------------------------------------------------------------

export interface ActiveRun {
  runId: string;
  kind: "thread" | "workflow";
  threadId: string | null;
  abort(reason?: string): Promise<void>;
  steer?(text: string): Promise<boolean>;
}

export const activeRuns = new Map<string, ActiveRun>();

export function activeThreadRun(threadId: string): ActiveRun | undefined {
  for (const r of activeRuns.values()) if (r.threadId === threadId) return r;
  return undefined;
}
