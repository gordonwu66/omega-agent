"use client";

import { useEffect, useState } from "react";
import type { Comment, CommentKind } from "@omega/contracts";
import { addComment, deleteComment, updateComment } from "@/lib/client-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const KIND_LABEL: Record<CommentKind, string> = {
  issue: "issue",
  suggestion: "suggestion",
  note: "note",
};

/** One comment anchored to a run or a span; resolve/reopen/delete inline. */
export function CommentItem({
  comment,
  onChanged,
  onOpenSpan,
}: {
  comment: Comment;
  onChanged: () => void | Promise<void>;
  /** Open the span this comment is anchored to (trace tab, selected span). */
  onOpenSpan?: (callId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resolved = comment.resolvedAt != null;

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`rounded border px-2 py-1.5 text-sm ${resolved ? "border-border/60 opacity-70" : "border-border"}`}>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <Badge
          variant={comment.kind === "issue" ? "destructive" : comment.kind === "suggestion" ? "warning" : "outline"}
        >
          {KIND_LABEL[comment.kind]}
        </Badge>
        {comment.callId && onOpenSpan ? (
          <button
            type="button"
            className="font-mono text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            title="Open this comment's span in the trace"
            onClick={() => onOpenSpan(comment.callId as string)}
          >
            {comment.spanLabel ?? comment.callId}
          </button>
        ) : (
          <span className="font-mono text-muted-foreground">
            {comment.spanLabel ?? (comment.callId ? comment.callId : "(run)")}
          </span>
        )}
        {comment.author === "agent" ? <Badge variant="outline">meta-agent</Badge> : null}
        {resolved ? <Badge variant="success">resolved</Badge> : null}
        <span className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-xs"
            disabled={busy}
            onClick={() =>
              void act(() => updateComment(comment.runId, comment.id, { resolved: !resolved }))
            }
          >
            {resolved ? "Reopen" : "Resolve"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-xs text-muted-foreground"
            disabled={busy}
            onClick={() => void act(() => deleteComment(comment.runId, comment.id))}
          >
            Delete
          </Button>
        </span>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words">{comment.body}</p>
      {comment.resolvedNote ? (
        <p className="mt-1 text-xs text-muted-foreground">resolution: {comment.resolvedNote}</p>
      ) : null}
      {error ? <p className="mt-1 text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

/** Inline composer for a run-level or span-level comment. */
export function CommentComposer({
  runId,
  callId,
  spanLabel,
  onChanged,
  placeholder,
  openSignal,
}: {
  runId: string;
  callId?: string | null;
  spanLabel?: string | null;
  onChanged: () => void | Promise<void>;
  placeholder?: string;
  /** Increment to open the composer (keyboard shortcut `C`). */
  openSignal?: number;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<CommentKind>("issue");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (openSignal) setOpen(true);
  }, [openSignal]);

  if (!open) {
    return (
      <Button size="sm" variant="ghost" className="h-6 px-1.5 text-xs text-muted-foreground" onClick={() => setOpen(true)}>
        + comment
      </Button>
    );
  }

  async function submit() {
    if (!body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await addComment(runId, {
        callId: callId ?? null,
        spanLabel: spanLabel ?? null,
        kind,
        body: body.trim(),
      });
      setBody("");
      setOpen(false);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="my-1 flex flex-col gap-1.5 rounded border border-border p-2">
      <div className="flex items-center gap-2">
        <select
          className="rounded border border-border bg-background px-1.5 py-0.5 text-xs"
          value={kind}
          onChange={(e) => setKind(e.target.value as CommentKind)}
        >
          <option value="issue">issue</option>
          <option value="suggestion">suggestion</option>
          <option value="note">note</option>
        </select>
        <span className="text-xs text-muted-foreground">on {spanLabel ?? callId ?? "run"}</span>
      </div>
      <Textarea
        rows={2}
        autoFocus
        placeholder={placeholder ?? "What is wrong or missing here?"}
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={busy || !body.trim()} onClick={() => void submit()}>
          Add comment
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
          Cancel
        </Button>
        {error ? <span className="text-xs text-destructive">{error}</span> : null}
      </div>
    </div>
  );
}
