import { z } from "zod";
import type { RunEvent, RunCostSource, SpanStatus } from "./events";

// Kept local to avoid a cycle with index.ts.
const runStatus = z.enum(["queued", "running", "completed", "failed", "aborted"]);
type RunStatusT = z.infer<typeof runStatus>;

export const runKindSchema = z.enum(["thread", "workflow"]);
export type RunKind = z.infer<typeof runKindSchema>;

export interface Run {
  id: string;
  kind: RunKind;
  threadId: string | null;
  workflowId: string | null;
  workflowName: string | null;
  workflowVersion: string | null;
  evalCase: string | null;
  runtime: string | null;
  status: RunStatusT;
  error: string | null;
  model: string | null;
  sessionId: string | null;
  input: unknown;
  result: unknown;
  startedAt: string | null;
  endedAt: string | null;
  createdAt: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  costUsd: number | null;
  costSource: RunCostSource | null;
}

export interface Span {
  callId: string;
  parentCallId: string | null;
  kind: "agent" | "group" | "judge";
  label: string | null;
  runtime: string | null;
  model: string | null;
  prompt: string | null;
  status: SpanStatus | "running";
  output: unknown;
  error: string | null;
  costUsd: number | null;
  costSource: "reported" | "computed" | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  startSeq: number;
  children: Span[];
}

export const scoreSourceSchema = z.enum(["deterministic", "judge", "human"]);
export type ScoreSource = z.infer<typeof scoreSourceSchema>;

export interface Score {
  id: string;
  runId: string;
  source: ScoreSource;
  scorer: string | null;
  evalCase: string | null;
  value: number;
  note: string | null;
  createdAt: string;
}

export const reviewStatusSchema = z.enum(["pending", "submitted", "skipped"]);
export type ReviewStatus = z.infer<typeof reviewStatusSchema>;

export const reviewVerdictSchema = z.enum(["accept", "mixed", "reject"]);
export type ReviewVerdict = z.infer<typeof reviewVerdictSchema>;

/** Triage verdicts are stored as human scores with this scorer name (accept=1, mixed=0.5, reject=0). */
export const TRIAGE_SCORER = "triage";

export const verdictScore = (verdict: ReviewVerdict): number =>
  verdict === "accept" ? 1 : verdict === "mixed" ? 0.5 : 0;

export interface Review {
  id: string;
  runId: string;
  status: ReviewStatus;
  verdict: ReviewVerdict | null;
  summary: string | null;
  createdAt: string;
  submittedAt: string | null;
}

export const updateReviewInputSchema = z.object({
  verdict: reviewVerdictSchema.nullable().optional(),
  summary: z.string().max(20_000).nullable().optional(),
  status: reviewStatusSchema.optional(),
});
export type UpdateReviewInput = z.infer<typeof updateReviewInputSchema>;

export const commentKindSchema = z.enum(["issue", "suggestion", "note"]);
export type CommentKind = z.infer<typeof commentKindSchema>;

export interface Comment {
  id: string;
  runId: string;
  /** Span this comment is anchored to; null means the run as a whole. */
  callId: string | null;
  /** Denormalized span label for grouping across runs. */
  spanLabel: string | null;
  kind: CommentKind;
  body: string;
  author: "human" | "agent";
  createdAt: string;
  resolvedAt: string | null;
  resolvedNote: string | null;
}

export const createCommentInputSchema = z.object({
  callId: z.string().max(200).nullable().optional(),
  spanLabel: z.string().max(200).nullable().optional(),
  kind: commentKindSchema.default("note"),
  body: z.string().trim().min(1).max(20_000),
  author: z.enum(["human", "agent"]).optional(),
});
export type CreateCommentInput = z.infer<typeof createCommentInputSchema>;

