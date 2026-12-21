import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { EvalCase, JudgeSettings, Run, RuntimeEvent, Scorer, ScoreSource, SpanStatus } from "@omega/contracts";
import {
  createRun,
  ensureReview,
  finishRun,
  insertScore,
  markRunRunning,
  type Db,
  type WorkflowRow,
} from "@omega/db";
import {
  Semaphore,
  abortError,
  executeWorkflow,
  judgeAgent,
  judgePrompt,
  parseJudge,
  runWorkDir,
  scoreDeterministic,
  scorerName,
  withRunContext,
  type DeterministicScorer,
  type SpanEvent,
  type SpanOutcome,
  type SpanRequest,
  type WorkflowFn,
  type WorkflowHost,
} from "@omega/workflow";
import { env } from "../env.js";
import { logger } from "../logger.js";
import { enrichUsage, getRuntime } from "../runtime/registry.js";
import { resolveJudge } from "../settings.js";
import { activeRuns, broadcastStatus, RunWriter, UsageTracker } from "./writer.js";

/**
 * Workflow runs (SYSTEM_DESIGN §6). `workflow.js` is `import()`ed in the
 * server process with the span context installed; each agent() call acquires
 * the per-run and global span semaphores, spawns a runtime, and appends its
 * events to `run_events` under its `call_id`.
 */

export const runSemaphore = new Semaphore(env.maxConcurrentRuns);
export const globalSpanSemaphore = new Semaphore(env.maxConcurrentSpans);

export interface WorkflowRunPlan {
  workflow: WorkflowRow;
  version: string;
  /** Directory the script runs from: the repo at HEAD, or a snapshot. */
  dir: string;
  input: unknown;
  runs: number;
  /** Default agent cwd for every run (a picked folder). Defaults to each run's artifacts work dir. */
  workDir?: string;
  evalCase?: EvalCase & { judgeDefaults: JudgeSettings };
}

/** Insert N run rows (one per repetition) and execute them detached. */
export async function launchWorkflowRuns(sql: Db, plan: WorkflowRunPlan): Promise<Run[]> {
  // Scripts destructure ctx.input (e.g. `input.question`): hand them {} instead of null.
  const effective: WorkflowRunPlan = { ...plan, input: plan.input ?? {} };
  const created: Run[] = [];
  const n = effective.runs;
  for (let i = 0; i < n; i++) {
    const run = await createRun(sql, {
      id: randomUUID(),
      kind: "workflow",
      workflowId: effective.workflow.id,
      workflowVersion: effective.version,
      evalCase: effective.evalCase?.name ?? null,
      input: effective.input,
    });
    created.push(run);
    void executeWorkflowRun(sql, effective, run.id).catch((err) =>
      logger.error({ err, runId: run.id }, "workflow run crashed"),
    );
  }
  return created;
}

async function loadWorkflowFn(dir: string, version: string): Promise<WorkflowFn> {
  const file = path.join(dir, "workflow.js");
  // Cache key = version: the same sha is the same source; a new sha re-imports.
  const mod = (await import(`${pathToFileURL(file).href}?v=${version}`)) as { default?: unknown; run?: unknown };
  const fn = mod.default ?? mod.run;
  if (typeof fn !== "function") throw new Error("workflow.js must `export default async function (ctx) { … }`");
  return fn as WorkflowFn;
}

