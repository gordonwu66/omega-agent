"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { WorkflowDetail } from "./workflow-detail";

function WorkflowContent() {
  const name = useSearchParams().get("name") ?? "";
  if (!name) {
    return (
      <div className="mx-auto w-full max-w-5xl px-6 pb-12">
        <p className="text-sm text-muted-foreground">No workflow specified.</p>
      </div>
    );
  }
  return <WorkflowDetail name={name} />;
}

export default function WorkflowPage() {
  return (
    <Suspense fallback={null}>
      <WorkflowContent />
    </Suspense>
  );
}
