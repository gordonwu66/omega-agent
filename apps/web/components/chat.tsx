"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { RuntimeId, Runtimes, Thread } from "@omega/contracts";
import type { ThreadDetailDTO } from "@/lib/client-api";
import { startThreadTurn } from "@/lib/client-api";
import { useRunStream } from "@/lib/use-run-stream";
import { useModelSelection } from "@/lib/use-model-selection";
import { useStickToBottom } from "@/lib/use-stick-to-bottom";
import { ChatComposer, type SlashCommand } from "@/components/chat-composer";
import { ChatShell } from "@/components/chat-shell";
import { useShell } from "@/components/app-shell";
import { ChatWelcome } from "@/components/chat-welcome";
import { FolderBadge } from "@/components/folder-picker";
import { WorkflowBadge } from "@/components/workflow-picker";
import { GitChanges, GitPanel, GitResizeHandle } from "@/components/git-changes";
import {
  AgentTurn,
  UserMessage,
  buildItems,
} from "@/components/chat-parts";

// Widths are percentages of the chat + panel container.
const GIT_PANEL_WIDTH_KEY = "omega:git-panel-width-pct";
const GIT_PANEL_DEFAULT_WIDTH = 45;
const GIT_PANEL_MIN_WIDTH = 25;
const GIT_PANEL_MAX_WIDTH = 75;

/**
 * The chat surface: RSC initial render of history, live turn via socket.
 * History and streaming turns share one left-aligned transcript layout.
 */