async function executeWorkflowRun(sql: Db, plan: WorkflowRunPlan, runId: string): Promise<void> {
  const controller = new AbortController();
  const writer = new RunWriter(sql, runId);
  const usage = new UsageTracker(sql, runId);
  const liveSpans = new Map<string, string>(); // callId → runtime id
  const spanSemaphore = new Semaphore(env.maxSpansPerRun);

  activeRuns.set(runId, {
    runId,
    kind: "workflow",
    threadId: null,
    // Workflow runs are abort-only (§2): no steer().
    abort: async (reason = "aborted by user") => {
      controller.abort(reason);
      await Promise.all([...liveSpans].map(([callId, rt]) => getRuntime(rt).abort(callId)));
    },
  });

  let releaseRun: (() => void) | null = null;
  try {
    releaseRun = await runSemaphore.acquire(controller.signal);
    await markRunRunning(sql, runId);
    broadcastStatus(runId, "running");
    await writer.append({ type: "run.started", sessionId: null });

    const artifactsDir = path.join(plan.workflow.path, "artifacts", runId);
    // Agents default to the picked folder, else this per-run dir — never the version's shared snapshot.
    const workDir = plan.workDir ?? runWorkDir(artifactsDir);
    await mkdir(workDir, { recursive: true });

    const host = createHost(sql, writer, usage, liveSpans, spanSemaphore, controller.signal);
    const fn = await loadWorkflowFn(plan.dir, plan.version);
    const result = await executeWorkflow({
      fn,
      input: plan.input,
      runId,
      version: plan.version,
      dir: plan.dir,
      artifactsDir,
      workDir,
      host,
      signal: controller.signal,
    });
    if (controller.signal.aborted) throw abortError(controller.signal);

    // Eval scoring happens inside the run, so judge spans count toward its cost.
    if (plan.evalCase) {
      await withRunContext({ runId, host, dir: plan.dir, workDir, signal: controller.signal }, () =>
        scoreRun(sql, writer, runId, plan.dir, plan.evalCase!, result),
      );
    }

    const jsonResult = toJsonSafe(result);
    await writer.append({ type: "run.completed", result: jsonResult });
    await writer.flush();
    await finishRun(sql, runId, "completed", { result: jsonResult });
    await ensureReview(sql, runId);
    broadcastStatus(runId, "completed");
  } catch (err) {
    const aborted = controller.signal.aborted;
    const message = aborted ? String(controller.signal.reason ?? "aborted") : err instanceof Error ? err.message : String(err);
    const status = aborted ? "aborted" : "failed";
    await writer
      .append(aborted ? { type: "run.aborted", reason: message } : { type: "run.failed", error: message })
      .catch(() => {});
    await writer.flush();
    await finishRun(sql, runId, status, { error: message }).catch(() => {});
    broadcastStatus(runId, status, message);
  } finally {
    releaseRun?.();
    activeRuns.delete(runId);
  }
}

