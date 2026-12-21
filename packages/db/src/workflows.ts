import type {
  Comment,
  CommentKind,
  ReviewItem,
  ReviewListPage,
  ReviewVerdict,
  Run,
  Score,
  ScoreSource,
  SettingsInfo,
  WorkflowListSort,
  WorkflowListStatus,
} from "@omega/contracts";
import type { Db } from "./index.js";
import { clampPageLimit, decodeCursor, encodeCursor, likePattern } from "./paging.js";
import { runColumns, toRun } from "./runs.js";

// ---------------------------------------------------------------------------
// workflows
// ---------------------------------------------------------------------------

export interface WorkflowRow {
  id: string;
  name: string;
  path: string;
  title: string | null;
  description: string | null;
  createdAt: string;
}

interface WfRow {
  id: string;
  name: string;
  path: string;
  title: string | null;
  description: string | null;
  created_at: Date;
}

function toWf(r: WfRow): WorkflowRow {
  return {
    id: r.id,
    name: r.name,
    path: r.path,
    title: r.title,
    description: r.description,
    createdAt: r.created_at.toISOString(),
  };
}

export async function insertWorkflow(
  sql: Db,
  w: { name: string; path: string; title?: string | null; description?: string | null },
): Promise<WorkflowRow> {
  const [row] = await sql<WfRow[]>`
    insert into workflows (name, path, title, description)
    values (${w.name}, ${w.path}, ${w.title ?? null}, ${w.description ?? null})
    returning *
  `;
  if (!row) throw new Error("workflow insert returned no row");
  return toWf(row);
}

/** Insert a workflow row, or update its path if it already exists (disk is canonical). */
export async function ensureWorkflowRow(
  sql: Db,
  w: { name: string; path: string; title?: string | null; description?: string | null },
): Promise<WorkflowRow> {
  const [row] = await sql<WfRow[]>`
    insert into workflows (name, path, title, description)
    values (${w.name}, ${w.path}, ${w.title ?? null}, ${w.description ?? null})
    on conflict (name) do update set path = excluded.path
    returning *
  `;
  if (!row) throw new Error("workflow upsert returned no row");
  return toWf(row);
}

export async function getWorkflowByName(sql: Db, name: string): Promise<WorkflowRow | null> {
  const [row] = await sql<WfRow[]>`select * from workflows where name = ${name}`;
  return row ? toWf(row) : null;
}

export async function listWorkflowRows(sql: Db): Promise<WorkflowRow[]> {
  const rows = await sql<WfRow[]>`select * from workflows order by created_at desc`;
  return rows.map(toWf);
}

export interface WorkflowListInput {
  /** Case-insensitive substring match on name, title, or description. */
  q?: string;
  /** Filter by the last run's status ("never" matches workflows with no runs). */
  status?: WorkflowListStatus;
  sort?: WorkflowListSort;
  dir?: "asc" | "desc";
  cursor?: string | null;
  limit?: number;
}

