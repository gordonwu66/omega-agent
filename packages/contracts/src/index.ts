import { z } from "zod";

/** The agent runtimes Omega can drive: the CLIs, plus the in-process GPT harness. */
export const runtimeIdSchema = z.enum(["claude", "codex", "gpt"]);
export type RuntimeId = z.infer<typeof runtimeIdSchema>;

/** Result of actually invoking `<cmd> --version` (SYSTEM_DESIGN §5, Runtime probe). */
export const runtimeProbeSchema = z.object({
  id: runtimeIdSchema,
  available: z.boolean(),
  version: z.string().nullable(),
  error: z.string().nullable(),
});
export type RuntimeProbe = z.infer<typeof runtimeProbeSchema>;

export const runtimeCapabilitiesSchema = z.object({
  steering: z.boolean(),
  resume: z.boolean(),
  usageReporting: z.enum(["tokens+cost", "tokens-only", "none"]),
});
export type RuntimeCapabilities = z.infer<typeof runtimeCapabilitiesSchema>;

/** What each runtime can do; static for now, adapter-owned later (SYSTEM_DESIGN §5). */
export const runtimeCapabilities: Record<RuntimeId, RuntimeCapabilities> = {
  claude: { steering: true, resume: true, usageReporting: "tokens+cost" },
  // Thread turns run on `codex app-server` (turn/steer); workflow spans stay abort-only.
  codex: { steering: true, resume: true, usageReporting: "tokens-only" },
  // In-process harness (GPT models). No CLI session: history is replayed from
  // `messages` each turn. Steering = queued user message at the next iteration.
  gpt: { steering: true, resume: false, usageReporting: "tokens-only" },
};

export const dbStatusSchema = z.object({
  connected: z.boolean(),
  error: z.string().nullable(),
});
export type DbStatus = z.infer<typeof dbStatusSchema>;

export const healthSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  uptimeSec: z.number(),
  db: dbStatusSchema,
  runtimes: z.array(runtimeProbeSchema),
});
export type Health = z.infer<typeof healthSchema>;

/** A model the composer can offer for a runtime, with the effort levels it accepts. */
export const modelOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string().nullable(),
  efforts: z.array(z.string()),
  defaultEffort: z.string().nullable(),
});
export type ModelOption = z.infer<typeof modelOptionSchema>;

export const runtimeInfoSchema = runtimeProbeSchema.extend({
  capabilities: runtimeCapabilitiesSchema,
  /** Selectable models; empty → the runtime's own default only. */
  models: z.array(modelOptionSchema),
  /** The model/effort used when none is picked (best effort; null when unknown). */
  defaultModel: z.string().nullable(),
  defaultEffort: z.string().nullable(),
});
export type RuntimeInfo = z.infer<typeof runtimeInfoSchema>;

export const runtimesSchema = z.array(runtimeInfoSchema);
export type Runtimes = z.infer<typeof runtimesSchema>;

// ---------------------------------------------------------------------------
// Threads (SYSTEM_DESIGN §2, §10)
// ---------------------------------------------------------------------------

export const threadKindSchema = z.enum(["chat", "meta"]);
export type ThreadKind = z.infer<typeof threadKindSchema>;

export const runStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "aborted",
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const threadIdSchema = z.uuid();

