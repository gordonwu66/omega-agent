import type {
  QueryRunsInput,
  Run,
  RunCostSource,
  RunEvent,
  RunEventBody,
  RunStatus,
} from "@omega/contracts";
import type { Db } from "./index.js";

interface RunRow {
  id: string;
  kind: string;
  thread_id: string | null;
  workflow_id: string | null;
  workflow_name: string | null;
  workflow_version: string | null;
  eval_case: string | null;
  runtime: string | null;
  status: string;
  error: string | null;
  model: string | null;
  session_id: string | null;
  input: unknown;
  result: unknown;
  started_at: Date | null;
  ended_at: Date | null;
  created_at: Date;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_creation_tokens: number | null;
  cost_usd: number | null;
  cost_source: string | null;
}

export function toRun(row: RunRow): Run {
  return {
    id: row.id,
    kind: row.kind as Run["kind"],
    threadId: row.thread_id,
    workflowId: row.workflow_id,
    workflowName: row.workflow_name,
    workflowVersion: row.workflow_version,
    evalCase: row.eval_case,
    runtime: row.runtime,
    status: row.status as RunStatus,
    error: row.error,
    model: row.model,
    sessionId: row.session_id,
    input: row.input,
    result: row.result,
    startedAt: row.started_at?.toISOString() ?? null,
    endedAt: row.ended_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cacheReadTokens: row.cache_read_tokens,
    cacheCreationTokens: row.cache_creation_tokens,
    costUsd: row.cost_usd,
    costSource: row.cost_source as RunCostSource | null,
  };
}

/** Column list with numeric → float8 casts so the driver returns numbers. */
export function runColumns(sql: Db) {
  return sql`
    r.id, r.kind, r.thread_id, r.workflow_id, w.name as workflow_name,
    r.workflow_version, r.eval_case, r.runtime, r.status, r.error,
    r.model, r.session_id, r.input, r.result, r.started_at, r.ended_at,
    r.created_at, r.input_tokens, r.output_tokens, r.cache_read_tokens,
    r.cache_creation_tokens, r.cost_usd::float8 as cost_usd, r.cost_source
  `;
}

export interface NewRun {
  id: string;
  kind: Run["kind"];
  threadId?: string | null;
  workflowId?: string | null;
  workflowVersion?: string | null;
  evalCase?: string | null;
  runtime?: string | null;
  model?: string | null;
  input?: unknown;
}

export async function createRun(sql: Db, input: NewRun): Promise<Run> {
  await sql`
    insert into runs (id, kind, thread_id, workflow_id, workflow_version, eval_case,
                      runtime, model, input)
    values (${input.id}, ${input.kind}, ${input.threadId ?? null}, ${input.workflowId ?? null},
            ${input.workflowVersion ?? null}, ${input.evalCase ?? null},
            ${input.runtime ?? null}, ${input.model ?? null},
            ${input.input === undefined ? null : sql.json(input.input as never)})
  `;
  const run = await getRun(sql, input.id);
  if (!run) throw new Error("run insert returned no row");
  return run;
}

export async function getRun(sql: Db, id: string): Promise<Run | null> {
  const [row] = await sql<RunRow[]>`
    select ${runColumns(sql)}
    from runs r left join workflows w on w.id = r.workflow_id
    where r.id = ${id}
  `;
  return row ? toRun(row) : null;
}

export async function markRunRunning(sql: Db, id: string, sessionId?: string | null): Promise<void> {
  await sql`
    update runs
    set status = 'running', started_at = coalesce(started_at, now()),
        session_id = coalesce(${sessionId ?? null}, session_id)
    where id = ${id}
  `;
}

export async function setRunSession(sql: Db, id: string, sessionId: string): Promise<void> {
  await sql`update runs set session_id = ${sessionId} where id = ${id}`;
}

export async function finishRun(
  sql: Db,
  id: string,
  status: Extract<RunStatus, "completed" | "failed" | "aborted">,
  fields: { error?: string | null; result?: unknown },
): Promise<void> {
  await sql`
    update runs
    set status = ${status},
        error = ${fields.error ?? null},
        result = ${fields.result === undefined ? null : sql.json(fields.result as never)},
        ended_at = now()
    where id = ${id} and status in ('queued', 'running')
  `;
}

