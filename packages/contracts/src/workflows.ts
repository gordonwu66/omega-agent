import { z } from "zod";
import type { Page } from "./index";
import type { Comment, HumanCriterion, ReviewVerdict, Run, ScoreSource } from "./runs";

/** Lowercase slug; it is a directory name and a git repo name. */
export const workflowNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "lowercase letters, digits and dashes; max 63 chars");

export const createWorkflowInputSchema = z.object({
  name: workflowNameSchema,
  title: z.string().max(200).optional(),
  description: z.string().max(5_000).optional(),
});
export type CreateWorkflowInput = z.infer<typeof createWorkflowInputSchema>;

export const writeWorkflowInputSchema = z.object({
  source: z.string().min(1).max(500_000),
  message: z.string().max(2_000).optional(),
});

/** Relative path under knowledge/; no traversal. */
export const knowledgePathSchema = z
  .string()
  .min(1)
  .max(200)
  .refine((p) => !p.startsWith("/") && !p.split(/[\\/]/).includes(".."), "relative path, no ..");

export const writeKnowledgeInputSchema = z.object({
  path: knowledgePathSchema,
  content: z.string().max(500_000),
  message: z.string().max(2_000).optional(),
});

/** Any text file inside the workflow repo, path relative to its root. */
export const writeWorkflowFileInputSchema = z.object({
  path: knowledgePathSchema,
  content: z.string().max(500_000),
  message: z.string().max(2_000).optional(),
});
export type WriteWorkflowFileInput = z.infer<typeof writeWorkflowFileInputSchema>;

// ---------------------------------------------------------------------------
// Eval cases: files in evals/<name>.json at a commit (SYSTEM_DESIGN §10)
// ---------------------------------------------------------------------------

export const scorerSchema = z.discriminatedUnion("type", [
  /** Output (or the value at `path`) deep-equals `expected`. */
  z.object({ type: z.literal("exact"), path: z.string().optional(), name: z.string().optional() }),
  /** Stringified output (or value at `path`) contains `value` (case-insensitive by default). */
  z.object({
    type: z.literal("contains"),
    value: z.string(),
    path: z.string().optional(),
    caseSensitive: z.boolean().optional(),
    name: z.string().optional(),
  }),
  /** Stringified output matches the regex. */
  z.object({
    type: z.literal("regex"),
    pattern: z.string(),
    flags: z.string().optional(),
    path: z.string().optional(),
    name: z.string().optional(),
  }),
  /** Fraction of the listed fields of `expected` that equal the output's fields. */
  z.object({
    type: z.literal("fields"),
    fields: z.array(z.string()).min(1),
    name: z.string().optional(),
  }),
  /** LLM-as-judge: an agent() call with a rubric from knowledge/. Scores 0..1. */
  z.object({
    type: z.literal("judge"),
    rubric: z.string(),
    runtime: z.enum(["claude", "codex", "fake"]).optional(),
    model: z.string().optional(),
    name: z.string().optional(),
  }),
  /**
   * Human criterion: not executed by the workflow — the review UI renders it
   * as a form field and the reviewer's score is stored under this scorer name.
   */
  z.object({
    type: z.literal("human"),
    name: z.string().min(1).max(200),
    rubric: z.string().optional(),
    description: z.string().max(2_000).optional(),
  }),
]);
export type Scorer = z.infer<typeof scorerSchema>;

export const evalCaseSchema = z.object({
  name: workflowNameSchema,
  description: z.string().optional(),
  input: z.unknown().optional(),
  expected: z.unknown().optional(),
  scorers: z.array(scorerSchema).min(1),
});
export type EvalCase = z.infer<typeof evalCaseSchema>;

export const writeEvalInputSchema = z.object({
  case: evalCaseSchema,
  message: z.string().max(2_000).optional(),
});

export const runEvalsInputSchema = z.object({
  version: z.string().optional(),
  runs: z.number().int().min(1).max(20).optional(),
  cases: z.array(z.string()).optional(),
});
export type RunEvalsInput = z.infer<typeof runEvalsInputSchema>;

// ---------------------------------------------------------------------------
// Read models
// ---------------------------------------------------------------------------

export interface WorkflowVersion {
  sha: string;
  shortSha: string;
  message: string;
  committedAt: string;
}

export interface WorkflowSummary {
  id: string;
  name: string;
  title: string | null;
  description: string | null;
  path: string;
  createdAt: string;
  latestVersion: string | null;
  versionCount: number;
  runCount: number;
  totalCostUsd: number | null;
  lastRunStatus: Run["status"] | null;
  lastRunAt: string | null;
  /** Mean score per source over the latest version's runs. */
  latestScores: Partial<Record<ScoreSource, number>>;
}