export const threadSchema = z.object({
  id: threadIdSchema,
  title: z.string(),
  runtime: runtimeIdSchema,
  kind: threadKindSchema,
  sessionId: z.string().nullable(),
  workspaceDir: z.string(),
  /** User-chosen working folder; null → the default per-thread workspace. */
  folder: z.string().nullable(),
  /** Meta threads only: the workflow (subdirectory of workflows/) this chat is scoped to. */
  workflowName: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Thread = z.infer<typeof threadSchema>;

/** Thread list row: identity plus its run aggregate (§12 — cost and last status). */
export const threadListItemSchema = threadSchema.extend({
  runCount: z.number(),
  totalCostUsd: z.number().nullable(),
  lastRunStatus: runStatusSchema.nullable(),
  lastRunAt: z.string().nullable(),
});
export type ThreadListItem = z.infer<typeof threadListItemSchema>;

// ---------------------------------------------------------------------------
// Cursor-paged lists (GET /threads, /threads/sidebar, /reviews, /workflows)
// ---------------------------------------------------------------------------

/** Envelope shared by every paginated list endpoint. */
export interface Page<T> {
  items: T[];
  /** Opaque cursor for the next page; null when this is the last page. */
  nextCursor: string | null;
}

export const threadKindFilterSchema = z.enum(["all", "chat", "meta"]);
export type ThreadKindFilter = z.infer<typeof threadKindFilterSchema>;

export const threadListQuerySchema = z.object({
  kind: threadKindFilterSchema.default("all"),
  /** "default" → threads with no folder; otherwise an absolute folder path. */
  folder: z.string().trim().min(1).max(4096).optional(),
  /** Case-insensitive substring match on the thread title. */
  q: z.string().trim().min(1).max(100).optional(),
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type ThreadListQuery = z.infer<typeof threadListQuerySchema>;

/** Workspace chip counts for the thread index. */
export interface ThreadFacets {
  folders: { folder: string; count: number }[];
  defaultCount: number;
  total: number;
}

export interface ThreadListPage extends Page<ThreadListItem> {
  facets: ThreadFacets;
}

/** One sidebar section: a folder's most recent threads plus its total. */
export interface SidebarSection {
  folder: string | null;
  total: number;
  threads: ThreadListItem[];
}

/** GET /threads/sidebar — bounded sections for the chat sidebar. */
export interface SidebarThreads {
  meta: { total: number; threads: ThreadListItem[] };
  /** Folders in recency order, the default workspace last. */
  sections: SidebarSection[];
}

export const createThreadInputSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  runtime: runtimeIdSchema.default("claude"),
  kind: threadKindSchema.default("chat"),
  /** Working folder for the thread (absolute or ~/…). Omitted → default workspace. */
  workspaceDir: z.string().trim().min(1).max(4096).optional(),
  /** Meta threads only: scope the conversation to an existing workflow. */
  workflowName: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "lowercase letters, digits and dashes; max 63 chars").optional(),
});
export type CreateThreadInput = z.infer<typeof createThreadInputSchema>;

// Git inspection of a thread's home directory (read-only).
export const gitFileStatusSchema = z.object({
  path: z.string(),
  status: z.enum(["modified", "added", "deleted", "renamed", "copied", "typechange", "conflicted", "untracked"]),
  staged: z.boolean(),
});
export type GitFileStatus = z.infer<typeof gitFileStatusSchema>;

export const gitStatusSchema = z.object({
  isRepo: z.boolean(),
  cwd: z.string(),
  repoRoot: z.string().nullable(),
  branch: z.string().nullable(),
  head: z.string().nullable(),
  ahead: z.number(),
  behind: z.number(),
  files: z.array(gitFileStatusSchema),
});
export type GitStatus = z.infer<typeof gitStatusSchema>;

export const gitDiffSchema = z.object({ diff: z.string() });
export type GitDiff = z.infer<typeof gitDiffSchema>;

export const messageRoleSchema = z.enum(["user", "assistant", "system"]);
export const messageSchema = z.object({
  id: z.uuid(),
  threadId: z.uuid(),
  role: messageRoleSchema,
  content: z.unknown(),
  runId: z.uuid().nullable(),
  createdAt: z.string(),
});
export type Message = z.infer<typeof messageSchema>;

/** Turn summary shown beside each assistant message (§12: per-turn usage line). */
export const threadRunSummarySchema = z.object({
  id: z.uuid(),
  status: runStatusSchema,
  error: z.string().nullable(),
  runtime: z.string().nullable(),
  model: z.string().nullable(),
  inputTokens: z.number().nullable(),
  outputTokens: z.number().nullable(),
  cacheReadTokens: z.number().nullable(),
  cacheCreationTokens: z.number().nullable(),
  costUsd: z.number().nullable(),
  costSource: z.enum(["reported", "computed", "mixed"]).nullable(),
  createdAt: z.string(),
});
export type ThreadRunSummary = z.infer<typeof threadRunSummarySchema>;

export const threadDetailSchema = threadSchema.extend({
  messages: z.array(messageSchema),
  runs: z.array(threadRunSummarySchema),
});
export type ThreadDetail = z.infer<typeof threadDetailSchema>;

/** Normalized content blocks stored in messages.content (§10). */
export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id: string; name: string; content: unknown; is_error: boolean };

export const apiErrorSchema = z.object({ error: z.string() });
export type ApiError = z.infer<typeof apiErrorSchema>;

export interface ConcurrencyConfig {
  maxConcurrentRuns: number;
  maxConcurrentSpans: number;
  maxSpansPerRun: number;
}

export const judgeSettingsSchema = z.object({
  runtime: z.enum(["claude", "codex"]),
  /** Null selects Haiku for Claude or the configured CLI default for Codex. */
  model: z.string().trim().min(1).max(200).nullable(),
});
export type JudgeSettings = z.infer<typeof judgeSettingsSchema>;

export interface SettingsInfo {
  omegaRoot: string;
  workspaceDir: string;
  workflowsDir: string;
  concurrency: ConcurrencyConfig;
  claude: { allowedTools: string[]; permissionMode: string };
  codex: { sandbox: string };
  judge: JudgeSettings;
  gpt: { model: string | null; auth: "auto" | "chatgpt" | "api-key"; maxIterations: number };
  pricing: { model: string; inputPerMtok: number; outputPerMtok: number; cacheReadPerMtok: number | null; cacheCreationPerMtok: number | null }[];
}

/** PATCH /settings — update individual groups independently. */
export const updateSettingsInputSchema = z.object({
  judge: judgeSettingsSchema.optional(),
  gpt: z
    .object({
      maxIterations: z.number().int().min(1).max(1000),
    })
    .optional(),
});
export type UpdateSettingsInput = z.infer<typeof updateSettingsInputSchema>;

export * from "./events";
export * from "./runs";
export * from "./workflows";