/** GET /workflows page: search + (created_at, id) keyset pagination. DB only. */
export async function listWorkflowRowsPage(
  sql: Db,
  input: WorkflowListInput,
): Promise<{ rows: WorkflowRow[]; nextCursor: string | null }> {
  const limit = clampPageLimit(input.limit);
  const cur = input.cursor ? decodeCursor<{ c: string; i: string }>(input.cursor) : null;
  const pat = input.q ? likePattern(input.q) : null;
  const rows = await sql<WfRow[]>`
    select * from workflows w
    where true
      ${pat
        ? sql`and (w.name ilike ${pat} escape '\\' or w.title ilike ${pat} escape '\\' or w.description ilike ${pat} escape '\\')`
        : sql``}
      ${cur ? sql`and (w.created_at, w.id) < (${cur.c}, ${cur.i})` : sql``}
    order by w.created_at desc, w.id desc
    limit ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  return {
    rows: page.map(toWf),
    nextCursor: hasMore && last ? encodeCursor({ c: last.created_at.toISOString(), i: last.id }) : null,
  };
}

export interface WorkflowRunAggregate {
  workflowId: string;
  runCount: number;
  totalCostUsd: number | null;
  lastRunStatus: Run["status"] | null;
  lastRunAt: string | null;
}

/** Run aggregates per workflow; pass `ids` to scope the scan to one list page. */
export async function workflowRunAggregates(sql: Db, ids?: string[]): Promise<Map<string, WorkflowRunAggregate>> {
  const rows = await sql<
    { workflow_id: string; run_count: number; total_cost_usd: number | null; last_run_status: string | null; last_run_at: Date | null }[]
  >`
    select workflow_id,
           count(*)::int as run_count,
           sum(cost_usd)::float8 as total_cost_usd,
           (array_agg(status order by created_at desc))[1] as last_run_status,
           max(created_at) as last_run_at
    from runs where workflow_id is not null
      ${ids ? sql`and workflow_id in ${sql(ids)}` : sql``}
    group by workflow_id
  `;
  return new Map(
    rows.map((r) => [
      r.workflow_id,
      {
        workflowId: r.workflow_id,
        runCount: r.run_count,
        totalCostUsd: r.total_cost_usd,
        lastRunStatus: r.last_run_status as Run["status"] | null,
        lastRunAt: r.last_run_at?.toISOString() ?? null,
      },
    ]),
  );
}

/** Mean score per source over all runs of one version. */
export async function meanScoresForVersion(
  sql: Db,
  workflowId: string,
  version: string,
): Promise<Partial<Record<ScoreSource, number>>> {
  const rows = await sql<{ source: ScoreSource; mean: number }[]>`
    select s.source, avg(s.value)::float8 as mean
    from scores s join runs r on r.id = s.run_id
    where r.workflow_id = ${workflowId} and r.workflow_version = ${version}
    group by s.source
  `;
  return Object.fromEntries(rows.map((r) => [r.source, r.mean]));
}

// ---------------------------------------------------------------------------
// Version metrics inputs (compare_versions)
// ---------------------------------------------------------------------------

export interface SpanEndRow {
  runId: string;
  callId: string;
  label: string | null;
  kind: string | null;
  runtime: string | null;
  model: string | null;
  costUsd: number | null;
  costSource: string | null;
  durationMs: number | null;
  status: string | null;
}

export async function versionRuns(sql: Db, workflowId: string, version: string): Promise<Run[]> {
  const rows = await sql`
    select ${runColumns(sql)}
    from runs r left join workflows w on w.id = r.workflow_id
    where r.workflow_id = ${workflowId} and r.workflow_version = ${version}
    order by r.created_at asc
  `;
  return rows.map((r) => toRun(r as never));
}

export async function versionSpanEnds(sql: Db, workflowId: string, version: string): Promise<SpanEndRow[]> {
  const rows = await sql<
    {
      run_id: string; call_id: string; label: string | null; kind: string | null; runtime: string | null;
      model: string | null; cost_usd: number | null; cost_source: string | null; duration_ms: number | null; status: string | null;
    }[]
  >`
    select e.run_id, e.call_id, s.payload->>'label' as label, s.payload->>'kind' as kind,
           e.runtime, e.model, e.cost_usd::float8 as cost_usd, e.cost_source, e.duration_ms, e.status
    from run_events e
    join runs r on r.id = e.run_id
    left join run_events s on s.run_id = e.run_id and s.call_id = e.call_id and s.type = 'span.started'
    where r.workflow_id = ${workflowId} and r.workflow_version = ${version}
      and e.type = 'span.ended'
  `;
  return rows.map((r) => ({
    runId: r.run_id,
    callId: r.call_id,
    label: r.label,
    kind: r.kind,
    runtime: r.runtime,
    model: r.model,
    costUsd: r.cost_usd,
    costSource: r.cost_source,
    durationMs: r.duration_ms,
    status: r.status,
  }));
}

// ---------------------------------------------------------------------------
// scores
// ---------------------------------------------------------------------------

interface ScoreRow {
  id: string;
  run_id: string;
  source: string;
  scorer: string | null;
  eval_case: string | null;
  value: number;
  note: string | null;
  created_at: Date;
}

function toScore(r: ScoreRow): Score {
  return {
    id: r.id,
    runId: r.run_id,
    source: r.source as ScoreSource,
    scorer: r.scorer,
    evalCase: r.eval_case,
    value: r.value,
    note: r.note,
    createdAt: r.created_at.toISOString(),
  };
}

export async function insertScore(
  sql: Db,
  s: { runId: string; source: ScoreSource; scorer?: string | null; evalCase?: string | null; value: number; note?: string | null },
): Promise<Score> {
  const [row] = await sql<ScoreRow[]>`
    insert into scores (run_id, source, scorer, eval_case, value, note)
    values (${s.runId}, ${s.source}, ${s.scorer ?? null}, ${s.evalCase ?? null}, ${s.value}, ${s.note ?? null})
    returning id, run_id, source, scorer, eval_case, value::float8 as value, note, created_at
  `;
  if (!row) throw new Error("score insert returned no row");
  return toScore(row);
}

export async function listScores(sql: Db, runIds: string[]): Promise<Score[]> {
  if (runIds.length === 0) return [];
  const rows = await sql<ScoreRow[]>`
    select id, run_id, source, scorer, eval_case, value::float8 as value, note, created_at
    from scores where run_id in ${sql(runIds)} order by created_at asc
  `;
  return rows.map(toScore);
}

// ---------------------------------------------------------------------------
// reviews
// ---------------------------------------------------------------------------

export async function ensureReview(sql: Db, runId: string): Promise<void> {
  await sql`insert into reviews (run_id) values (${runId}) on conflict (run_id) do nothing`;
}

export async function getReview(sql: Db, runId: string) {
  const [row] = await sql<
    {
      id: string;
      run_id: string;
      status: string;
      verdict: string | null;
      summary: string | null;
      created_at: Date;
      submitted_at: Date | null;
    }[]
  >`select * from reviews where run_id = ${runId}`;
  if (!row) return null;
  return toReview(row);
}

function toReview(row: {
  id: string;
  run_id: string;
  status: string;
  verdict: string | null;
  summary: string | null;
  created_at: Date;
  submitted_at: Date | null;
}) {
  return {
    id: row.id,
    runId: row.run_id,
    status: row.status as "pending" | "submitted" | "skipped",
    verdict: (row.verdict as ReviewVerdict | null) ?? null,
    summary: row.summary,
    createdAt: row.created_at.toISOString(),
    submittedAt: row.submitted_at?.toISOString() ?? null,
  };
}

export async function setReviewStatus(sql: Db, runId: string, status: "pending" | "submitted" | "skipped"): Promise<void> {
  await sql`
    insert into reviews (run_id, status, submitted_at) values (${runId}, ${status}, ${status === "pending" ? null : new Date()})
    on conflict (run_id) do update set status = excluded.status, submitted_at = excluded.submitted_at
  `;
}

/** Update verdict/summary/status of a review, creating it if the run has none. */
export async function updateReview(
  sql: Db,
  runId: string,
  patch: { verdict?: ReviewVerdict | null; summary?: string | null; status?: "pending" | "submitted" | "skipped" },
): Promise<NonNullable<Awaited<ReturnType<typeof getReview>>>> {
  await ensureReview(sql, runId);
  const [row] = await sql<
    { id: string; run_id: string; status: string; verdict: string | null; summary: string | null; created_at: Date; submitted_at: Date | null }[]
  >`
    update reviews set
      verdict = ${patch.verdict === undefined ? sql`verdict` : patch.verdict},
      summary = ${patch.summary === undefined ? sql`summary` : patch.summary},
      status = ${patch.status === undefined ? sql`status` : patch.status},
      submitted_at = case
        when ${patch.status === undefined} then submitted_at
        when ${patch.status === "pending"} then null
        else now()
      end
    where run_id = ${runId}
    returning *
  `;
  if (!row) throw new Error("review update returned no row");
  return toReview(row);
}

/** Replace the human triage score (scorer "triage") for a run; null removes it. */
export async function setTriageScore(sql: Db, runId: string, value: number | null, evalCase: string | null): Promise<void> {
  await sql`delete from scores where run_id = ${runId} and source = 'human' and scorer = 'triage'`;
  if (value != null) {
    await insertScore(sql, { runId, source: "human", scorer: "triage", evalCase, value, note: null });
  }
}

export interface ListReviewsInput {
  workflow?: string;
  version?: string;
  status?: string;
  /** Case-insensitive substring match on workflow name, eval case, run id, or review summary. */
  q?: string;
  cursor?: string | null;
  limit?: number;
}

/**
 * GET /reviews page: (review.created_at, id) keyset pagination. Run input is
 * omitted and the result is truncated to a preview — the list card only shows
 * the first ~1200 chars, and full results can be large.
 */
export async function listReviews(sql: Db, q: ListReviewsInput): Promise<ReviewListPage> {
  const limit = clampPageLimit(q.limit);
  const cur = q.cursor ? decodeCursor<{ c: string; i: string }>(q.cursor) : null;
  const pat = q.q ? likePattern(q.q) : null;
  const rows = await sql<Record<string, unknown>[]>`
    select r.id, r.kind, r.thread_id, r.workflow_id, w.name as workflow_name,
           r.workflow_version, r.eval_case, r.runtime, r.status, r.error,
           r.model, r.session_id, null::jsonb as input,
           left(r.result #>> '{}', 2000) as result,
           r.started_at, r.ended_at, r.created_at,
           r.input_tokens, r.output_tokens, r.cache_read_tokens, r.cache_creation_tokens,
           r.cost_usd::float8 as cost_usd, r.cost_source,
           v.id as review_id, v.status as review_status, v.verdict as review_verdict,
           v.summary as review_summary, v.created_at as review_created_at,
           v.submitted_at as review_submitted_at
    from reviews v
    join runs r on r.id = v.run_id
    left join workflows w on w.id = r.workflow_id
    where true
      ${q.workflow ? sql`and w.name = ${q.workflow}` : sql``}
      ${q.version ? sql`and r.workflow_version like ${q.version + "%"}` : sql``}
      ${q.status ? sql`and v.status = ${q.status}` : sql``}
      ${pat
        ? sql`and (w.name ilike ${pat} escape '\\'
                 or r.eval_case ilike ${pat} escape '\\'
                 or r.id::text ilike ${pat} escape '\\'
                 or v.summary ilike ${pat} escape '\\')`
        : sql``}
      ${cur ? sql`and (v.created_at, v.id) < (${cur.c}, ${cur.i})` : sql``}
    order by v.created_at desc, v.id desc
    limit ${limit + 1}
  `;
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const runs = pageRows.map((r) => toRun(r as never));
  const ids = runs.map((r) => r.id);
  const [scores, comments] = await Promise.all([listScores(sql, ids), listComments(sql, ids)]);
  const items: ReviewItem[] = pageRows.map((r, i) => {
    const run = runs[i]!;
    return {
      review: {
        id: r.review_id as string,
        status: r.review_status as "pending" | "submitted" | "skipped",
        verdict: (r.review_verdict as ReviewVerdict | null) ?? null,
        summary: (r.review_summary as string | null) ?? null,
        createdAt: (r.review_created_at as Date).toISOString(),
        submittedAt: (r.review_submitted_at as Date | null)?.toISOString() ?? null,
      },
      run,
      scores: scores
        .filter((s) => s.runId === run.id)
        .map((s) => ({ source: s.source, scorer: s.scorer, value: s.value, note: s.note })),
      comments: comments.filter((c) => c.runId === run.id),
      criteria: [],
    };
  });
  const last = pageRows[pageRows.length - 1];
  return {
    items,
    nextCursor:
      hasMore && last
        ? encodeCursor({
            c: (last.review_created_at as Date).toISOString(),
            i: last.review_id as string,
          })
        : null,
  };
}

// ---------------------------------------------------------------------------
// comments (span-anchored human feedback)
// ---------------------------------------------------------------------------

interface CommentRow {
  id: string;
  run_id: string;
  call_id: string | null;
  span_label: string | null;
  kind: string;
  body: string;
  author: string;
  created_at: Date;
  resolved_at: Date | null;
  resolved_note: string | null;
}

function toComment(r: CommentRow): Comment {
  return {
    id: r.id,
    runId: r.run_id,
    callId: r.call_id,
    spanLabel: r.span_label,
    kind: r.kind as CommentKind,
    body: r.body,
    author: r.author as Comment["author"],
    createdAt: r.created_at.toISOString(),
    resolvedAt: r.resolved_at?.toISOString() ?? null,
    resolvedNote: r.resolved_note,
  };
}

export async function createComment(
  sql: Db,
  c: { runId: string; callId?: string | null; spanLabel?: string | null; kind: CommentKind; body: string; author?: "human" | "agent" },
): Promise<Comment> {
  const [row] = await sql<CommentRow[]>`
    insert into comments (run_id, call_id, span_label, kind, body, author)
    values (${c.runId}, ${c.callId ?? null}, ${c.spanLabel ?? null}, ${c.kind}, ${c.body}, ${c.author ?? "human"})
    returning *
  `;
  if (!row) throw new Error("comment insert returned no row");
  return toComment(row);
}

export async function listComments(sql: Db, runIds: string[]): Promise<Comment[]> {
  if (runIds.length === 0) return [];
  const rows = await sql<CommentRow[]>`
    select * from comments where run_id in ${sql(runIds)} order by created_at asc
  `;
  return rows.map(toComment);
}

export async function getComment(sql: Db, id: string): Promise<Comment | null> {
  const [row] = await sql<CommentRow[]>`select * from comments where id = ${id}`;
  return row ? toComment(row) : null;
}

export async function updateComment(
  sql: Db,
  id: string,
  patch: { body?: string; resolved?: boolean; resolvedNote?: string | null },
): Promise<Comment | null> {
  const [row] = await sql<CommentRow[]>`
    update comments set
      body = ${patch.body === undefined ? sql`body` : patch.body},
      resolved_at = ${
        patch.resolved === undefined
          ? sql`resolved_at`
          : patch.resolved
            ? sql`coalesce(resolved_at, now())`
            : sql`null`
      },
      resolved_note = ${patch.resolvedNote === undefined ? sql`resolved_note` : patch.resolvedNote}
    where id = ${id}
    returning *
  `;
  return row ? toComment(row) : null;
}

export async function deleteComment(sql: Db, id: string): Promise<boolean> {
  const rows = await sql`delete from comments where id = ${id} returning id`;
  return rows.length > 0;
}

/** Open/total comment counts for a version's runs, grouped by span label. */
export async function versionCommentStats(
  sql: Db,
  workflowId: string,
  version: string,
): Promise<{ label: string | null; open: number; total: number }[]> {
  const rows = await sql<{ label: string | null; open: number; total: number }[]>`
    select c.span_label as label,
           count(*) filter (where c.resolved_at is null)::int as open,
           count(*)::int as total
    from comments c join runs r on r.id = c.run_id
    where r.workflow_id = ${workflowId} and r.workflow_version = ${version}
    group by c.span_label
    order by open desc, total desc
  `;
  return rows;
}

// ---------------------------------------------------------------------------
// app_settings (runtime-editable settings, e.g. the harness iteration limit)
// ---------------------------------------------------------------------------

export async function getSetting(sql: Db, key: string): Promise<unknown> {
  const [row] = await sql<{ value: unknown }[]>`select value from app_settings where key = ${key}`;
  return row ? row.value : null;
}

export async function setSetting(sql: Db, key: string, value: Parameters<Db["json"]>[0]): Promise<void> {
  await sql`
    insert into app_settings (key, value, updated_at)
    values (${key}, ${sql.json(value)}, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()
  `;
}

// ---------------------------------------------------------------------------
// model_pricing
// ---------------------------------------------------------------------------

export type PricingRow = SettingsInfo["pricing"][number];

export async function listPricing(sql: Db): Promise<PricingRow[]> {
  const rows = await sql<
    { model: string; input_per_mtok: number; output_per_mtok: number; cache_read_per_mtok: number | null; cache_creation_per_mtok: number | null }[]
  >`
    select model, input_per_mtok::float8 as input_per_mtok, output_per_mtok::float8 as output_per_mtok,
           cache_read_per_mtok::float8 as cache_read_per_mtok,
           cache_creation_per_mtok::float8 as cache_creation_per_mtok
    from model_pricing order by model
  `;
  return rows.map((r) => ({
    model: r.model,
    inputPerMtok: r.input_per_mtok,
    outputPerMtok: r.output_per_mtok,
    cacheReadPerMtok: r.cache_read_per_mtok,
    cacheCreationPerMtok: r.cache_creation_per_mtok,
  }));
}
