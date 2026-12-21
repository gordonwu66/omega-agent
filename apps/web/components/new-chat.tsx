"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Runtimes } from "@omega/contracts";
import { createThread, startThreadTurn } from "@/lib/client-api";
import {
  agentNames,
  newChatAgents,
  runtimeForAgent,
  type NewChatAgent,
} from "@/components/agent-identity";
import { ChatComposer } from "@/components/chat-composer";
import { useModelSelection } from "@/lib/use-model-selection";
import { useFolder } from "@/lib/use-folder";
import { setPendingThread } from "@/lib/pending-thread";
import { ChatShell } from "@/components/chat-shell";
import { ChatWelcome } from "@/components/chat-welcome";
import { FolderPicker } from "@/components/folder-picker";
import {
  WorkflowPicker,
  useWorkflowSelection,
  type WorkflowOption,
} from "@/components/workflow-picker";

/**
 * The blank home panel: no thread exists until the first submit, which creates
 * the thread, starts the turn over REST, then lands on `/threads/[id]` where
 * the socket replay picks up the run.
 */
export function NewChat({
  runtimes,
  defaultFolder = null,
  workflows = [],
}: {
  /** `null` while still loading: the panel renders optimistically with sending disabled. */
  runtimes: Runtimes | null;
  /** Where an unpicked thread's workspace will live (server's shared workspace dir). */
  defaultFolder?: string | null;
  /** Workflows the meta agent can be scoped to (each is a workflows/ subdirectory). */
  workflows?: WorkflowOption[];
}) {
  const router = useRouter();
  const pendingRuntimes = runtimes === null;
  const loadedAvailable = (runtimes ?? [])
    .filter((r) => r.available)
    .map((r): NewChatAgent => (r.id === "gpt" ? "meta" : r.id));
  // Until runtimes arrive, show every agent as selectable rather than flashing them disabled.
  const availableAgents: readonly NewChatAgent[] = pendingRuntimes ? newChatAgents : loadedAvailable;
  const defaultAgent: NewChatAgent = availableAgents.includes("meta")
    ? "meta"
    : (availableAgents[0] ?? "meta");
  // `null` = user hasn't picked; follow the default as runtimes load.
  const [pickedAgent, setAgent] = useState<NewChatAgent | null>(null);
  const agent = pickedAgent && availableAgents.includes(pickedAgent) ? pickedAgent : defaultAgent;
  const isMeta = agent === "meta";
  const runtime = runtimeForAgent(agent);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runtimeAvailable = !pendingRuntimes && availableAgents.includes(agent);
  const selection = useModelSelection(runtimes ?? [], runtime);
  const { folder, savedFolders, setFolder, removeFolder } = useFolder();
  const { workflow, setWorkflow } = useWorkflowSelection();

  async function submit() {
    const text = prompt.trim();
    if (!text || busy || !runtimeAvailable || !runtimes) return;
    setBusy(true);
    setError(null);
    try {
      const title = text.length > 60 ? `${text.slice(0, 57)}…` : text;
      const thread = await createThread({
        title,
        runtime,
        kind: isMeta ? "meta" : "chat",
        ...(folder && !isMeta ? { workspaceDir: folder } : {}),
        ...(workflow && isMeta ? { workflowName: workflow } : {}),
      });
      const { runId } = await startThreadTurn(thread.id, text, { runtime, ...selection.request });
      setPendingThread({
        thread,
        runId,
        prompt: text,
        runtimes,
        workflowTitle:
          isMeta && workflow ? (workflows.find((w) => w.name === workflow)?.title ?? null) : null,
      });
      router.push(`/thread?id=${thread.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <ChatShell
      title="New chat"
      composer={
        <ChatComposer
          value={prompt}
          onChange={(v) => {
            setPrompt(v);
            setError(null);
          }}
          onSubmit={() => void submit()}
          busy={busy}
          runtimeAvailable={runtimeAvailable}
          placeholder="Send a message..."
          runtime={runtime}
          isMeta={isMeta}
          selection={selection}
          folder={
            isMeta ? (
              <WorkflowPicker workflows={workflows} value={workflow} onChange={setWorkflow} />
            ) : (
              <FolderPicker
                value={folder}
                saved={savedFolders}
                defaultPath={defaultFolder}
                onChange={setFolder}
                onRemove={removeFolder}
              />
            )
          }
          error={error}
          notice={
            pendingRuntimes
              ? null
              : !availableAgents.length
              ? "No runtime available — install a CLI or configure one in Settings."
              : !runtimeAvailable
                ? `${agentNames[agent]} is unavailable. Choose another agent.`
                : null
          }
        />
      }
    >
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 pt-6 pb-44 sm:px-6">
        {busy ? (
          <div className="flex min-h-[55vh] items-center justify-center font-mono text-xs text-[#a1a1a1]">
            starting…
          </div>
        ) : (
          <ChatWelcome
            agent={agent}
            availableAgents={availableAgents}
            onAgentChange={(next) => {
              setAgent(next);
              setError(null);
            }}
          />
        )}
      </div>
    </ChatShell>
  );
}
