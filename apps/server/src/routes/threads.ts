import { randomUUID } from "node:crypto";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { Hono } from "hono";
import { createThreadInputSchema, startThreadRunInputSchema, threadListQuerySchema, type Thread } from "@omega/contracts";
import { createThread, deleteThread, getThread, listSidebarThreads, listThreadsPage, type Db } from "@omega/db";
import { env } from "../env.js";
import { resolveExistingFolder } from "../folder.js";
import { gitDiff, gitStatus } from "../git/status.js";
import { logger } from "../logger.js";
import { startThreadRun } from "../runs/thread-executor.js";
import { activeThreadRun } from "../runs/writer.js";
import { syncThreadTitles } from "../services/session-titles.js";
import { parseBody } from "./util.js";

/** Thread CRUD + turns (SYSTEM_DESIGN §9). Chat threads share one workspace cwd unless a folder is picked (§3). */
export function threadRoutes(sql: Db): Hono {
  const app = new Hono();

  app.get("/", async (c) => {
    const parsed = threadListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: parsed.error.message }, 400);
    let page = await listThreadsPage(sql, parsed.data);
    // Adopt CLI-generated session names (Claude Code / Codex) for the visible page.
    if (await syncThreadTitles(sql, page.items)) page = await listThreadsPage(sql, parsed.data);
    return c.json(page);
  });

  // Bounded sidebar sections (top threads per folder + totals).
  app.get("/sidebar", async (c) => c.json(await listSidebarThreads(sql)));

  app.post("/", async (c) => {
    const body = await c.req.json().catch(() => null);
    const parsed = createThreadInputSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return c.json({ error: parsed.error.message }, 400);
    }
    const { kind } = parsed.data;
    // Meta threads are pinned to the in-process gpt harness and always run in
    // their default workspace.
    const runtime = kind === "meta" ? "gpt" : parsed.data.runtime;
    let folder: string | null = null;
    if (kind !== "meta" && parsed.data.workspaceDir) {
      const resolved = await resolveExistingFolder(parsed.data.workspaceDir);
      if (!resolved.ok) return c.json({ error: resolved.error }, 400);
      folder = resolved.folder;
    }
    // Meta threads may be scoped to one workflow: a direct subdirectory of workflows/.
    let workflowName: string | null = null;
    if (kind === "meta" && parsed.data.workflowName) {
      workflowName = parsed.data.workflowName;
      const dir = path.join(env.workflowsDir, workflowName);
      const info = await stat(dir).catch(() => null);
      if (!info?.isDirectory()) {
        return c.json({ error: `workflow not found: ${workflowName}` }, 400);
      }
    }
    const thread = await newThread(sql, parsed.data.title, runtime, kind, folder, workflowName);
    return c.json(thread, 201);
  });

  app.get("/:id", async (c) => {
    const thread = await getThread(sql, c.req.param("id"));
    if (!thread) return c.json({ error: "thread not found" }, 404);
    const active = activeThreadRun(thread.id);
    return c.json({ ...thread, activeRunId: active?.runId ?? null });
  });

  app.delete("/:id", async (c) => {
    const id = c.req.param("id");
    const active = activeThreadRun(id);
    if (active) await active.abort("thread deleted");
    const deleted = await deleteThread(sql, id);
    if (!deleted) return c.json({ error: "thread not found" }, 404);
    // The workspace dir is shared (or user-picked), so it is never removed here.
    return c.body(null, 204);
  });

  app.post("/:id/runs", async (c) => {
    const input = await parseBody(c, startThreadRunInputSchema);
    const run = await startThreadRun(sql, c.req.param("id"), input);
    return c.json({ runId: run.id, run }, 202);
  });

  // Read-only git view of the thread's home directory (the folder it runs in).
  app.get("/:id/git", async (c) => {
    const thread = await getThread(sql, c.req.param("id"));
    if (!thread) return c.json({ error: "thread not found" }, 404);
    return c.json(await gitStatus(threadCwd(thread)));
  });

  app.get("/:id/git/diff", async (c) => {
    const thread = await getThread(sql, c.req.param("id"));
    if (!thread) return c.json({ error: "thread not found" }, 404);
    const cwd = threadCwd(thread);
    const staged = c.req.query("staged") === "1" || c.req.query("staged") === "true";
    const path = c.req.query("path") || undefined;
    return c.json({ diff: await gitDiff(cwd, { staged, path }) });
  });

  return app;
}

/** The directory a thread's agents actually run in (matches thread-executor). */
function threadCwd(thread: Pick<Thread, "kind" | "workspaceDir">): string {
  return thread.kind === "meta" ? env.workflowsDir : thread.workspaceDir;
}

export async function newThread(
  sql: Db,
  title: string | undefined,
  runtime: Thread["runtime"],
  kind: "chat" | "meta",
  folder: string | null = null,
  workflowName: string | null = null,
) {
  const id = randomUUID();
  // Meta threads have no folder choice: they always work from the workflows root.
  const workspaceDir =
    kind === "meta" ? env.workflowsDir : (folder ?? env.workspaceDir);
  if (!folder) await mkdir(workspaceDir, { recursive: true });
  const thread = await createThread(sql, {
    id,
    title: title ?? defaultTitle(kind, runtime),
    runtime,
    kind,
    workspaceDir,
    folder,
    workflowName: kind === "meta" ? workflowName : null,
  });
  logger.info({ threadId: id, runtime, kind }, "thread created");
  return thread;
}

function defaultTitle(kind: "chat" | "meta", runtime: string): string {
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  if (kind === "meta") return `Meta agent · ${stamp}`;
  return `Thread · ${runtime} · ${stamp}`;
}
