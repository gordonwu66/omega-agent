"use client";

import { useEffect, useState } from "react";
import type { HumanCriterion, ReviewStatus, ReviewVerdict, ScoreSource } from "@omega/contracts";
import { scoreRun, skipReview, updateReview } from "@/lib/client-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** The subset of a review and its scores the panel needs (full or inbox-slim shapes). */
export interface ReviewPanelReview {
  status: ReviewStatus;
  verdict: ReviewVerdict | null;
  summary: string | null;
  submittedAt: string | null;
}
export interface ReviewPanelScore {
  source: ScoreSource;
  scorer: string | null;
  value: number;
  note: string | null;
}

const VERDICTS: { value: ReviewVerdict; label: string }[] = [
  { value: "accept", label: "Accept" },
  { value: "mixed", label: "Mixed" },
  { value: "reject", label: "Reject" },
];

/**
 * Human review controls: a fast triage verdict (accept/mixed/reject, stored as
 * the human "triage" score), a written summary, eval-case human criteria, and
 * an ad-hoc custom score. Deterministic and judge scores are never touched.
 */
export function ReviewPanel({
  runId,
  review,
  scores,
  criteria,
  onChanged,
  allowSkip,
}: {
  runId: string;
  review: ReviewPanelReview | null;
  scores: ReviewPanelScore[];
  criteria: HumanCriterion[];
  onChanged: () => Promise<void> | void;
  allowSkip?: boolean;
}) {
  const [summary, setSummary] = useState(review?.summary ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [criteriaValues, setCriteriaValues] = useState<Record<string, string>>({});
  const [customName, setCustomName] = useState("");
  const [customValue, setCustomValue] = useState("");

  useEffect(() => {
    setSummary(review?.summary ?? "");
    setCriteriaValues({});
    setCustomName("");
    setCustomValue("");
    setError(null);
  }, [runId, review?.summary]);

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

  const latestHuman = (scorer: string) =>
    [...scores].reverse().find((s) => s.source === "human" && s.scorer === scorer);

  return (
    <div className="flex flex-col gap-3">
      {error ? <p className="text-xs text-destructive">{error}</p> : null}

      <div className="flex flex-wrap items-center gap-2">
        {VERDICTS.map((v) => (
          <Button
            key={v.value}
            size="sm"
            disabled={busy}
            variant={review?.verdict === v.value ? "default" : "outline"}
            onClick={() => void act(() => updateReview(runId, { verdict: v.value, summary, status: "submitted" }))}
          >
            {v.label}
          </Button>
        ))}
        {review?.verdict ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => void act(() => updateReview(runId, { verdict: null, summary }))}
          >
            Clear verdict
          </Button>
        ) : null}
        <span className="ml-auto text-xs text-muted-foreground">
          {review ? `${review.status}${review.submittedAt ? ` · ${new Date(review.submittedAt).toLocaleString()}` : ""}` : "no review"}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`summary-${runId}`} className="text-xs text-muted-foreground">
          Review summary
        </Label>
        <Textarea
          id={`summary-${runId}`}
          rows={3}
          placeholder="What worked, what didn't, and what you'd change in the workflow…"
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || summary === (review?.summary ?? "")}
            onClick={() => void act(() => updateReview(runId, { summary }))}
          >
            Save summary
          </Button>
          {allowSkip && review?.status === "pending" ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void act(() => skipReview(runId))}
            >
              Skip
            </Button>
          ) : null}
        </div>
      </div>

      {criteria.length ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
          <div className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            Case criteria
          </div>
          {criteria.map((c) => {
            const current = latestHuman(c.name);
            return (
              <div key={c.name} className="flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium">{c.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {current ? `scored ${current.value.toFixed(2)}` : "not scored"}
                  </span>
                </div>
                {c.description || c.rubric ? (
                  <p className="whitespace-pre-wrap text-xs text-muted-foreground">{c.description ?? c.rubric}</p>
                ) : null}
                <div className="flex items-center gap-2">
                  <Input
                    className="w-24"
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    placeholder="0–1"
                    value={criteriaValues[c.name] ?? ""}
                    onChange={(e) => setCriteriaValues({ ...criteriaValues, [c.name]: e.target.value })}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy || criteriaValues[c.name] === undefined || criteriaValues[c.name] === ""}
                    onClick={() => {
                      const value = Number(criteriaValues[c.name]);
                      if (!Number.isFinite(value)) return;
                      void act(() =>
                        scoreRun(runId, {
                          source: "human",
                          scorer: c.name,
                          score: Math.min(1, Math.max(0, value)),
                        }),
                      );
                    }}
                  >
                    Score {c.name}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      <details className="rounded-lg border border-border p-3">
        <summary className="cursor-pointer text-xs font-medium uppercase tracking-wider text-muted-foreground">
          Custom score
        </summary>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Input
            className="w-44"
            placeholder="criterion name"
            value={customName}
            onChange={(e) => setCustomName(e.target.value)}
          />
          <Input
            className="w-24"
            type="number"
            min={0}
            max={1}
            step={0.05}
            placeholder="0–1"
            value={customValue}
            onChange={(e) => setCustomValue(e.target.value)}
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={busy || !customName.trim() || customValue === "" || !Number.isFinite(Number(customValue))}
            onClick={() => {
              const name = customName.trim();
              const value = Math.min(1, Math.max(0, Number(customValue)));
              void act(() => scoreRun(runId, { source: "human", scorer: name, score: value }));
              setCustomName("");
              setCustomValue("");
            }}
          >
            Add score
          </Button>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Stored as a human score under its own scorer name, so compare_versions keeps it separate from triage and from judge/deterministic scores.
        </p>
      </details>
    </div>
  );
}
