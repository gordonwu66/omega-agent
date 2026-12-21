import type {
  Comment,
  CompareResult,
  CreateCommentInput,
  CreateThreadInput,
  GitDiff,
  GitStatus,
  Health,
  Review,
  ReviewItem,
  ReviewListPage,
  ReviewsQuery,
  Run,
  RunDetail,
  RunEvalsInput,
  Runtimes,
  ScoreRunInput,
  SettingsInfo,
  SidebarThreads,
  StartWorkflowRunInput,
  Thread,
  ThreadListPage,
  ThreadListQuery,
  UpdateCommentInput,
  UpdateReviewInput,
  UpdateSettingsInput,
  WorkflowFileContent,
  WorkflowFiles,
  WorkflowListPage,
  WorkflowListQuery,
} from "@omega/contracts";
import { SERVER_URL } from "@/lib/server-url";

/** Browser-side data access: client components → Omega server REST. */
export { SERVER_URL };

/** Page query params, but the cursor may also be null ("first page"). */
type PagedQuery<T> = Omit<Partial<T>, "cursor"> & { cursor?: string | null };

async function errorFrom(res: Response): Promise<Error> {
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return new Error(body?.error ?? `request failed (${res.status})`);
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${SERVER_URL}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw await errorFrom(res);
  return (await res.json()) as T;
}

