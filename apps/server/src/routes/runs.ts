import { Hono } from "hono";
import {
  createCommentInputSchema,
  queryRunsInputSchema,
  reviewsQuerySchema,
  scoreRunInputSchema,
  steerPayloadSchema,
  updateCommentInputSchema,
  updateReviewInputSchema,
  verdictScore,
} from "@omega/contracts";
import {
  createComment,
  deleteComment,
  getComment,
  getRun,
  insertScore,
  listEvents,
  listReviews,
  queryRuns,
  setReviewStatus,
  setTriageScore,
  updateComment,
  updateReview,
  type Db,
} from "@omega/db";
import { HttpError } from "../runs/thread-executor.js";
import { activeRuns } from "../runs/writer.js";
import { getRunDetail } from "../services/runs.js";
import { humanCriteria } from "../services/workflows.js";
import { parseBody } from "./util.js";

/** Runs, scores, reviews (SYSTEM_DESIGN §9). */
export function runRoutes(sql: Db): Hono {
  const app = new Hono();

  // query_runs
  app.get("/", async (c) => {
    const parsed = queryRunsInputSchema.safeParse(c.req.query());
    if (!parsed.success) throw new HttpError(400, parsed.error.message);
    return c.json(await queryRuns(sql, parsed.data));
  });

  app.get("/:id", async (c) => {
    const compact = c.req.query("compact") === "1";
    const detail = await getRunDetail(sql, c.req.param("id"), { includeDeltas: !compact });
    if (!detail) return c.json({ error: "run not found" }, 404);
    return c.json({ ...detail, active: activeRuns.has(detail.run.id) });
  });

  app.get("/:id/events", async (c) => {
    const after = Number(c.req.query("after") ?? 0) || 0;
    return c.json(await listEvents(sql, c.req.param("id"), after));
  });

  app.post("/:id/abort", async (c) => {
    const active = activeRuns.get(c.req.param("id"));
    if (!active) return c.json({ error: "run is not active" }, 409);
    await active.abort();
    return c.json({ ok: true });
  });

  app.post("/:id/steer", async (c) => {
    const { text } = await parseBody(c, steerPayloadSchema.omit({ runId: true }));
    const active = activeRuns.get(c.req.param("id"));
    if (!active) return c.json({ error: "run is not active" }, 409);
    if (active.kind === "workflow") return c.json({ error: "workflow runs are abort-only" }, 409);
    if (!active.steer) return c.json({ error: "this runtime does not support steering" }, 409);
    const ok = await active.steer(text);
    return ok ? c.json({ ok: true }) : c.json({ error: "steering not accepted (turn finishing)" }, 409);
  });

  // score_run
  app.post("/:id/scores", async (c) => {
    const input = await parseBody(c, scoreRunInputSchema);
    const run = await getRun(sql, c.req.param("id"));
    if (!run) return c.json({ error: "run not found" }, 404);
    const score = await insertScore(sql, {
      runId: run.id,
      source: input.source,
      scorer: input.scorer ?? (input.source === "human" ? "human" : null),
      evalCase: run.evalCase,
      value: input.score,
      note: input.note ?? null,
    });
    if (input.source === "human") await setReviewStatus(sql, run.id, "submitted");
    return c.json(score, 201);
  });

  app.post("/:id/review/skip", async (c) => {
    const run = await getRun(sql, c.req.param("id"));
    if (!run) return c.json({ error: "run not found" }, 404);
    await setReviewStatus(sql, run.id, "skipped");
    return c.json({ ok: true });
  });

  // Human review text + verdict. A verdict also writes the human "triage" score
  // (accept=1, mixed=0.5, reject=0); other human scores (custom criteria) go
  // through POST /:id/scores with their own scorer name.
  app.patch("/:id/review", async (c) => {
    const input = await parseBody(c, updateReviewInputSchema);
    const run = await getRun(sql, c.req.param("id"));
    if (!run) return c.json({ error: "run not found" }, 404);
    if (input.verdict !== undefined) {
      await setTriageScore(sql, run.id, input.verdict ? verdictScore(input.verdict) : null, run.evalCase);
    }
    const status = input.status ?? (input.verdict ? "submitted" : undefined);
    const review = await updateReview(sql, run.id, {
      verdict: input.verdict,
      summary: input.summary,
      status,
    });
    return c.json(review);
  });

  // Span comments: run-level (no callId) or anchored to one span.
  app.post("/:id/comments", async (c) => {
    const input = await parseBody(c, createCommentInputSchema);
    const run = await getRun(sql, c.req.param("id"));
    if (!run) return c.json({ error: "run not found" }, 404);
    const comment = await createComment(sql, {
      runId: run.id,
      callId: input.callId ?? null,
      spanLabel: input.spanLabel ?? null,
      kind: input.kind,
      body: input.body,
      author: input.author,
    });
    return c.json(comment, 201);
  });

  app.patch("/:id/comments/:commentId", async (c) => {
    const input = await parseBody(c, updateCommentInputSchema);
    const existing = await getComment(sql, c.req.param("commentId"));
    if (!existing || existing.runId !== c.req.param("id")) return c.json({ error: "comment not found" }, 404);
    const comment = await updateComment(sql, existing.id, input);
    return c.json(comment);
  });

  app.delete("/:id/comments/:commentId", async (c) => {
    const existing = await getComment(sql, c.req.param("commentId"));
    if (!existing || existing.runId !== c.req.param("id")) return c.json({ error: "comment not found" }, 404);
    await deleteComment(sql, existing.id);
    return c.json({ ok: true });
  });

  return app;
}

export function reviewRoutes(sql: Db): Hono {
  const app = new Hono();
  // read_reviews
  app.get("/", async (c) => {
    const parsed = reviewsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) throw new HttpError(400, parsed.error.message);
    const page = await listReviews(sql, parsed.data);
    const cache = new Map<string, Awaited<ReturnType<typeof humanCriteria>>>();
    for (const item of page.items) {
      if (!item.run.workflowName || !item.run.evalCase) continue;
      const key = `${item.run.workflowName}:${item.run.workflowVersion}:${item.run.evalCase}`;
      let criteria = cache.get(key);
      if (!criteria) {
        criteria = await humanCriteria(sql, item.run.workflowName, item.run.workflowVersion, item.run.evalCase);
        cache.set(key, criteria);
      }
      item.criteria = criteria;
    }
    return c.json(page);
  });
  return app;
}
