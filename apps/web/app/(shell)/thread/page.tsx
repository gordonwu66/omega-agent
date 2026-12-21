"use client";

import { Suspense, useEffect, useMemo } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { Thread } from "@omega/contracts";
import { Chat } from "@/components/chat";
import { fetchRuntimes, fetchThreadDetail, fetchWorkflows } from "@/lib/client-api";
import { clearPendingThread, getPendingThread } from "@/lib/pending-thread";
import { useResource } from "@/lib/use-resource";

function ThreadContent() {
  const id = useSearchParams().get("id") ?? "";
  const pending = useMemo(() => (id ? getPendingThread(id) : null), [id]);
  const { data, loading, reload } = useResource(async () => {
    if (!id) return null;
    let detail;
    try {
      detail = await fetchThreadDetail(id);
    } catch {
      return null;
    }
    const [runtimes, workflows] = await Promise.all([
      fetchRuntimes(),
      detail.kind === "meta" && detail.workflowName ? fetchWorkflows() : Promise.resolve(null),
    ]);
    const thread: Thread = {
      id: detail.id,
      title: detail.title,
      runtime: detail.runtime,
      kind: detail.kind,
      sessionId: detail.sessionId,
      workspaceDir: detail.workspaceDir,
      folder: detail.folder,
      workflowName: detail.workflowName,
      createdAt: detail.createdAt,
      updatedAt: detail.updatedAt,
    };
    return {
      thread,
      detail,
      runtimes: runtimes ?? [],
      workflowTitle: workflows?.items.find((w) => w.name === detail.workflowName)?.title ?? null,
    };
  }, [id]);

  // Drop the optimistic snapshot once the real detail has arrived.
  useEffect(() => {
    if (data && pending) clearPendingThread(id);
  }, [data, pending, id]);

  const view = data ?? (loading && pending ? pending : null);

  if (!view) {
    if (loading) {
      return (
        <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center font-mono text-xs text-[#a1a1a1]">
          loading…
        </main>
      );
    }
    return (
      <main className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 font-mono text-xs text-[#a1a1a1]">
        <span>Thread not found.</span>
        <Link href="/" className="underline underline-offset-4 hover:text-foreground">
          Start a new chat
        </Link>
      </main>
    );
  }

  return (
    <Chat
      key={view.thread.id}
      thread={view.thread}
      detail={view.detail}
      runtimes={view.runtimes}
      workflowTitle={view.workflowTitle}
      initialRunId={view.detail.activeRunId ?? pending?.detail.activeRunId ?? null}
      onRefresh={reload}
    />
  );
}

export default function ThreadPage() {
  return (
    <Suspense fallback={null}>
      <ThreadContent />
    </Suspense>
  );
}
