import type {
  ContentBlock,
  Message,
  RunStatus,
  SidebarSection,
  SidebarThreads,
  Thread,
  ThreadDetail,
  ThreadFacets,
  ThreadKindFilter,
  ThreadListItem,
  ThreadListPage,
  ThreadListQuery,
  ThreadRunSummary,
} from "@omega/contracts";
import type { Db } from "./index.js";
import { clampPageLimit, decodeCursor, encodeCursor, likePattern } from "./paging.js";

interface ThreadRow {
  id: string;
  title: string;
  runtime: string;
  kind: string;
  session_id: string | null;
  workspace_dir: string;
  folder: string | null;
  workflow_name: string | null;
  created_at: Date;
  updated_at: Date;
}

interface MessageRow {
  id: string;
  thread_id: string;
  role: string;
  content: unknown;
  run_id: string | null;
  created_at: Date;
}

function toThread(row: ThreadRow): Thread {
  return {
    id: row.id,
    title: row.title,
    runtime: row.runtime as Thread["runtime"],
    kind: row.kind as Thread["kind"],
    sessionId: row.session_id,
    workspaceDir: row.workspace_dir,
    folder: row.folder,
    workflowName: row.workflow_name,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    threadId: row.thread_id,
    role: row.role as Message["role"],
    content: row.content,
    runId: row.run_id,
    createdAt: row.created_at.toISOString(),
  };
}

interface ThreadRunAgg {
  runCount: number;
  totalCostUsd: number | null;
  lastRunStatus: string | null;
  lastRunAt: string | null;
}

/** Run aggregates for a set of threads (one query — used on each list page). */
async function threadRunAggregates(sql: Db, ids: string[]): Promise<Map<string, ThreadRunAgg>> {
  if (ids.length === 0) return new Map();
  const rows = await sql<
    { thread_id: string; run_count: number; total_cost_usd: number | null; last_run_status: string | null; last_run_at: Date | null }[]
  >`
    select thread_id,
           count(*)::int as run_count,
           sum(cost_usd)::float8 as total_cost_usd,
           (array_agg(status order by created_at desc))[1] as last_run_status,
           max(created_at) as last_run_at
    from runs
    where thread_id in ${sql(ids)}
    group by thread_id
  `;
  return new Map(
    rows.map((r) => [
      r.thread_id,
      {
        runCount: r.run_count,
        totalCostUsd: r.total_cost_usd,
        lastRunStatus: r.last_run_status,
        lastRunAt: r.last_run_at?.toISOString() ?? null,
      },
    ]),
  );
}

function toListItem(row: ThreadRow, aggs: Map<string, ThreadRunAgg>): ThreadListItem {
  const agg = aggs.get(row.id);
  return {
    ...toThread(row),
    runCount: agg?.runCount ?? 0,
    totalCostUsd: agg?.totalCostUsd ?? null,
    lastRunStatus: (agg?.lastRunStatus ?? null) as RunStatus | null,
    lastRunAt: agg?.lastRunAt ?? null,
  };
}

function kindClause(sql: Db, kind: ThreadKindFilter) {
  if (kind === "chat") return sql`and t.kind = 'chat'`;
  if (kind === "meta") return sql`and t.kind = 'meta'`;
  return sql``;
}

async function threadFacets(sql: Db, kind: ThreadKindFilter, pat: string | null): Promise<ThreadFacets> {
  const rows = await sql<{ folder: string | null; count: number }[]>`
    select t.folder, count(*)::int as count
    from threads t
    where true
      ${kindClause(sql, kind)}
      ${pat ? sql`and t.title ilike ${pat} escape '\\'` : sql``}
    group by t.folder
  `;
  const folders = rows
    .filter((r) => r.folder !== null)
    .map((r) => ({ folder: r.folder as string, count: r.count }))
    .sort((a, b) => b.count - a.count);
  return {
    folders,
    defaultCount: rows.find((r) => r.folder === null)?.count ?? 0,
    total: rows.reduce((n, r) => n + r.count, 0),
  };
}

