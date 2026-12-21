import type { RunDetail, RunEvent, Span } from "@omega/contracts";
import { getReview, getRun, listComments, listEvents, listScores, type Db } from "@omega/db";
import { humanCriteria } from "./workflows.js";

/**
 * The span tree is derived from `run_events` (SYSTEM_DESIGN §2): spans are
 * grouped by `call_id`, never double-counted from `tool.call`s.
 */
export function buildSpanTree(events: RunEvent[]): Span[] {
  const byId = new Map<string, Span>();
  const order: Span[] = [];
  for (const ev of events) {
    if (!ev.callId) continue;
    if (ev.type === "span.started") {
      const span: Span = {
        callId: ev.callId,
        parentCallId: ev.parentCallId ?? null,
        kind: ev.kind,
        label: ev.label,
        runtime: ev.runtime,
        model: ev.model,
        prompt: ev.prompt,
        status: "running",
        output: null,
        error: null,
        costUsd: null,
        costSource: null,
        durationMs: null,
        inputTokens: null,
        outputTokens: null,
        cacheReadTokens: null,
        startSeq: ev.seq,
        children: [],
      };
      byId.set(ev.callId, span);
      order.push(span);
      continue;
    }
    const span = byId.get(ev.callId);
    if (!span) continue;
    if (ev.type === "span.ended") {
      span.status = ev.status;
      span.output = ev.output ?? null;
      span.error = ev.error ?? null;
      span.model = ev.model ?? span.model;
      span.costUsd = ev.costUsd;
      span.costSource = ev.costSource;
      span.durationMs = ev.durationMs;
    } else if (ev.type === "run.usage") {
      span.inputTokens = ev.inputTokens;
      span.outputTokens = ev.outputTokens;
      span.cacheReadTokens = ev.cacheReadTokens ?? null;
      if (ev.model) span.model = ev.model;
    }
  }
  const roots: Span[] = [];
  for (const span of order) {
    const parent = span.parentCallId ? byId.get(span.parentCallId) : undefined;
    if (parent) parent.children.push(span);
    else roots.push(span);
  }
  // Group spans report the sum of their children.
  const rollup = (s: Span): number | null => {
    if (s.kind !== "group") return s.costUsd;
    const costs = s.children.map(rollup).filter((c): c is number => c != null);
    s.costUsd = costs.length ? costs.reduce((a, b) => a + b, 0) : null;
    return s.costUsd;
  };
  roots.forEach(rollup);
  return roots;
}

export async function getRunDetail(sql: Db, runId: string, opts: { includeDeltas?: boolean } = {}): Promise<RunDetail | null> {
  const run = await getRun(sql, runId);
  if (!run) return null;
  const all = await listEvents(sql, runId);
  const [scores, review, comments, criteria] = await Promise.all([
    listScores(sql, [runId]),
    getReview(sql, runId),
    listComments(sql, [runId]),
    run.workflowName ? humanCriteria(sql, run.workflowName, run.workflowVersion, run.evalCase) : Promise.resolve([]),
  ]);
  return {
    run,
    spans: buildSpanTree(all),
    events: opts.includeDeltas === false ? compactDeltas(all) : all,
    scores,
    review,
    comments,
    criteria,
  };
}

/** For agents reading a run: merge consecutive message.delta events per call. */
export function compactDeltas(events: RunEvent[]): RunEvent[] {
  const out: RunEvent[] = [];
  for (const ev of events) {
    const prev = out[out.length - 1];
    if (ev.type === "message.delta" && prev?.type === "message.delta" && prev.callId === ev.callId) {
      prev.text += ev.text;
      continue;
    }
    out.push(ev.type === "message.delta" ? { ...ev } : ev);
  }
  return out;
}
