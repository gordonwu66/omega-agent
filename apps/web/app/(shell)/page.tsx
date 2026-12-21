"use client";

import type { Runtimes } from "@omega/contracts";
import { NewChat } from "@/components/new-chat";
import type { WorkflowOption } from "@/components/workflow-picker";
import { fetchRuntimes, fetchSettings, fetchWorkflows } from "@/lib/client-api";
import { useResource } from "@/lib/use-resource";

interface HomeData {
  runtimes: Runtimes;
  defaultFolder: string | null;
  workflows: WorkflowOption[];
}

/** Last loaded home data, so revisiting "New" renders with it instantly while refetching. */
let cached: HomeData | null = null;

/**
 * Home is the blank composer: the thread exists only on first submit. It
 * renders optimistically — before the runtimes/settings/workflows fetch lands
 * the composer shows with sending disabled, then fills in.
 */
export default function Home() {
  const { data, loading } = useResource(
    () =>
      Promise.all([fetchRuntimes(), fetchSettings(), fetchWorkflows()]).then(
        ([runtimes, settings, workflows]): HomeData => {
          cached = {
            runtimes: runtimes ?? [],
            defaultFolder: settings?.workspaceDir ?? null,
            workflows: (workflows?.items ?? []).map((w) => ({ name: w.name, title: w.title })),
          };
          return cached;
        },
      ),
    [],
  );

  const view = data ?? cached;

  return (
    <NewChat
      runtimes={view?.runtimes ?? (loading ? null : [])}
      defaultFolder={view?.defaultFolder ?? null}
      workflows={view?.workflows ?? []}
    />
  );
}
