"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { ThreadKindFilter, ThreadListItem, ThreadListPage } from "@omega/contracts";
import { PageHeader } from "@/components/page-header";
import { AllThreads } from "@/components/all-threads";
import { fetchThreads } from "@/lib/client-api";
import { usePagedList } from "@/lib/use-paged-list";

const PAGE_SIZE = 25;

function AllThreadsContent() {
  const params = useSearchParams();
  const [workspace, setWorkspace] = useState(params.get("workspace") ?? "all");
  const kindParam = params.get("kind");
  const [kind, setKind] = useState<ThreadKindFilter>(
    kindParam === "meta" || kindParam === "chat" ? kindParam : "all",
  );
  const [q, setQ] = useState(params.get("q") ?? "");
  const folder = workspace === "all" ? undefined : workspace;

  const { items, data, nextCursor, loading, loadingMore, unreachable, loadMore } =
    usePagedList<ThreadListItem, ThreadListPage>(
    (cursor) => fetchThreads({ kind, folder, q: q || undefined, cursor, limit: PAGE_SIZE }),
    [kind, folder ?? "", q],
  );

  // Keep filters in the URL so the view survives refresh and back/forward.
  useEffect(() => {
    const usp = new URLSearchParams();
    if (workspace !== "all") usp.set("workspace", workspace);
    if (kind !== "all") usp.set("kind", kind);
    if (q) usp.set("q", q);
    const qs = usp.toString();
    window.history.replaceState(null, "", qs ? `/threads/all?${qs}` : "/threads/all");
  }, [workspace, kind, q]);

  return (
    <div className="mx-auto w-full max-w-3xl px-6 pb-12">
      <PageHeader
        title="All threads"
        description="Every agent chat and meta-agent thread, filtered by workspace."
      />
      <AllThreads
        items={items}
        facets={data?.facets ?? null}
        workspace={workspace}
        kind={kind}
        q={q}
        loading={loading}
        unreachable={unreachable}
        onWorkspaceChange={setWorkspace}
        onKindChange={setKind}
        onSearchChange={setQ}
        nextCursor={nextCursor}
        loadingMore={loadingMore}
        onLoadMore={loadMore}
      />
    </div>
  );
}

export default function AllThreadsPage() {
  return (
    <Suspense fallback={null}>
      <AllThreadsContent />
    </Suspense>
  );
}
