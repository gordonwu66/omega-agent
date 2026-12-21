import { randomUUID } from "node:crypto";
import type { ContentBlock, Message, Run, RuntimeEvent, StartThreadRunInput, Thread } from "@omega/contracts";
import {
  createRun,
  ensureWorkflowRow,
  finishRun,
  getThreadRow,
  insertMessage,
  listThreadMessages,
  markRunRunning,
  setRunSession,
  setThreadSession,
  touchThread,
  type Db,
} from "@omega/db";
import { env } from "../env.js";
import { logger } from "../logger.js";
import { metaAgentSpec, type WorkflowRef } from "../meta/config.js";
import { syncThreadTitleInBackground } from "../services/session-titles.js";
import { enrichUsage, getRuntime } from "../runtime/registry.js";
import type { RunSpec } from "../runtime/types.js";
import { activeRuns, activeThreadRun, broadcastStatus, RunWriter, UsageTracker } from "./writer.js";

export class HttpError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 500,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/**
 * Thread turns (SYSTEM_DESIGN §6): insert the run, return immediately, execute
 * detached. One turn at a time per thread; thread turns are interactive and
 * are not subject to the workflow run cap.
 */
export async function startThreadRun(sql: Db, threadId: string, input: StartThreadRunInput): Promise<Run> {
  const thread = await getThreadRow(sql, threadId);
  if (!thread) throw new HttpError(404, "thread not found");
  if (activeThreadRun(threadId)) throw new HttpError(409, "a turn is already running on this thread");

  // Meta threads always run on the in-process gpt harness.
  if (thread.kind === "meta" && input.runtime && input.runtime !== "gpt") {
    throw new HttpError(400, "meta threads only run on the gpt harness");
  }
  const runtimeId = thread.kind === "meta" ? "gpt" : (input.runtime ?? thread.runtime);
  getRuntime(runtimeId); // validates

  // Meta agent defaults to medium reasoning unless the turn overrides it.
  const effort = input.effort ?? (thread.kind === "meta" ? "medium" : undefined);

  const runId = randomUUID();
  const run = await createRun(sql, {
    id: runId,
    kind: "thread",
    threadId,
    runtime: runtimeId,
    model: input.model ?? null,
    input: { prompt: input.prompt, ...(effort ? { effort } : {}) },
  });
  await insertMessage(sql, { threadId, role: "user", content: [{ type: "text", text: input.prompt }], runId });
  await touchThread(sql, threadId);

  void executeThreadRun(sql, thread, run.id, runtimeId, input).catch((err) => {
    logger.error({ err, runId }, "thread run crashed");
  });
  return run;
}

/** Builds message content blocks from the normalized stream — adapter-agnostic. */
class ContentBuilder {
  blocks: ContentBlock[] = [];
  private text: { type: "text"; text: string } | null = null;

  add(ev: RuntimeEvent): void {
    switch (ev.type) {
      case "message.delta":
        if (!this.text) {
          this.text = { type: "text", text: "" };
          this.blocks.push(this.text);
        }
        this.text.text += ev.text;
        return;
      case "thinking.summary":
        this.text = null;
        this.blocks.push({ type: "thinking", text: ev.text });
        return;
      case "tool.call":
        this.text = null;
        this.blocks.push({ type: "tool_use", id: ev.id ?? randomUUID(), name: ev.tool, input: ev.input });
        return;
      case "tool.result":
        this.text = null;
        this.blocks.push({
          type: "tool_result",
          tool_use_id: ev.id ?? "",
          name: ev.tool,
          content: ev.output,
          is_error: ev.isError,
        });
        return;
    }
  }

  get hasContent(): boolean {
    return this.blocks.length > 0;
  }
}

/** The workflow row behind a scoped meta thread, registered on first sight. */
async function resolveWorkflowRef(sql: Db, name: string): Promise<WorkflowRef> {
  const wf = await ensureWorkflowRow(sql, { name, path: `${env.workflowsDir}/${name}` });
  return { id: wf.id, name: wf.name, title: wf.title };
}