export const updateCommentInputSchema = z.object({
  body: z.string().trim().min(1).max(20_000).optional(),
  resolved: z.boolean().optional(),
  resolvedNote: z.string().max(20_000).nullable().optional(),
});
export type UpdateCommentInput = z.infer<typeof updateCommentInputSchema>;

export interface HumanCriterion {
  name: string;
  rubric: string | null;
  description: string | null;
}

export interface RunDetail {
  run: Run;
  spans: Span[];
  events: RunEvent[];
  scores: Score[];
  review: Review | null;
  comments: Comment[];
  /** Human scorers declared by the run's eval case (rendered as review fields). */
  criteria: HumanCriterion[];
}

/** Runtimes a run may use: the CLIs, the GPT harness, and the zero-cost FakeRuntime (§5). */
export const runRuntimeIdSchema = z.enum(["claude", "codex", "gpt", "fake"]);
export type RunRuntimeId = z.infer<typeof runRuntimeIdSchema>;

export const startThreadRunInputSchema = z.object({
  prompt: z.string().trim().min(1).max(100_000),
  /** Per-turn override of the thread's runtime; "fake" costs nothing. */
  runtime: runRuntimeIdSchema.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  /** Reasoning effort; levels are runtime/model specific (see RuntimeInfo.models). */
  effort: z.string().trim().regex(/^[a-z]+$/).max(32).optional(),
});
export type StartThreadRunInput = z.infer<typeof startThreadRunInputSchema>;

export const startWorkflowRunInputSchema = z.object({
  runs: z.number().int().min(1).max(50).optional(),
  /** Workflow argument; must be a JSON object — scripts destructure its fields. */
  input: z.record(z.string(), z.unknown()).optional(),
  version: z.string().optional(),
  /** Working directory for the run's agents, like a chat thread's picked folder (absolute or ~/…). Default: the per-run artifacts work dir. */
  workDir: z.string().trim().min(1).optional(),
});
export type StartWorkflowRunInput = z.infer<typeof startWorkflowRunInputSchema>;

export const scoreRunInputSchema = z.object({
  source: scoreSourceSchema.default("human"),
  score: z.number().min(0).max(1),
  note: z.string().max(10_000).optional(),
  scorer: z.string().max(200).optional(),
});
export type ScoreRunInput = z.infer<typeof scoreRunInputSchema>;

export const queryRunsInputSchema = z.object({
  workflow: z.string().optional(),
  version: z.string().optional(),
  since: z.string().optional(),
  /** Cursor: only runs created strictly before this ISO timestamp. */
  before: z.string().optional(),
  status: runStatus.optional(),
  threadId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export type QueryRunsInput = z.infer<typeof queryRunsInputSchema>;

// ---------------------------------------------------------------------------
// Socket protocol (SYSTEM_DESIGN §8)
// ---------------------------------------------------------------------------

export const joinPayloadSchema = z.object({
  runId: z.uuid(),
  lastSeq: z.number().int().min(0).default(0),
});
export const abortPayloadSchema = z.object({ runId: z.uuid() });
export const steerPayloadSchema = z.object({
  runId: z.uuid(),
  text: z.string().trim().min(1).max(100_000),
});
export const socketStartPayloadSchema = startThreadRunInputSchema.extend({
  threadId: z.uuid(),
});

export interface JoinAck {
  ok: boolean;
  error?: string;
  run?: Run;
  events?: RunEvent[];
}

export interface SimpleAck {
  ok: boolean;
  error?: string;
  runId?: string;
}

export interface SteerAck extends SimpleAck {
  /** The message was rejected and can safely be submitted as a follow-up turn. */
  retryAsNextTurn?: boolean;
}

/** Socket event name for every run event; payload is the full RunEvent. */
export const RUN_EVENT_CHANNEL = "run.event";
/** Broadcast on the run room when `runs.status` changes. */
export const RUN_STATUS_CHANNEL = "run.status";

export interface RunStatusPayload {
  runId: string;
  status: RunStatusT;
  error: string | null;
}