export interface WorkflowFile {
  path: string;
  content: string;
}

export const workflowListStatusSchema = z.enum(["completed", "running", "failed", "aborted", "queued", "never"]);
export type WorkflowListStatus = z.infer<typeof workflowListStatusSchema>;

export const workflowListSortSchema = z.enum(["name", "lastStatus", "lastRun", "runs", "latestSha"]);
export type WorkflowListSort = z.infer<typeof workflowListSortSchema>;

export const workflowListQuerySchema = z.object({
  /** Case-insensitive substring match on name, title, or description. */
  q: z.string().trim().min(1).max(100).optional(),
  /** Filter by the last run's status ("never" matches workflows with no runs). */
  status: workflowListStatusSchema.optional(),
  sort: workflowListSortSchema.optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type WorkflowListQuery = z.infer<typeof workflowListQuerySchema>;
export type WorkflowListPage = Page<WorkflowSummary>;

export const reviewsQuerySchema = z.object({
  workflow: z.string().trim().min(1).max(200).optional(),
  version: z.string().trim().min(1).max(64).optional(),
  status: z.enum(["pending", "submitted", "skipped"]).optional(),
  /** Case-insensitive substring match on workflow, eval case, run id, or summary. */
  q: z.string().trim().min(1).max(100).optional(),
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type ReviewsQuery = z.infer<typeof reviewsQuerySchema>;
export type ReviewListPage = Page<ReviewItem>;

/** A file on disk under a workflow directory (excludes .git and node_modules). */
export interface WorkflowDiskFile {
  path: string;
  size: number;
  mtime: string;
}

export interface WorkflowFiles {
  name: string;
  /** Absolute workflow directory on disk. */
  path: string;
  files: WorkflowDiskFile[];
}

export interface WorkflowFileContent {
  path: string;
  size: number;
  mtime: string;
  binary: boolean;
  truncated: boolean;
  content: string | null;
}

export interface WorkflowDetail extends WorkflowSummary {
  version: string | null;
  source: string | null;
  knowledge: WorkflowFile[];
  evals: WorkflowFile[];
  versions: WorkflowVersion[];
  runs: Run[];
  dirty: string[];
}

export interface Stat {
  n: number;
  mean: number | null;
  sd: number | null;
  min: number | null;
  max: number | null;
}

export interface VersionMetrics {
  version: string;
  message: string | null;
  runs: number;
  completed: number;
  failed: number;
  aborted: number;
  /** completed / terminal runs. */
  successRate: number | null;
  /** Fraction of scored runs whose every deterministic score is 1. */
  passRate: number | null;
  costUsd: Stat;
  durationMs: Stat;
  tokens: { input: Stat; output: Stat; cacheRead: Stat };
  costSources: string[];
  runtimes: Record<string, { spans: number; costUsd: number }>;
  models: Record<string, { spans: number; costUsd: number }>;
  scores: Partial<Record<ScoreSource, Stat>>;
  /** Per-source, per-scorer breakdown (e.g. human · triage vs human · clarity). */
  scoresByScorer: { source: ScoreSource; scorer: string; stat: Stat }[];
  /** Human comments on this version's runs, grouped by span label. */
  feedback: { open: number; total: number; bySpanLabel: { label: string | null; open: number; total: number }[] };
  /** Where the money goes: spend by span label, mean per run. */
  spansByLabel: { label: string; spans: number; meanCostUsd: number | null; share: number | null; meanDurationMs: number | null }[];
}

export interface CompareResult {
  workflow: string;
  v1: VersionMetrics;
  v2: VersionMetrics;
  delta: {
    meanCostUsd: number | null;
    meanDurationMs: number | null;
    successRate: number | null;
    passRate: number | null;
    scores: Partial<Record<ScoreSource, number | null>>;
    scoreBreakdown: { source: ScoreSource; scorer: string; delta: number | null }[];
  };
  notes: string[];
}

export interface ReviewItem {
  review: {
    id: string;
    status: "pending" | "submitted" | "skipped";
    verdict: ReviewVerdict | null;
    summary: string | null;
    createdAt: string;
    submittedAt: string | null;
  };
  run: Run;
  scores: { source: ScoreSource; scorer: string | null; value: number; note: string | null }[];
  comments: Comment[];
  /** Human scorers declared in the eval case this run executed (empty when none). */
  criteria: HumanCriterion[];
}
