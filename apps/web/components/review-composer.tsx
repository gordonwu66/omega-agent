"use client";

import { useState } from "react";
import type { HumanCriterion, ReviewStatus, ReviewVerdict, ScoreSource } from "@omega/contracts";
import { scoreRun, skipReview, updateReview } from "@/lib/client-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/**
 * ReviewComposer (WORKFLOW_UI.md — Review composer): criteria, draft summary,
 * verdict, skip, and save errors. Selecting a verdict submits it together with
 * the summary; the queue advances only after the save succeeds, and a failed
 * save keeps the draft and selection in place.
 */

export interface ComposerReview {
  status: ReviewStatus;
  verdict: ReviewVerdict | null;
  summary: string | null;
  submittedAt: string | null;
}

export interface ComposerScore {
  source: ScoreSource;
  scorer: string | null;
  value: number;
  note: string | null;
}

/** Per-run draft kept by the parent so switching queue items never loses edits. */
export interface ReviewDraft {
  summary: string;
  /** criterion name → 0..1 value, or null when not scored yet. */
  criteria: Record<string, number | null>;
}

export function initialReviewDraft(
  review: ComposerReview | null,
  criteria: HumanCriterion[],
  scores: ComposerScore[],
): ReviewDraft {
  const criteriaDraft: Record<string, number | null> = {};
  for (const c of criteria) {
    const latest = [...scores].reverse().find((s) => s.source === "human" && s.scorer === c.name);
    criteriaDraft[c.name] = latest ? latest.value : null;
  }
  return { summary: review?.summary ?? "", criteria: criteriaDraft };
}

const VERDICTS: { value: ReviewVerdict; label: string }[] = [
  { value: "accept", label: "Accept" },
  { value: "mixed", label: "Mixed" },
  { value: "reject", label: "Reject" },
];

/** Five-point scale (0, 0.25, 0.5, 0.75, 1) rendered as radio dots. */
const SCALE = [0, 0.25, 0.5, 0.75, 1];

function Scale({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number | null;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex items-center gap-1">
      {SCALE.map((v, i) => {
        const selected = value != null && Math.abs(value - v) < 0.001;
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={`${label}: ${i + 1} of ${SCALE.length}`}
            title={`${i + 1} / ${SCALE.length}`}
            disabled={disabled}
            onClick={() => onChange(v)}
            className={cn(
              "inline-flex size-4 items-center justify-center rounded-full border text-[10px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
              selected ? "border-primary bg-primary text-primary-foreground" : "border-border hover:border-foreground/50",
            )}
          >
            {selected ? "x" : ""}
          </button>
        );
      })}
      {value != null && !SCALE.some((v) => Math.abs(value - v) < 0.001) ? (
        <span className="ml-1 font-mono text-[10px] text-muted-foreground">{value.toFixed(2)}</span>
      ) : null}
    </div>
  );
}

export function ReviewComposer({
  runId,
  review,
  criteria,
  scores,
  draft,
  onDraftChange,
  onChanged,
  onSaved,
  allowSkip,
}: {
  runId: string;
  review: ComposerReview | null;
  criteria: HumanCriterion[];
  scores: ComposerScore[];
  draft: ReviewDraft;
  onDraftChange: (draft: ReviewDraft) => void;
  /** Reload run detail / queue after a save. */
  onChanged: () => void | Promise<void>;
  /** Called after a verdict or skip saves successfully (advance the queue). */
  onSaved?: () => void;
  allowSkip?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customValue, setCustomValue] = useState<number | null>(null);

  async function run(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await onChanged();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submitVerdict(verdict: ReviewVerdict) {
    const ok = await run(() =>
      updateReview(runId, { verdict, summary: draft.summary, status: "submitted" }),
    );
    if (ok) onSaved?.();
  }

  async function saveSummary() {
    await run(() => updateReview(runId, { summary: draft.summary }));
  }

  async function skip() {
    const ok = await run(() => skipReview(runId));
    if (ok) onSaved?.();
  }

  async function scoreCriterion(name: string, value: number) {
    onDraftChange({ ...draft, criteria: { ...draft.criteria, [name]: value } });
    await run(() => scoreRun(runId, { source: "human", scorer: name, score: value }));
  }

  async function addCustomScore() {
    const name = customName.trim();
    if (!name || customValue == null) return;
    const ok = await run(() => scoreRun(runId, { source: "human", scorer: name, score: customValue }));
    if (ok) {
      setCustomName("");
      setCustomValue(null);
      setCustomOpen(false);
    }
  }

  const scoredCount = criteria.filter((c) => draft.criteria[c.name] != null).length;
  const humanScores = scores.filter((s) => s.source === "human");

  return (
    <div className="flex flex-col gap-3">
      {error ? (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-xs text-destructive">
          {error} — your draft and selection are kept; try again.
        </p>
      ) : null}

      {criteria.length ? (
        <details open className="rounded-lg border border-border">
          <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs font-medium">
            <span>Review criteria</span>
            <span className="font-mono text-muted-foreground">
              {scoredCount} / {criteria.length}
            </span>
          </summary>
          <div className="flex flex-col gap-2 border-t border-border px-3 py-2">
            {criteria.map((c) => (
              <div key={c.name} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-sm font-medium">{c.name}</span>
                  <Scale
                    label={c.name}
                    value={draft.criteria[c.name] ?? null}
                    disabled={busy}
                    onChange={(v) => void scoreCriterion(c.name, v)}
                  />
                </div>
                {c.description || c.rubric ? (
                  <p className="whitespace-pre-wrap text-xs text-muted-foreground">{c.description ?? c.rubric}</p>
                ) : null}
              </div>
            ))}
            <div className="pt-1">
              {customOpen ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    className="h-7 w-40 text-xs"
                    placeholder="criterion name"
                    aria-label="Custom criterion name"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                  />
                  <Scale label="Custom score" value={customValue} disabled={busy} onChange={setCustomValue} />
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy || !customName.trim() || customValue == null}
                    onClick={() => void addCustomScore()}
                  >
                    Add
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setCustomOpen(false)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <button
                  type="button"
                  className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  onClick={() => setCustomOpen(true)}
                >
                  + Add custom score
                </button>
              )}
            </div>
          </div>
        </details>
      ) : null}

      {!criteria.length && humanScores.length ? (
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {humanScores.map((s, i) => (
            <span key={i} className="font-mono">
              {s.scorer ?? "human"} {s.value.toFixed(2)}
            </span>
          ))}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`summary-${runId}`} className="text-xs text-muted-foreground">
          Summary
        </Label>
        <Textarea
          id={`summary-${runId}`}
          rows={2}
          placeholder="What worked, what didn't, and what you'd change…"
          value={draft.summary}
          onChange={(e) => onDraftChange({ ...draft, summary: e.target.value })}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {VERDICTS.map((v) => (
          <Button
            key={v.value}
            size="sm"
            disabled={busy}
            variant={review?.verdict === v.value ? "default" : "outline"}
            onClick={() => void submitVerdict(v.value)}
          >
            {v.label}
          </Button>
        ))}
        {allowSkip && review?.status === "pending" ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void skip()}>
            Skip
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="secondary"
          className="ml-auto"
          disabled={busy || !draft.summary.trim()}
          onClick={() => void saveSummary()}
        >
          Save
        </Button>
      </div>
    </div>
  );
}