export function Chat({
  thread,
  detail,
  runtimes,
  workflowTitle = null,
  initialRunId,
  onRefresh,
}: {
  thread: Thread;
  detail: ThreadDetailDTO | null;
  runtimes: Runtimes;
  /** Display title of the meta thread's scoped workflow, when it has one. */
  workflowTitle?: string | null;
  initialRunId: string | null;
  /** Re-fetch thread detail after a run settles or starts (static export: no RSC refresh). */
  onRefresh?: () => void;
}) {
  const router = useRouter();
  const { drawerOpen } = useShell();
  const [startedRunId, setStartedRunId] = useState<string | null>(null);
  const liveRunId = startedRunId ?? detail?.activeRunId ?? initialRunId ?? null;
  const stream = useRunStream(liveRunId);
  const [prompt, setPrompt] = useState("");
  const [gitOpen, setGitOpen] = useState(false);
  const [gitWidth, setGitWidth] = useState(GIT_PANEL_DEFAULT_WIDTH);
  const [busy, setBusy] = useState(false);
  const [followUp, setFollowUp] = useState<{
    runId: string;
    text: string;
    request: { model?: string; effort?: string };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scrollRef = useStickToBottom();
  const abortRef = useRef(stream.abort);
  abortRef.current = stream.abort;

  // Remember the git split-panel width across visits.
  useEffect(() => {
    const saved = Number(window.localStorage.getItem(GIT_PANEL_WIDTH_KEY));
    if (Number.isFinite(saved) && saved >= GIT_PANEL_MIN_WIDTH && saved <= GIT_PANEL_MAX_WIDTH) {
      setGitWidth(saved);
    }
  }, []);
  useEffect(() => {
    window.localStorage.setItem(GIT_PANEL_WIDTH_KEY, String(gitWidth));
  }, [gitWidth]);

  const items = useMemo(() => buildItems(stream.events, detail), [stream.events, detail]);

  const currentRun = stream.run?.id === liveRunId ? stream.run : null;
  const running =
    currentRun?.status === "running" ||
    currentRun?.status === "queued" ||
    (liveRunId != null &&
      currentRun == null &&
      (detail?.activeRunId === liveRunId || startedRunId === liveRunId));

  const effectiveRuntime = (currentRun?.runtime as RuntimeId | undefined) ?? thread.runtime;
  const steering = runtimes.find((r) => r.id === effectiveRuntime)?.capabilities.steering ?? false;

  const pickRuntime = effectiveRuntime;
  const runtimeAvailable =
    runtimes.length > 0 && (runtimes.find((r) => r.id === pickRuntime)?.available ?? false);
  const selection = useModelSelection(runtimes, pickRuntime);

  const traceRunId = liveRunId ?? detail?.runs?.at(-1)?.id ?? null;

  // Refresh history-derived data (cost, sidebar, messages) once a run settles.
  const runStatus = currentRun?.status;
  useEffect(() => {
    if (runStatus === "completed" || runStatus === "failed" || runStatus === "aborted") {
      onRefresh?.();
    }
  }, [runStatus, onRefresh]);

  // Escape stops a run only when no menu or drawer is open.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (drawerOpen) return; // AppShell closes the drawer first
      const target = e.target as HTMLElement | null;
      if (target?.closest('[role="dialog"], [role="listbox"], [data-radix-popper-content-wrapper]')) return;
      if (!running || !liveRunId) return;
      void abortRef.current(liveRunId);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawerOpen, running, liveRunId]);

  const startTurn = useCallback(async (text: string, request: { model?: string; effort?: string }) => {
    setBusy(true);
    setError(null);
    setPrompt("");
    try {
      const { runId } = await startThreadTurn(thread.id, text, request);
      setStartedRunId(runId);
      onRefresh?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPrompt(text);
    }
    setBusy(false);
  }, [thread.id, onRefresh]);

  // The history refresh can clear liveRunId before the steering ack arrives.
  const followUpSettled = followUp != null && (
    (currentRun?.id === followUp.runId && !running) ||
    (detail?.activeRunId !== followUp.runId &&
      detail?.runs.some((run) => run.id === followUp.runId && run.status !== "queued" && run.status !== "running"))
  );
  useEffect(() => {
    if (!followUp || !followUpSettled) return;
    setFollowUp(null);
    void startTurn(followUp.text, followUp.request);
  }, [followUp, followUpSettled, startTurn]);

  async function submit() {
    const text = prompt.trim();
    if (!text || busy || running || !runtimeAvailable) return;
    await startTurn(text, selection.request);
  }

  async function steer() {
    const text = prompt.trim();
    if (!text || !liveRunId || busy) return;
    setBusy(true);
    setError(null);
    setPrompt("");
    const res = await stream.steer(liveRunId, text);
    if (res.retryAsNextTurn === true) {
      setPrompt(text);
      setFollowUp({ runId: liveRunId, text, request: selection.request });
      onRefresh?.();
      return;
    }
    if (!res.ok) {
      setError(typeof res.error === "string" ? res.error : "failed to steer");
      setPrompt(text);
    }
    setBusy(false);
  }

  async function stop() {
    if (!liveRunId) return;
    await stream.abort(liveRunId);
  }

  const commands = useMemo<SlashCommand[]>(() => {
    const list: SlashCommand[] = [
      { name: "/new", description: "start a new chat", run: () => router.push("/") },
    ];
    if (traceRunId) {
      list.push({
        name: "/trace",
        description: "open the latest run trace",
        run: () => router.push(`/run?id=${traceRunId}`),
      });
    }
    if (running && liveRunId) {
      list.push({
        name: "/stop",
        description: "stop the running turn",
        run: () => void abortRef.current(liveRunId),
      });
    }
    return list;
  }, [router, traceRunId, running, liveRunId]);

  const agent = thread.kind === "meta" ? "meta" : pickRuntime;

  const gitRefreshKey = `${detail?.runs?.length ?? 0}:${runStatus ?? ""}`;

  const headerActions = (
    <>
      {thread.kind !== "meta" ? (
        <>
          <FolderBadge folder={thread.folder} workspaceDir={thread.workspaceDir} />
          <GitChanges
            threadId={thread.id}
            refreshKey={gitRefreshKey}
            open={gitOpen}
            onToggle={() => setGitOpen((v) => !v)}
          />
        </>
      ) : thread.workflowName ? (
        <WorkflowBadge name={thread.workflowName} title={workflowTitle} />
      ) : null}
    </>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
    <ChatShell
      title={thread.title}
      headerActions={headerActions}
      scrollRef={scrollRef}
      composer={
        <ChatComposer
          value={prompt}
          onChange={(v) => {
            setPrompt(v);
            setError(null);
          }}
          onSubmit={() => void submit()}
          onSteer={() => void steer()}
          onStop={() => void stop()}
          running={running}
          steering={steering}
          busy={busy}
          autoFocus={initialRunId != null}
          runtimeAvailable={runtimeAvailable}
          placeholder="Send a message..."
          runtime={pickRuntime}
          isMeta={thread.kind === "meta"}
          selection={selection}
          commands={commands}
          error={error}
          notice={
            followUp
              ? "Sending follow-up when the current turn finishes…"
              : !runtimeAvailable
                ? "No runtime available — install a CLI or configure one in Settings."
                : null
          }
        />
      }
    >
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 pt-2 pb-44 sm:px-6">
        {items.length === 0 ? (
          running ? (
            <p className="py-8 text-center font-mono text-xs text-[#a1a1a1]">starting…</p>
          ) : thread.sessionId ? (
            <p className="py-8 text-center font-mono text-xs text-[#a1a1a1]">
              No messages yet — say something below.
            </p>
          ) : (
            <ChatWelcome agent={thread.kind === "meta" ? "meta" : thread.runtime} />
          )
        ) : (
          <div className="flex min-w-0 flex-col">
            {items.map((item) =>
              item.kind === "user" ? (
                <UserMessage key={item.id} item={item} />
              ) : (
                <AgentTurn key={item.id} item={item} agent={agent} />
              ),
            )}
          </div>
        )}
      </div>
    </ChatShell>
    {gitOpen ? (
      <>
        <GitResizeHandle
          width={gitWidth}
          onWidthChange={setGitWidth}
          onDoubleClick={() => setGitWidth(GIT_PANEL_DEFAULT_WIDTH)}
          min={GIT_PANEL_MIN_WIDTH}
          max={GIT_PANEL_MAX_WIDTH}
        />
        <div style={{ width: `${gitWidth}%` }} className="min-h-0 shrink-0">
          <GitPanel
            threadId={thread.id}
            refreshKey={gitRefreshKey}
            onClose={() => setGitOpen(false)}
          />
        </div>
      </>
    ) : null}
    </div>
  );
}