/** GET that resolves to null on any failure (pages render their unreachable state). */
async function getOrNull<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${SERVER_URL}${path}`, { cache: "no-store" });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

export function fetchHealth(): Promise<Health | null> {
  return getOrNull("/health");
}

export function fetchRuntimes(): Promise<Runtimes | null> {
  return getOrNull("/runtimes");
}

export function fetchSettings(): Promise<(SettingsInfo & { live: Record<string, number> }) | null> {
  return getOrNull("/settings");
}

/** Paginated thread list: kind/folder/q filters + cursor. */
export function fetchThreads(params: PagedQuery<ThreadListQuery> = {}): Promise<ThreadListPage | null> {
  const q = new URLSearchParams();
  if (params.kind && params.kind !== "all") q.set("kind", params.kind);
  if (params.folder) q.set("folder", params.folder);
  if (params.q) q.set("q", params.q);
  if (params.cursor) q.set("cursor", params.cursor);
  if (params.limit) q.set("limit", String(params.limit));
  const qs = q.toString();
  return getOrNull(`/threads${qs ? `?${qs}` : ""}`);
}

/** Bounded sidebar sections (top threads per folder + totals). */
export function fetchThreadSidebar(): Promise<SidebarThreads | null> {
  return getOrNull("/threads/sidebar");
}

export function fetchRun(runId: string): Promise<RunDetail | null> {
  return getOrNull(`/runs/${encodeURIComponent(runId)}?compact=1`);
}

export function fetchReviews(params: PagedQuery<ReviewsQuery> = {}): Promise<ReviewListPage | null> {
  const q = new URLSearchParams(
    Object.entries(params).flatMap(([k, v]) => (v ? [[k, String(v)] as [string, string]] : [])),
  );
  return getOrNull(`/reviews?${q}`);
}

export function fetchWorkflows(params: PagedQuery<WorkflowListQuery> = {}): Promise<WorkflowListPage | null> {
  const q = new URLSearchParams();
  if (params.q) q.set("q", params.q);
  if (params.status) q.set("status", params.status);
  if (params.sort) q.set("sort", params.sort);
  if (params.dir) q.set("dir", params.dir);
  if (params.cursor) q.set("cursor", params.cursor);
  if (params.limit) q.set("limit", String(params.limit));
  const qs = q.toString();
  return getOrNull(`/workflows${qs ? `?${qs}` : ""}`);
}

export async function createThread(input: CreateThreadInput): Promise<Thread> {
  return request("POST", "/threads", input);
}

export async function createMetaThread(title?: string): Promise<Thread> {
  return request("POST", "/threads", { kind: "meta", runtime: "gpt", title });
}

/** Start a thread turn over REST (§9); the socket stream picks it up on the thread page. */
export async function startThreadTurn(
  threadId: string,
  prompt: string,
  opts: { runtime?: string; model?: string; effort?: string } = {},
): Promise<{ runId: string }> {
  const body: Record<string, string> = { prompt };
  if (opts.runtime) body.runtime = opts.runtime;
  if (opts.model) body.model = opts.model;
  if (opts.effort) body.effort = opts.effort;
  return request("POST", `/threads/${threadId}/runs`, body);
}

export async function deleteThread(id: string): Promise<void> {
  const res = await fetch(`${SERVER_URL}/threads/${id}`, { method: "DELETE" });
  if (!res.ok) throw await errorFrom(res);
}

export async function startRun(runId: string): Promise<void> {
  await request("POST", `/runs/${runId}/abort`).catch(() => undefined);
}

export async function scoreRun(runId: string, input: ScoreRunInput): Promise<void> {
  await request("POST", `/runs/${runId}/scores`, input);
}

export async function skipReview(runId: string): Promise<void> {
  await request("POST", `/runs/${runId}/review/skip`);
}

export async function updateReview(runId: string, input: UpdateReviewInput): Promise<Review> {
  return request("PATCH", `/runs/${runId}/review`, input);
}

export async function addComment(runId: string, input: CreateCommentInput): Promise<Comment> {
  return request("POST", `/runs/${runId}/comments`, input);
}

export async function updateComment(runId: string, commentId: string, input: UpdateCommentInput): Promise<Comment> {
  return request("PATCH", `/runs/${runId}/comments/${commentId}`, input);
}

export async function deleteComment(runId: string, commentId: string): Promise<void> {
  await request("DELETE", `/runs/${runId}/comments/${commentId}`);
}

export async function runWorkflow(name: string, input: StartWorkflowRunInput): Promise<{ version: string; runIds: string[] }> {
  return request("POST", `/workflows/${name}/runs`, input);
}

export async function runEvals(
  name: string,
  input: RunEvalsInput = {},
): Promise<{ version: string; cases: { evalCase: string; runIds: string[] }[]; errors: string[] }> {
  return request("POST", `/workflows/${encodeURIComponent(name)}/evals/run`, input);
}

export async function createWorkflow(name: string): Promise<void> {
  await request("POST", "/workflows", { name });
}

export interface ThreadDetailDTO extends Thread {
  messages: { id: string; role: string; content: unknown; runId: string | null; createdAt: string }[];
  runs: {
    id: string;
    status: Run["status"];
    error: string | null;
    runtime: string | null;
    model: string | null;
    inputTokens: number | null;
    outputTokens: number | null;
    cacheReadTokens: number | null;
    cacheCreationTokens: number | null;
    costUsd: number | null;
    costSource: string | null;
    createdAt: string;
  }[];
  activeRunId: string | null;
}

export async function fetchThreadDetail(id: string): Promise<ThreadDetailDTO> {
  return request("GET", `/threads/${id}`);
}

export interface WorkflowDetailDTO {
  name: string;
  title: string | null;
  description: string | null;
  path: string;
  version: string | null;
  latestVersion: string | null;
  versionCount: number;
  source: string | null;
  dirty: string[];
  versions: { sha: string; shortSha: string; message: string; committedAt: string }[];
  runs: Run[];
  knowledge: { path: string; content: string }[];
  evals: { path: string; content: string }[];
  runCount: number;
  totalCostUsd: number | null;
  lastRunStatus: Run["status"] | null;
  lastRunAt: string | null;
  latestScores: Partial<Record<string, number>>;
}

export async function fetchWorkflowDetail(name: string, version?: string): Promise<WorkflowDetailDTO> {
  return request("GET", `/workflows/${name}${version ? `?version=${encodeURIComponent(version)}` : ""}`);
}

export async function fetchCompare(name: string, v1: string, v2: string): Promise<CompareResult> {
  return request("GET", `/workflows/${name}/compare?v1=${encodeURIComponent(v1)}&v2=${encodeURIComponent(v2)}`);
}

export async function fetchDiff(name: string, v1: string, v2: string): Promise<{ v1: string; v2: string; diff: string }> {
  return request("GET", `/workflows/${name}/diff?v1=${encodeURIComponent(v1)}&v2=${encodeURIComponent(v2)}`);
}

export async function fetchWorkflowFiles(name: string): Promise<WorkflowFiles> {
  return request("GET", `/workflows/${encodeURIComponent(name)}/files`);
}

export async function fetchWorkflowFile(name: string, path: string): Promise<WorkflowFileContent> {
  return request("GET", `/workflows/${encodeURIComponent(name)}/file?path=${encodeURIComponent(path)}`);
}

export async function updateSettings(input: UpdateSettingsInput): Promise<SettingsInfo> {
  return request("PATCH", "/settings", input);
}

export async function fetchThreadGit(threadId: string): Promise<GitStatus> {
  return request("GET", `/threads/${threadId}/git`);
}

export async function fetchThreadGitDiff(
  threadId: string,
  opts: { staged?: boolean; path?: string } = {},
): Promise<GitDiff> {
  const q = new URLSearchParams();
  if (opts.staged) q.set("staged", "1");
  if (opts.path) q.set("path", opts.path);
  const qs = q.toString();
  return request("GET", `/threads/${threadId}/git/diff${qs ? `?${qs}` : ""}`);
}
