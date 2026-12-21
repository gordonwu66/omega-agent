import { readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ThreadListItem } from "@omega/contracts";
import { setThreadTitle, type Db } from "@omega/db";
import { logger } from "../logger.js";
import { broadcastThreadUpdated } from "../runs/writer.js";

/**
 * The CLI agents name their own sessions (Claude Code's `ai-title` entry,
 * Codex's `session_index.jsonl` thread_name). Omega threads are created with
 * the first user message as a placeholder title; once the CLI writes its
 * generated name we adopt it.
 */

function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
}

function codexHome(): string {
  return process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
}

async function claudeSessionTitle(sessionId: string): Promise<string | null> {
  // Session ids become file names; only UUID-ish ids are ever stored, but be strict.
  if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) return null;
  const root = path.join(claudeConfigDir(), "projects");
  let dirs: string[];
  try {
    dirs = await readdir(root);
  } catch {
    return null;
  }
  for (const dir of dirs) {
    const file = path.join(root, dir, `${sessionId}.jsonl`);
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch {
      continue;
    }
    let title: string | null = null;
    for (const line of text.split("\n")) {
      if (!line.includes('"ai-title"')) continue;
      try {
        const ev = JSON.parse(line);
        if (ev.type === "ai-title" && typeof ev.aiTitle === "string" && ev.aiTitle.trim()) {
          title = ev.aiTitle.trim();
        }
      } catch {
        /* ignore malformed lines */
      }
    }
    return title;
  }
  return null;
}

async function codexSessionTitle(sessionId: string): Promise<string | null> {
  const file = path.join(codexHome(), "session_index.jsonl");
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return null;
  }
  let best: { at: number; name: string } | null = null;
  for (const line of text.split("\n")) {
    if (!line.includes(sessionId)) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.id !== sessionId || typeof ev.thread_name !== "string" || !ev.thread_name.trim()) continue;
      const at = Date.parse(ev.updated_at ?? "") || 0;
      if (!best || at >= best.at) best = { at, name: ev.thread_name.trim() };
    } catch {
      /* ignore malformed lines */
    }
  }
  return best?.name ?? null;
}

export async function resolveSessionTitle(runtime: string, sessionId: string): Promise<string | null> {
  if (runtime === "claude") return claudeSessionTitle(sessionId);
  if (runtime === "codex") return codexSessionTitle(sessionId);
  return null;
}

/** Session ids whose CLI-generated title has already been adopted this process. */
const resolved = new Set<string>();
/** Negative lookups are throttled so listing threads doesn't re-read session files every request. */
const retryAfter = new Map<string, number>();
const NEGATIVE_TTL_MS = 15_000;

/**
 * Adopt CLI session names for any threads that have a session but still carry
 * their placeholder title. Returns true when at least one title changed.
 */
export async function syncThreadTitles(sql: Db, threads: ThreadListItem[]): Promise<boolean> {
  let changed = false;
  await Promise.all(
    threads.map(async (t) => {
      if (t.kind === "meta" || !t.sessionId) return;
      if (t.runtime !== "claude" && t.runtime !== "codex") return;
      if (resolved.has(t.sessionId)) return;
      const retry = retryAfter.get(t.sessionId);
      if (retry && Date.now() < retry) return;
      const title = await resolveSessionTitle(t.runtime, t.sessionId);
      if (!title) {
        retryAfter.set(t.sessionId, Date.now() + NEGATIVE_TTL_MS);
        return;
      }
      resolved.add(t.sessionId);
      retryAfter.delete(t.sessionId);
      if (title === t.title) return;
      await setThreadTitle(sql, t.id, title);
      broadcastThreadUpdated(t.id, title);
      changed = true;
    }),
  );
  return changed;
}

/**
 * After a turn settles, the CLI may still be generating the session name.
 * Poll briefly in the background and adopt it as soon as it appears.
 */
export async function syncThreadTitleInBackground(
  sql: Db,
  threadId: string,
  runtime: string,
  sessionId: string,
): Promise<void> {
  const delays = [0, 1_000, 2_000, 4_000, 8_000, 15_000];
  let waited = 0;
  for (const delay of delays) {
    if (delay > waited) {
      await new Promise((r) => setTimeout(r, delay - waited));
      waited = delay;
    }
    const title = await resolveSessionTitle(runtime, sessionId);
    if (!title) continue;
    resolved.add(sessionId);
    retryAfter.delete(sessionId);
    try {
      await setThreadTitle(sql, threadId, title);
      broadcastThreadUpdated(threadId, title);
    } catch (err) {
      logger.warn({ err, threadId }, "failed to persist session title");
    }
    return;
  }
}