interface Attempt {
  status: "completed" | "failed" | "aborted";
  error: string | null;
  result: unknown;
  producedContent: boolean;
}

async function executeThreadRun(
  sql: Db,
  thread: Thread,
  runId: string,
  runtimeId: string,
  input: StartThreadRunInput,
): Promise<void> {
  const runtime = getRuntime(runtimeId);
  const writer = new RunWriter(sql, runId);
  const usage = new UsageTracker(sql, runId);
  const content = new ContentBuilder();
  let aborted = false;
  let liveKey = runId;
  let liveSessionId: string | null = null;
  const isRealCli = runtimeId !== "fake";
  const ownsSession = runtimeId === thread.runtime;

  activeRuns.set(runId, {
    runId,
    kind: "thread",
    threadId: thread.id,
    abort: async () => {
      aborted = true;
      await runtime.abort(liveKey);
    },
    steer: runtime.capabilities.steering
      ? async (text: string) => {
          if (!(await runtime.steer(liveKey, text))) return false;
          await writer.append({ type: "user.message", text, steer: true });
          await insertMessage(sql, { threadId: thread.id, role: "user", content: [{ type: "text", text }], runId });
          return true;
        }
      : undefined,
  });

  try {
    await markRunRunning(sql, runId);
    broadcastStatus(runId, "running");
    await writer.append({ type: "user.message", text: input.prompt });

    // Session continuity (§5): resume the thread's CLI session when it belongs
    // to this runtime; a per-turn runtime override starts fresh and is not saved.
    const resumeId = ownsSession && runtime.capabilities.resume ? thread.sessionId : null;
    // Sessionless runtimes (the gpt harness) replay the persisted transcript.
    const history = runtime.capabilities.resume
      ? undefined
      : historyFor(await listThreadMessages(sql, thread.id), runId);
    const workflowRef =
      thread.kind === "meta" && thread.workflowName
        ? await resolveWorkflowRef(sql, thread.workflowName)
        : null;
    const base: Omit<RunSpec, "id" | "prompt"> = {
      // Meta threads always run from the workflows root, regardless of any
      // folder stored when the thread was created.
      cwd: thread.kind === "meta" ? env.workflowsDir : thread.workspaceDir,
      model: input.model,
      effort: input.effort ?? (thread.kind === "meta" ? "medium" : undefined),
      steerable: runtime.capabilities.steering,
      ...(history ? { history } : {}),
      ...(thread.kind === "meta" ? metaAgentSpec(workflowRef) : {}),
    };

    const runAttempt = async (spec: RunSpec): Promise<Attempt> => {
      liveKey = spec.id;
      let terminal: Attempt | null = null;
      let produced = false;
      for await (const raw of runtime.start(spec)) {
        const ev = await enrichUsage(sql, runtimeId, raw);
        switch (ev.type) {
          case "run.started":
            if (ev.sessionId) {
              await setRunSession(sql, runId, ev.sessionId);
              if (ownsSession && isRealCli) {
                liveSessionId = ev.sessionId;
                await setThreadSession(sql, thread.id, ev.sessionId);
              }
            }
            await writer.append(ev);
            break;
          case "run.usage": {
            const { type: _t, ...u } = ev;
            await usage.record("_run", u);
            await writer.append(ev);
            break;
          }
          case "run.completed":
            terminal = { status: "completed", error: null, result: ev.result, producedContent: produced };
            break;
          case "run.failed":
            terminal = { status: "failed", error: ev.error, result: null, producedContent: produced };
            break;
          default:
            produced = true;
            content.add(ev);
            await writer.append(ev);
        }
      }
      if (aborted) return { status: "aborted", error: "aborted by user", result: null, producedContent: produced };
      return terminal ?? { status: "failed", error: "runtime ended without a result", result: null, producedContent: produced };
    };

    const sessionId = runtimeId === "claude" ? randomUUID() : undefined;
    let attempt = await runAttempt({
      ...base,
      id: runId,
      prompt: input.prompt,
      ...(resumeId ? { resumeSessionId: resumeId } : { sessionId }),
    });

    // Resume fallback (§5 option b, M8): the CLI session is a cache, not the
    // record. If resuming failed before producing anything, replay the
    // persisted transcript into a fresh session.
    if (resumeId && attempt.status === "failed" && !attempt.producedContent && !aborted) {
      logger.warn({ runId, error: attempt.error }, "resume failed; replaying history into a fresh session");
      await writer.append({ type: "thinking.summary", text: `Session resume failed (${attempt.error}); replaying thread history into a fresh session.` });
      const history = await listThreadMessages(sql, thread.id);
      attempt = await runAttempt({
        ...base,
        id: `${runId}:replay`,
        prompt: replayPrompt(history, runId, input.prompt),
        sessionId: runtimeId === "claude" ? randomUUID() : undefined,
      });
    }

    if (content.hasContent) {
      await insertMessage(sql, { threadId: thread.id, role: "assistant", content: content.blocks, runId });
    }
    if (attempt.status === "completed") await writer.append({ type: "run.completed", result: attempt.result });
    else if (attempt.status === "aborted") await writer.append({ type: "run.aborted", reason: attempt.error ?? undefined });
    else await writer.append({ type: "run.failed", error: attempt.error ?? "failed" });
    await writer.flush();
    await finishRun(sql, runId, attempt.status, { error: attempt.status === "completed" ? null : attempt.error, result: attempt.result });
    broadcastStatus(runId, attempt.status, attempt.error);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err, runId }, "thread run failed");
    await writer.append({ type: "run.failed", error: message }).catch(() => {});
    await finishRun(sql, runId, "failed", { error: message }).catch(() => {});
    broadcastStatus(runId, "failed", message);
  } finally {
    activeRuns.delete(runId);
    await touchThread(sql, thread.id).catch(() => {});
    // The CLI may write its generated session name shortly after the turn ends.
    if (liveSessionId && ownsSession && isRealCli) {
      void syncThreadTitleInBackground(sql, thread.id, runtimeId, liveSessionId).catch((err) => {
        logger.warn({ err, runId }, "session title sync failed");
      });
    }
  }
}