interface ThreadKeyset {
  /** Whether the last row was a meta thread (sort: meta first). */
  m: boolean;
  /** updated_at of the last row. */
  u: string;
  /** id of the last row. */
  i: string;
}

/** GET /threads — kind/folder/search filters, keyset pagination, workspace facets. */
export async function listThreadsPage(sql: Db, input: ThreadListQuery): Promise<ThreadListPage> {
  const limit = clampPageLimit(input.limit);
  const cur = input.cursor ? decodeCursor<ThreadKeyset>(input.cursor) : null;
  const pat = input.q ? likePattern(input.q) : null;
  const rows = await sql<ThreadRow[]>`
    select t.*
    from threads t
    where true
      ${kindClause(sql, input.kind)}
      ${input.folder === "default"
        ? sql`and t.folder is null`
        : input.folder
          ? sql`and t.folder = ${input.folder}`
          : sql``}
      ${pat ? sql`and t.title ilike ${pat} escape '\\'` : sql``}
      ${cur
        ? sql`and ((t.kind = 'meta') < ${cur.m}
                 or ((t.kind = 'meta') = ${cur.m} and (t.updated_at, t.id) < (${cur.u}, ${cur.i})))`
        : sql``}
    order by (t.kind = 'meta') desc, t.updated_at desc, t.id desc
    limit ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const [aggs, facets] = await Promise.all([
    threadRunAggregates(sql, pageRows.map((r) => r.id)),
    threadFacets(sql, input.kind, pat),
  ]);
  const last = pageRows[pageRows.length - 1];
  return {
    items: pageRows.map((row) => toListItem(row, aggs)),
    nextCursor:
      hasMore && last
        ? encodeCursor({ m: last.kind === "meta", u: last.updated_at.toISOString(), i: last.id })
        : null,
    facets,
  };
}

export const SIDEBAR_PER_SECTION = 4;

/**
 * GET /threads/sidebar — bounded sidebar sections: the most recent `perSection`
 * threads per folder (default workspace last) plus totals, and the meta section.
 */
export async function listSidebarThreads(sql: Db, perSection = SIDEBAR_PER_SECTION): Promise<SidebarThreads> {
  const [ranked, totals, metaRows, metaCount] = await Promise.all([
    sql<ThreadRow[]>`
      select * from (
        select t.*, row_number() over (partition by t.folder order by t.updated_at desc, t.id desc) as rn
        from threads t
        where t.kind <> 'meta'
      ) ranked
      where rn <= ${perSection}
    `,
    sql<{ folder: string | null; total: number }[]>`
      select folder, count(*)::int as total from threads where kind <> 'meta' group by folder
    `,
    sql<ThreadRow[]>`
      select * from threads where kind = 'meta' order by updated_at desc, id desc limit ${perSection}
    `,
    sql<{ total: number }[]>`select count(*)::int as total from threads where kind = 'meta'`,
  ]);
  const aggs = await threadRunAggregates(sql, [...ranked, ...metaRows].map((r) => r.id));

  const byFolder = new Map<string | null, ThreadRow[]>();
  for (const row of ranked) {
    const key = row.folder ?? null;
    const list = byFolder.get(key);
    if (list) list.push(row);
    else byFolder.set(key, [row]);
  }
  const sections: SidebarSection[] = [...byFolder.entries()]
    .sort((a, b) => {
      const aDefault = a[0] === null;
      const bDefault = b[0] === null;
      if (aDefault !== bDefault) return aDefault ? 1 : -1;
      return (b[1][0]?.updated_at.getTime() ?? 0) - (a[1][0]?.updated_at.getTime() ?? 0);
    })
    .map(([folder, list]) => ({
      folder,
      total: totals.find((t) => (t.folder ?? null) === folder)?.total ?? list.length,
      threads: list.map((row) => toListItem(row, aggs)),
    }));

  return {
    meta: { total: metaCount[0]?.total ?? 0, threads: metaRows.map((row) => toListItem(row, aggs)) },
    sections,
  };
}

export async function getThread(sql: Db, id: string): Promise<ThreadDetail | null> {
  const [thread] = await sql<ThreadRow[]>`select * from threads where id = ${id}`;
  if (!thread) return null;
  const messages = await sql<MessageRow[]>`
    select * from messages where thread_id = ${id} order by created_at asc, role desc
  `;
  const runs = await sql<RunSummaryRow[]>`
    select id, status, error, runtime, model, input_tokens, output_tokens,
           cache_read_tokens, cache_creation_tokens, cost_usd::float8 as cost_usd,
           cost_source, created_at
    from runs where thread_id = ${id} order by created_at asc
  `;
  return {
    ...toThread(thread),
    messages: messages.map(toMessage),
    runs: runs.map(toRunSummary),
  };
}

interface RunSummaryRow {
  id: string;
  status: string;
  error: string | null;
  runtime: string | null;
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read_tokens: number | null;
  cache_creation_tokens: number | null;
  cost_usd: number | null;
  cost_source: string | null;
  created_at: Date;
}

function toRunSummary(r: RunSummaryRow): ThreadRunSummary {
  return {
    id: r.id,
    status: r.status as RunStatus,
    error: r.error,
    runtime: r.runtime,
    model: r.model,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    cacheReadTokens: r.cache_read_tokens,
    cacheCreationTokens: r.cache_creation_tokens,
    costUsd: r.cost_usd,
    costSource: r.cost_source as ThreadRunSummary["costSource"],
    createdAt: r.created_at.toISOString(),
  };
}

export async function getThreadRow(sql: Db, id: string): Promise<Thread | null> {
  const [thread] = await sql<ThreadRow[]>`select * from threads where id = ${id}`;
  return thread ? toThread(thread) : null;
}

export async function setThreadSession(sql: Db, id: string, sessionId: string | null): Promise<void> {
  await sql`update threads set session_id = ${sessionId}, updated_at = now() where id = ${id}`;
}

export async function setThreadTitle(sql: Db, id: string, title: string): Promise<void> {
  await sql`update threads set title = ${title} where id = ${id}`;
}

export async function touchThread(sql: Db, id: string): Promise<void> {
  await sql`update threads set updated_at = now() where id = ${id}`;
}

export async function insertMessage(
  sql: Db,
  input: { threadId: string; role: Message["role"]; content: ContentBlock[]; runId: string | null },
): Promise<void> {
  await sql`
    insert into messages (thread_id, role, content, run_id)
    values (${input.threadId}, ${input.role}, ${sql.json(input.content as never)}, ${input.runId})
  `;
}

export async function listThreadMessages(sql: Db, threadId: string): Promise<Message[]> {
  const rows = await sql<MessageRow[]>`
    select * from messages where thread_id = ${threadId} order by created_at asc, role desc
  `;
  return rows.map(toMessage);
}

export interface NewThread {
  id: string;
  title: string;
  runtime: Thread["runtime"];
  kind: Thread["kind"];
  workspaceDir: string;
  folder: string | null;
  workflowName?: string | null;
}

export async function createThread(sql: Db, input: NewThread): Promise<Thread> {
  const [row] = await sql<ThreadRow[]>`
    insert into threads (id, title, runtime, kind, workspace_dir, folder, workflow_name)
    values (${input.id}, ${input.title}, ${input.runtime}, ${input.kind}, ${input.workspaceDir}, ${input.folder}, ${input.workflowName ?? null})
    returning *
  `;
  if (!row) throw new Error("insert returned no row");
  return toThread(row);
}

export async function deleteThread(sql: Db, id: string): Promise<boolean> {
  const rows = await sql`delete from threads where id = ${id} returning id`;
  return rows.length > 0;
}
