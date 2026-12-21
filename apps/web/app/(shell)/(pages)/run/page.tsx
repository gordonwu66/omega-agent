"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import type { Run } from "@omega/contracts";
import { ArrowLeftIcon } from "lucide-react";
import { fetchRun, fetchThreadDetail } from "@/lib/client-api";
import { useResource } from "@/lib/use-resource";
import { RunInspector } from "@/components/run-inspector";

/**
 * Run page (SYSTEM_DESIGN §12, WORKFLOW_UI.md): mounts the shared RunInspector
 * for both thread turns and workflow runs. Route: /run?id=<runId> (static-export
 * friendly); the inspector keeps the selected tab and span in the URL.
 */

function RunContent() {
  const id = useSearchParams().get("id") ?? "";
  const { data, loading, reload } = useResource(async () => {
    if (!id) return null;
    const detail = await fetchRun(id);
    if (!detail) return null;
    let threadRuns = null;
    if (detail.run.threadId) {
      try {
        threadRuns = (await fetchThreadDetail(detail.run.threadId)).runs;
      } catch {
        /* server down: run-level usage still available below */
      }
    }
    return { detail, threadRuns };
  }, [id]);

  if (loading) {
    return (
      <div className="mx-auto w-full max-w-5xl px-6 pb-12">
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="mx-auto w-full max-w-5xl px-6 pb-12">
        <Link
          href="/"
          className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeftIcon className="size-4" />
          Back
        </Link>
        <p className="mt-4 text-sm text-muted-foreground">Run not found.</p>
      </div>
    );
  }

  const { detail, threadRuns } = data;
  const { run } = detail;
  const turnSummary = threadRuns?.find((r) => r.id === run.id) ?? null;

  return (
    <div className="mx-auto w-full max-w-5xl px-6 pb-12">
      <div className="mb-6">
        <Link
          href={
            run.threadId
              ? `/thread?id=${run.threadId}`
              : run.workflowName
                ? `/workflow?name=${encodeURIComponent(run.workflowName)}`
                : "/"
          }
          className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeftIcon className="size-4" />
          Back
        </Link>
      </div>

      <RunInspector
        detail={detail}
        onChanged={reload}
        usageRun={
          turnSummary
            ? {
                inputTokens: turnSummary.inputTokens,
                outputTokens: turnSummary.outputTokens,
                cacheReadTokens: turnSummary.cacheReadTokens,
                costUsd: turnSummary.costUsd,
                costSource: turnSummary.costSource as Run["costSource"],
              }
            : null
        }
      />
    </div>
  );
}

export default function RunPage() {
  return (
    <Suspense fallback={null}>
      <RunContent />
    </Suspense>
  );
}