/** Option (b): the whole transcript as one prompt. Resends everything — fallback only. */
function replayPrompt(history: Message[], currentRunId: string, prompt: string): string {
  const lines: string[] = [
    "This conversation is being continued in a fresh session. The prior transcript follows; continue from it.",
    "",
  ];
  for (const m of history) {
    if (m.runId === currentRunId && m.role === "user") continue;
    const text = blocksToText(m.content);
    if (text) lines.push(`### ${m.role}`, text, "");
  }
  lines.push("### user", prompt);
  return lines.join("\n");
}

/** Prior turns for a sessionless runtime (gpt harness): tool calls flattened to text. */
function historyFor(history: Message[], currentRunId: string): { role: "user" | "assistant"; content: string }[] {
  const out: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of history) {
    if (m.runId === currentRunId || m.role === "system") continue;
    const text = blocksToText(m.content);
    if (text) out.push({ role: m.role, content: text });
  }
  return out;
}

function blocksToText(content: unknown): string {
  const blocks = (Array.isArray(content) ? content : []) as ContentBlock[];
  return blocks
    .map((b) =>
      b.type === "text"
        ? b.text
        : b.type === "tool_use"
          ? `[tool call ${b.name}: ${JSON.stringify(b.input).slice(0, 400)}]`
          : b.type === "tool_result"
            ? `[tool result: ${String(typeof b.content === "string" ? b.content : JSON.stringify(b.content)).slice(0, 400)}]`
            : "",
    )
    .filter(Boolean)
    .join("\n");
}
