import type { Runtimes, Thread } from "@omega/contracts";
import type { ThreadDetailDTO } from "@/lib/client-api";

/**
 * Optimistic handoff from the new-chat screen to `/thread`: the thread and its
 * first run already exist on the server, but the thread page's initial detail
 * fetch hasn't resolved yet. Seeding the page with this snapshot lets it render
 * the full chat surface (header, user message, live stream) immediately.
 */
export interface PendingThread {
  thread: Thread;
  detail: ThreadDetailDTO;
  runtimes: Runtimes;
  workflowTitle: string | null;
}

const pending = new Map<string, PendingThread>();

export function setPendingThread(input: {
  thread: Thread;
  runId: string;
  prompt: string;
  runtimes: Runtimes;
  workflowTitle?: string | null;
}): void {
  const { thread, runId, prompt, runtimes, workflowTitle = null } = input;
  const now = new Date().toISOString();
  pending.set(thread.id, {
    thread,
    runtimes,
    workflowTitle,
    detail: {
      ...thread,
      messages: [
        {
          id: `pending-${runId}`,
          role: "user",
          content: [{ type: "text", text: prompt }],
          runId,
          createdAt: now,
        },
      ],
      runs: [
        {
          id: runId,
          status: "running",
          error: null,
          runtime: thread.runtime,
          model: null,
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          cacheCreationTokens: null,
          costUsd: null,
          costSource: null,
          createdAt: now,
        },
      ],
      activeRunId: runId,
    },
  });
}

export function getPendingThread(id: string): PendingThread | null {
  return pending.get(id) ?? null;
}

export function clearPendingThread(id: string): void {
  pending.delete(id);
}