function createHost(
  sql: Db,
  writer: RunWriter,
  usage: UsageTracker,
  liveSpans: Map<string, string>,
  spanSemaphore: Semaphore,
  runSignal: AbortSignal,
): WorkflowHost {
  return {
    async emit(event: SpanEvent, scope) {
      await writer.append(event, {
        callId: scope.callId,
        parentCallId: scope.parentCallId,
        ...(event.type === "span.ended" ? { durationMs: event.durationMs, status: event.status } : {}),
      });
    },

    async onFormatError(callId, error) {
      await writer.append({ type: "log", message: `format error: ${error}` }, { callId });
    },

    async runSpan(req: SpanRequest, signal: AbortSignal): Promise<SpanOutcome> {
      const runtime = getRuntime(req.runtime);
      const scope = { callId: req.callId, parentCallId: req.parentCallId };
      await writer.append(
        { type: "span.started", label: req.label, kind: req.kind, runtime: req.runtime, model: req.model, prompt: req.prompt },
        { ...scope, runtime: req.runtime, model: req.model },
      );

      // Backpressure (§6): per-run cap, then global cap. agent() calls are
      // leaves, so awaiting here cannot deadlock.
      const started = Date.now();
      let releaseRun: (() => void) | null = null;
      let releaseGlobal: (() => void) | null = null;
      let text = "";
      let sessionId: string | null = null;
      let terminal: { ok: true; result: unknown } | { ok: false; error: string } | null = null;
      let timedOut = false;
      let timer: NodeJS.Timeout | null = null;

      const end = async (status: SpanStatus, error?: string) => {
        const snap = usage.snapshot(req.callId);
        const durationMs = Date.now() - started;
        await writer.append(
          {
            type: "span.ended",
            status,
            ...(status === "completed" ? { output: text } : {}),
            ...(error ? { error } : {}),
            runtime: req.runtime,
            model: snap?.model ?? req.model,
            sessionId,
            costUsd: snap?.costUsd ?? null,
            costSource: snap?.costSource ?? null,
            durationMs,
          },
          {
            ...scope,
            runtime: req.runtime,
            model: snap?.model ?? req.model,
            costUsd: snap?.costUsd ?? null,
            costSource: snap?.costSource ?? null,
            durationMs,
            status,
          },
        );
        return { costUsd: snap?.costUsd ?? null, durationMs };
      };

      try {
        releaseRun = await spanSemaphore.acquire(signal);
        releaseGlobal = await globalSpanSemaphore.acquire(signal);

        liveSpans.set(req.callId, req.runtime);
        if (req.timeoutMs) {
          timer = setTimeout(() => {
            timedOut = true;
            void runtime.abort(req.callId);
          }, req.timeoutMs);
        }
        const stream = runtime.start({
          id: req.callId,
          prompt: req.prompt,
          cwd: req.cwd,
          model: req.model ?? undefined,
          effort: req.effort ?? undefined,
          tools: req.tools,
          sessionId: req.runtime === "claude" ? randomUUID() : undefined,
          steerable: false,
          strictMcp: true,
        });
        for await (const raw of stream) {
          const ev: RuntimeEvent = await enrichUsage(sql, req.runtime, raw);
          switch (ev.type) {
            case "run.started":
              sessionId = ev.sessionId;
              break;
            case "run.completed":
              terminal = { ok: true, result: ev.result };
              break;
            case "run.failed":
              terminal = { ok: false, error: ev.error };
              break;
            case "run.usage": {
              const { type: _t, ...u } = ev;
              await usage.record(req.callId, u);
              await writer.append(ev, { ...scope, runtime: req.runtime, model: u.model, costUsd: u.costUsd ?? null, costSource: u.costSource ?? null });
              break;
            }
            case "message.delta":
              text += ev.text;
              await writer.append(ev, scope);
              break;
            default:
              await writer.append(ev, scope);
          }
        }
      } catch (err) {
        if (!terminal) terminal = { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        if (timer) clearTimeout(timer);
        liveSpans.delete(req.callId);
        releaseGlobal?.();
        releaseRun?.();
      }

      if (runSignal.aborted || signal.aborted) {
        await end("aborted", "run aborted");
        throw abortError(signal);
      }
      if (timedOut) {
        await end("failed", `timed out after ${req.timeoutMs}ms`);
        throw new Error(`agent(${req.label ?? req.callId}) timed out after ${req.timeoutMs}ms`);
      }
      const t = terminal as typeof terminal;
      if (!t || !t.ok) {
        const error = t && !t.ok ? t.error : "runtime ended without a result";
        await end("failed", error);
        throw new Error(`agent(${req.label ?? req.callId}) failed: ${error}`);
      }
      // Prefer the CLI's final result text; fall back to streamed deltas.
      if (typeof t.result === "string" && t.result) text = t.result;
      const { costUsd, durationMs } = await end("completed");
      return { text, costUsd, durationMs };
    },
  };
}

/** Each scorer writes its own score, tagged by source (IDEA.md, Fitness). */
async function scoreRun(
  sql: Db,
  writer: RunWriter,
  runId: string,
  dir: string,
  evalCase: NonNullable<WorkflowRunPlan["evalCase"]>,
  output: unknown,
): Promise<void> {
  const record = async (source: ScoreSource, scorer: Scorer, value: number, note: string) => {
    await insertScore(sql, { runId, source, scorer: scorerName(scorer), evalCase: evalCase.name, value, note });
    await writer.append({ type: "score", source, scorer: scorerName(scorer), evalCase: evalCase.name, value, note });
  };

  for (const scorer of evalCase.scorers) {
    // Human scorers are filled in by a reviewer, never executed by the run.
    if (scorer.type === "human") continue;
    if (scorer.type === "judge") {
      try {
        // Rubric paths are relative to the workflow dir of the running version.
        const rubric = await readFile(path.resolve(dir, scorer.rubric), "utf8");
        const verdict = await judgeAgent(judgePrompt({ rubric, input: evalCase.input, output, expected: evalCase.expected }), {
          ...resolveJudge(scorer, evalCase.judgeDefaults),
          format: "json",
          label: `judge:${scorerName(scorer)}`,
        });
        const { value, note } = parseJudge(verdict.json);
        await record("judge", scorer, value, note);
      } catch (err) {
        await writer.append({ type: "log", message: `judge scorer failed: ${err instanceof Error ? err.message : String(err)}` });
      }
    } else {
      const { value, note } = scoreDeterministic(scorer as DeterministicScorer, output, evalCase.expected);
      await record("deterministic", scorer, value, note);
    }
  }
}

function toJsonSafe(value: unknown): unknown {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return String(value);
  }
}