export interface RunUsageTotals {
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  costUsd: number | null;
  costSource: RunCostSource | null;
}

/** Usage is written incrementally (§6.3): an aborted run keeps what was reported. */
export async function setRunUsage(sql: Db, id: string, u: RunUsageTotals): Promise<void> {
  await sql`
    update runs
    set model = coalesce(${u.model}, model),
        input_tokens = ${u.inputTokens},
        output_tokens = ${u.outputTokens},
        cache_read_tokens = ${u.cacheReadTokens},
        cache_creation_tokens = ${u.cacheCreationTokens},
        cost_usd = ${u.costUsd},
        cost_source = ${u.costSource}
    where id = ${id}
  `;
}

export async function queryRuns(sql: Db, q: QueryRunsInput): Promise<Run[]> {
  const limit = q.limit ?? 100;
  const rows = await sql<RunRow[]>`
    select ${runColumns(sql)}
    from runs r left join workflows w on w.id = r.workflow_id
    where true
      ${q.workflow ? sql`and w.name = ${q.workflow}` : sql``}
      ${q.version ? sql`and r.workflow_version like ${q.version + "%"}` : sql``}
      ${q.since ? sql`and r.created_at >= ${q.since}` : sql``}
      ${q.before ? sql`and r.created_at < ${q.before}` : sql``}
      ${q.status ? sql`and r.status = ${q.status}` : sql``}
      ${q.threadId ? sql`and r.thread_id = ${q.threadId}` : sql``}
    order by r.created_at desc
    limit ${limit}
  `;
  return rows.map(toRun);
}

/** Boot recovery (§6): in-flight runs cannot survive a process restart. */
export async function failInFlightRuns(sql: Db): Promise<string[]> {
  const rows = await sql<{ id: string }[]>`
    update runs set status = 'failed', error = 'server restarted', ended_at = now()
    where status in ('queued', 'running')
    returning id
  `;
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------------------
// run_events
// ---------------------------------------------------------------------------

interface EventRow {
  run_id: string;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  created_at: Date;
  call_id: string | null;
  parent_call_id: string | null;
}

export function toEvent(row: EventRow): RunEvent {
  return {
    ...(row.payload as RunEventBody),
    type: row.type,
    runId: row.run_id,
    seq: row.seq,
    callId: row.call_id,
    parentCallId: row.parent_call_id,
    createdAt: row.created_at.toISOString(),
  } as RunEvent;
}

export interface EventSpanColumns {
  callId?: string | null;
  parentCallId?: string | null;
  runtime?: string | null;
  model?: string | null;
  costUsd?: number | null;
  costSource?: string | null;
  durationMs?: number | null;
  status?: string | null;
}

export async function insertEvent(
  sql: Db,
  runId: string,
  seq: number,
  body: RunEventBody,
  span: EventSpanColumns,
): Promise<Date> {
  const { type, ...payload } = body;
  const [row] = await sql<{ created_at: Date }[]>`
    insert into run_events (run_id, seq, type, payload, call_id, parent_call_id,
                            runtime, model, cost_usd, cost_source, duration_ms, status)
    values (${runId}, ${seq}, ${type}, ${sql.json(payload as never)},
            ${span.callId ?? null}, ${span.parentCallId ?? null}, ${span.runtime ?? null},
            ${span.model ?? null}, ${span.costUsd ?? null}, ${span.costSource ?? null},
            ${span.durationMs == null ? null : Math.round(span.durationMs)}, ${span.status ?? null})
    returning created_at
  `;
  return row?.created_at ?? new Date();
}

export async function maxEventSeq(sql: Db, runId: string): Promise<number> {
  const [row] = await sql<{ max: number | null }[]>`
    select max(seq)::int as max from run_events where run_id = ${runId}
  `;
  return row?.max ?? 0;
}

export async function listEvents(sql: Db, runId: string, afterSeq = 0): Promise<RunEvent[]> {
  const rows = await sql<EventRow[]>`
    select run_id, seq, type, payload, created_at, call_id, parent_call_id
    from run_events
    where run_id = ${runId} and seq > ${afterSeq}
    order by seq asc
  `;
  return rows.map(toEvent);
}
