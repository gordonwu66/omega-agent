import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { gitOps } from "@omega/workflow";
import { env } from "../env.js";

/**
 * The meta-agent's built-in tools (SYSTEM_DESIGN §7). Previously an MCP server
 * spawned per turn; now plain function definitions executed in-process by the
 * harness loop. Execution still goes through the Omega REST API — the same
 * service layer the UI and the old MCP server used, one code path.
 */

/** Per-invocation context: the run's working directory and its abort signal. */
export interface ToolCtx {
  cwd: string;
  signal?: AbortSignal;
}

export interface HarnessTool {
  definition: Record<string, unknown>;
  run(input: Record<string, any>, ctx: ToolCtx): Promise<string>;
}

async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${env.serverUrl}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as { error?: string; details?: unknown } | null) ?? {};
    const detail = err.details ? ` (${JSON.stringify(err.details)})` : "";
    throw new Error(`${method} ${path} → ${res.status}: ${err.error ?? "request failed"}${detail}`);
  }
  return json as T;
}

function tool(
  name: string,
  description: string,
  parameters: Record<string, unknown>,
  run: (input: Record<string, any>, ctx: ToolCtx) => Promise<string>,
): HarnessTool {
  return { definition: { type: "function", name, description, parameters }, run };
}

const str = (description: string) => ({ type: "string", description });
const int = (description: string) => ({ type: "integer", description });

const execFileP = promisify(execFile);

function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  return p;
}

async function realOmegaRoot(): Promise<string> {
  return realpath(env.omegaRoot).catch(() => env.omegaRoot);
}

/**
 * Resolve a user-supplied path inside the Omega root ($OMEGA_ROOT, the parent
 * of workflows/ and workspace/). Relative paths resolve from that root.
 * Refuses anything that escapes it, including via `..` or symlinks — for new
 * files the nearest existing ancestor is checked.
 */
async function resolvePath(input: string, opts: { mustExist?: boolean } = {}): Promise<string> {
  const raw = String(input ?? "").trim();
  if (!raw) throw new Error("path is required");
  const root = await realOmegaRoot();
  const expanded = expandHome(raw);
  const candidate = path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(root, expanded);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    throw new Error(`refusing path outside the Omega root (${env.omegaRoot}): ${input}`);
  }

  const real = await realpath(candidate).catch(() => null);
  if (real) {
    if (real !== root && !real.startsWith(root + path.sep)) {
      throw new Error(`refusing path outside the Omega root (${env.omegaRoot}): ${input}`);
    }
    return real;
  }
  if (opts.mustExist) throw new Error(`file not found: ${input}`);

  // Target does not exist yet: verify the nearest existing ancestor is inside the root.
  let dir = path.dirname(candidate);
  while (dir === root || dir.startsWith(root + path.sep)) {
    const realDir = await realpath(dir).catch(() => null);
    if (realDir) {
      if (realDir !== root && !realDir.startsWith(root + path.sep)) {
        throw new Error(`refusing path outside the Omega root (${env.omegaRoot}): ${input}`);
      }
      return path.join(realDir, path.relative(dir, candidate));
    }
    if (dir === root) break;
    dir = path.dirname(dir);
  }
  return candidate;
}

/**
 * If `target` is a committed file inside a workflow repo (not artifacts/,
 * node_modules/ or .git/), return the workflow name and the path relative to
 * the repo. Such writes go through the REST API so they are validated
 * (syntax, eval schema) and committed as one version.
 */
async function workflowTarget(target: string): Promise<{ name: string; rel: string } | null> {
  const root = await realpath(env.workflowsDir).catch(() => env.workflowsDir);
  if (!target.startsWith(root + path.sep)) return null;
  const [wfName, top, ...rest] = path.relative(root, target).split(path.sep);
  if (!wfName || !top || [".git", "node_modules", "artifacts"].includes(top)) return null;
  return { name: wfName, rel: [top, ...rest].join("/") };
}

async function relToRoot(p: string): Promise<string> {
  const root = await realOmegaRoot();
  const rel = path.relative(root, p);
  return rel && !rel.startsWith("..") ? rel : p;
}

/**
 * Keep the "every write commits" invariant when files are edited directly:
 * a path inside $OMEGA_ROOT/workflows/<name>/ (a git repo) is committed after
 * the write. Artifacts/ and node_modules/ are gitignored and stay out.
 */
async function maybeCommitWorkflow(target: string, message?: string): Promise<string> {
  const root = await realpath(env.workflowsDir).catch(() => env.workflowsDir);
  if (target !== root && !target.startsWith(root + path.sep)) return "";
  const rel = path.relative(root, target);
  const wfName = rel.split(path.sep)[0];
  if (!wfName) return "";
  const dir = path.join(root, wfName);
  if (!existsSync(path.join(dir, ".git"))) return "";
  try {
    const before = await gitOps.headSha(dir);
    const after = await gitOps.commitAll(dir, message ?? `meta-agent: update ${path.relative(dir, target) || wfName}`);
    return after !== before ? ` · committed ${after.slice(0, 7)}` : "";
  } catch (err) {
    return ` · auto-commit failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

function lineCount(text: string): number {
  if (text === "") return 0;
  const lines = text.split("\n");
  return text.endsWith("\n") ? lines.length - 1 : lines.length;
}

export const harnessTools: HarnessTool[] = [
  tool(
    "create_workflow",
    "Create a new workflow: a git-versioned directory on disk at $OMEGA_ROOT/workflows/<name>/ with workflow.js, evals/, knowledge/, artifacts/. " +
      "Scaffolds a working starter workflow.js and registers it. Every later edit creates a new version (commit) — " +
      "use bash / read_file / write_file / edit_file to work on the files directly.",
    {
      type: "object",
      properties: {
        name: str("Short slug, e.g. 'answer-support-emails'."),
        title: str("Human title."),
        description: str("What this workflow is for — one or two sentences."),
      },
      required: ["name"],
    },
    async (input) => {
      await api("POST", "/workflows", input);
      return `Created workflow "${input.name}". Scaffolded workflow.js runs one claude haiku 'hello' span (input.runtime switches it to codex or fake). Next: write the spec to knowledge/, then evals, then edit workflow.js.`;
    },
  ),

  tool(
    "write_workflow",
    "Replace workflow.js (checked for syntax errors first) and commit; the commit sha is the new version. " +
      "Plain ES module: `export default async function ({ input, agent, span, log, readFile, dir, artifactsDir, workDir }) { … }`. " +
      "The return value is the run's output — never its score. Gates are if/throw. Concurrency is Promise.all. " +
      "Each agent() call is a fresh claude or codex CLI session: always set `label` (groups spend) and `timeoutMs` (no default). " +
      "Agents default to cwd = this run's workDir; never point a writing agent at `dir` (the shared snapshot). " +
      "`tools` is a claude allowlist but only a read-only/workspace-write switch for codex. Write files only under artifactsDir. " +
      "Supporting files (knowledge/, prompts/, lib/, scripts/, data/) are written with write_file.",
    {
      type: "object",
      properties: {
        name: str("Workflow name."),
        source: str("Full new source of workflow.js."),
        message: str("Commit message explaining the change and its hypothesis."),
      },
      required: ["name", "source"],
    },
    async (input) => {
      const out = await api<{ version: string }>("PUT", `/workflows/${input.name}/source`, input);
      return `Committed version ${out.version}.`;
    },
  ),

  tool(
    "write_eval",
    "Add or edit one eval case in evals/ and commit. A case: { name, description?, input, expected?, scorers }. " +
      "Scorers: {type:'exact',path?}, {type:'contains',value,path?,caseSensitive?}, {type:'regex',pattern,flags?,path?}, " +
      "{type:'fields',fields}, {type:'judge',rubric,runtime?,model?} where rubric is a knowledge/ path " +
      "(omit runtime and model for the Settings judge; a codex judge without model uses the codex default). " +
      "Each scorer writes its own score tagged by source (deterministic/judge) — none overwrites another. " +
      "Write evals BEFORE optimizing: without them, only cost and duration are comparable.",
    {
      type: "object",
      properties: {
        name: str("Workflow name."),
        case: { type: "object", description: "The eval case object." },
        message: str("Commit message."),
      },
      required: ["name", "case"],
    },
    async (input) => {
      const out = await api<{ version: string }>("PUT", `/workflows/${input.name}/evals`, {
        case: input.case,
        message: input.message,
      });
      return `Committed eval at version ${out.version}.`;
    },
  ),

  tool(
    "read_workflow",
    "Describe a workflow: metadata, its home directory on disk, and the file paths in it. Does NOT return file contents — " +
      "read any file with read_file (e.g. 'workflows/<name>/workflow.js', 'workflows/<name>/knowledge/spec.md'); " +
      "paths are relative to the Omega root.",
    {
      type: "object",
      properties: {
        name: str("Workflow name."),
      },
      required: ["name"],
    },
    async (input) => {
      const [detail, files] = await Promise.all([
        api<Record<string, any>>("GET", `/workflows/${encodeURIComponent(input.name)}`),
        api<Record<string, any>>("GET", `/workflows/${encodeURIComponent(input.name)}/files`),
      ]);
      const root = await relToRoot(String(files.path ?? detail.path ?? ""));
      const out = {
        name: detail.name,
        title: detail.title,
        description: detail.description,
        dir: root,
        latestVersion: detail.latestVersion,
        versionCount: detail.versionCount,
        dirty: detail.dirty,
        runCount: detail.runCount,
        totalCostUsd: detail.totalCostUsd,
        lastRunStatus: detail.lastRunStatus,
        lastRunAt: detail.lastRunAt,
        latestScores: detail.latestScores,
        createdAt: detail.createdAt,
        files: (files.files ?? []).map((f: { path: string; size: number }) => `${f.path} (${f.size} B)`),
      };
      return JSON.stringify(out);
    },
  ),

  tool(
    "run_workflow",
    "Execute a workflow version and return run ids. Every run calls the real CLIs and costs money; to test control flow " +
      "for free, pass an input that selects the 'fake' runtime. Run once (runs:1) to prove it works and see the span tree " +
      "before launching a batch; then runs:N (>=3 for comparisons: runs are not reproducible, only distributions compare). " +
      "Estimate cost from a single run before launching large batches, and say the estimate out loud.",
    {
      type: "object",
      properties: {
        name: str("Workflow name."),
        input: { type: "object", description: "Input object passed to the workflow function." },
        runs: int("Repetitions (default 1). Use >=3 for comparable results."),
        version: str("Version to run (default HEAD). Refused if the tree is dirty."),
        workDir: str("Working directory for the run's agents (absolute or ~/…), like a chat thread's folder. Default: the per-run artifacts work dir."),
      },
      required: ["name"],
    },
    async (input) => {
      const out = await api<Record<string, any>>("POST", `/workflows/${input.name}/runs`, {
        input: input.input,
        runs: input.runs,
        version: input.version,
        workDir: input.workDir,
      });
      return `Launched ${out.runIds.length} run(s) at version ${out.version}. Poll with read_run / query_runs.`;
    },
  ),

  tool(
    "run_evals",
    "Run every eval case (or a subset) against a version: N runs per case, each scored by all its scorers inside the run. " +
      "Judge calls are spans and count toward the run's cost. Use after any edit, then compare_versions.",
    {
      type: "object",
      properties: {
        name: str("Workflow name."),
        version: str("Version to evaluate (default HEAD)."),
        runs: int("Runs per case (default 1; >=3 for comparisons)."),
        cases: { type: "array", items: { type: "string" }, description: "Subset of case names." },
      },
      required: ["name"],
    },
    async (input) => {
      const out = await api("POST", `/workflows/${input.name}/evals/run`, {
        version: input.version,
        runs: input.runs,
        cases: input.cases,
      });
      return JSON.stringify(out);
    },
  ),

  tool(
    "read_run",
    "Record of a run: summary (status, tokens, cost, timing), span tree with per-span cost, duration, model, runtime and status, " +
      "the run's output, error, scores, human review (verdict, summary) and span-anchored comments. " +
      "fields defaults to summary+spans+output+scores+review+comments; add 'events' only when needed. " +
      "Long text is truncated (raise outputChars to read more). Quote the actual error before proposing a fix. Use query_runs first to find ids.",
    {
      type: "object",
      properties: {
        runId: str("Run id (uuid)."),
        fields: {
          type: "array",
          items: { type: "string", enum: ["summary", "spans", "output", "scores", "events", "review", "comments"] },
          description: "Which parts to include (default summary, spans, output, scores, review, comments).",
        },
        outputChars: int("Max characters for the run output and each span's prompt/output (default 4000, max 200000)."),
      },
      required: ["runId"],
    },
    async (input) => {
      const detail = await api<Record<string, any>>("GET", `/runs/${encodeURIComponent(input.runId)}?compact=1`);
      const fields = new Set<string>(
        Array.isArray(input.fields) ? input.fields : ["summary", "spans", "output", "scores", "review", "comments"],
      );
      const maxChars = Math.min(Math.max(Number(input.outputChars) || 4000, 200), 200_000);
      const clip = (v: unknown): unknown => {
        if (v == null) return v;
        const text = typeof v === "string" ? v : JSON.stringify(v);
        if (text.length <= maxChars) return v;
        return `${text.slice(0, maxChars)}\n…[truncated ${text.length} chars — raise outputChars to read more]`;
      };
      const out: Record<string, unknown> = {};
      if (fields.has("summary")) {
        const { input: _input, result: _result, ...rest } = detail.run ?? {};
        out.summary = rest;
      }
      if (fields.has("spans")) {
        const trimSpan = (s: Record<string, any>): Record<string, any> => ({
          ...s,
          prompt: clip(s.prompt),
          output: clip(s.output),
          children: (s.children ?? []).map(trimSpan),
        });
        out.spans = (detail.spans ?? []).map(trimSpan);
      }
      if (fields.has("output")) out.output = clip(detail.run?.result ?? null);
      if (fields.has("scores")) out.scores = detail.scores;
      if (fields.has("events")) out.events = detail.events;
      if (fields.has("review")) out.review = detail.review;
      if (fields.has("comments")) out.comments = detail.comments;
      out.active = detail.active;
      return JSON.stringify(out);
    },
  ),

  tool(
    "query_runs",
    "Filtered run summaries (newest first): by workflow, version (prefix ok), status, thread, or since (ISO date). " +
      "Input/output are omitted — use read_run on a run id for detail. Results are capped at limit; pass the last run's " +
      "createdAt as before to page to older runs.",
    {
      type: "object",
      properties: {
        workflow: str("Workflow name."),
        version: str("Commit sha or short sha prefix."),
        status: { type: "string", enum: ["queued", "running", "completed", "failed", "aborted"] },
        threadId: str("Thread id."),
        since: str("ISO timestamp."),
        before: str("Cursor: ISO timestamp; only runs created before it. Pass the last returned run's createdAt to page."),
        limit: int("Default 100, max 500."),
      },
    },
    async (input) => {
      const q = new URLSearchParams(
        Object.entries(input).filter(([, v]) => v !== undefined) as [string, string][],
      );
      const runs = await api<Record<string, any>[]>("GET", `/runs?${q}`);
      const limit = Number(q.get("limit")) || 100;
      const slim = runs.map(({ input: _input, result: _result, ...rest }) => rest);
      const last = runs[runs.length - 1];
      const note =
        runs.length >= limit && last
          ? `\n[limit ${limit} reached — page with before=${last.createdAt}]`
          : "";
      return JSON.stringify(slim) + note;
    },
  ),

  tool(
    "compare_versions",
    "Per-version cost, duration, success/pass rate, every score source, and where spend goes (spansByLabel) — plus the deltas " +
      "and honest notes (sample size, missing scores, computed (~) cost, cheaper-but-worse). This is what makes the loop legible; " +
      "run it after every optimization, and report all metrics together, never cost alone.",
    {
      type: "object",
      properties: {
        name: str("Workflow name."),
        v1: str("Older version."),
        v2: str("Newer version."),
      },
      required: ["name", "v1", "v2"],
    },
    async (input) => {
      const out = await api(
        "GET",
        `/workflows/${input.name}/compare?v1=${encodeURIComponent(input.v1)}&v2=${encodeURIComponent(input.v2)}`,
      );
      return JSON.stringify(out);
    },
  ),

  tool(
    "read_diff",
    "git diff between two versions over workflow.js, evals and knowledge. The diff is the optimization's explanation — " +
      "summarize it in plain words when reporting a change.",
    {
      type: "object",
      properties: { name: str("Workflow name."), v1: str("Older version."), v2: str("Newer version.") },
      required: ["name", "v1", "v2"],
    },
    async (input) => {
      const out = await api<Record<string, any>>(
        "GET",
        `/workflows/${input.name}/diff?v1=${encodeURIComponent(input.v1)}&v2=${encodeURIComponent(input.v2)}`,
      );
      return out.diff ?? "(no changes)";
    },
  ),

  tool(
    "read_reviews",
    "The human review queue: per run, the review verdict and written summary, the human reviewer's span-anchored comments " +
      "(id, span label, kind, body, resolved), and the score vector. These are the reviewer's reasoning — treat them as hypotheses " +
      "to verify against the trace and scores, not orders. Use read_run on a run id for the full span tree. " +
      "After an edit addresses a comment, close it with resolve_comment and cite its id in the commit message.",
    {
      type: "object",
      properties: {
        workflow: str("Workflow name."),
        version: str("Version."),
        status: { type: "string", enum: ["pending", "submitted", "skipped"] },
        q: str("Search: substring of workflow name, eval case, run id, or review summary."),
        cursor: str("Opaque cursor from a previous page (the response's nextCursor) to continue paging."),
        limit: int("Max items (default 50, max 100)."),
        detail: { type: "boolean", description: "Include every score note (default false; deterministic/judge notes are always included)." },
      },
    },
    async (input) => {
      const q = new URLSearchParams(
        Object.entries(input)
          .filter(([k, v]) => k !== "detail" && v !== undefined)
          .map(([k, v]): [string, string] => [k, String(v)]),
      );
      if (!q.has("limit")) q.set("limit", "50");
      const out = await api<{ items: Record<string, any>[]; nextCursor: string | null }>("GET", `/reviews?${q}`);
      const items = out.items ?? [];
      const slim = items.map(({ review, run, scores, comments }) => ({
        runId: run.id,
        workflow: run.workflowName,
        version: run.workflowVersion?.slice(0, 7) ?? null,
        evalCase: run.evalCase,
        runStatus: run.status,
        createdAt: run.createdAt,
        costUsd: run.costUsd,
        reviewStatus: review.status,
        verdict: review.verdict ?? null,
        summary: review.summary ?? null,
        comments: (comments ?? []).map((c: Record<string, any>) => ({
          id: c.id,
          callId: c.callId,
          spanLabel: c.spanLabel,
          kind: c.kind,
          body: c.body,
          author: c.author,
          resolved: c.resolvedAt != null,
          ...(c.resolvedNote ? { resolvedNote: c.resolvedNote } : {}),
        })),
        scores: (scores ?? []).map((s: Record<string, any>) => ({
          source: s.source,
          scorer: s.scorer,
          value: s.value,
          ...((input.detail || s.source !== "human") && s.note ? { note: s.note } : {}),
        })),
      }));
      const note = out.nextCursor ? `\n[more pages — pass cursor=${out.nextCursor}]` : "";
      return JSON.stringify(slim) + note;
    },
  ),

  tool(
    "resolve_comment",
    "Mark a human comment on a run as addressed (or reopen it). Use after an edit that answers it, with a short note saying " +
      "what changed and at which version — the human can see it next to their comment.",
    {
      type: "object",
      properties: {
        runId: str("Run id the comment belongs to."),
        commentId: str("Comment id (from read_reviews or read_run)."),
        resolved: { type: "boolean", description: "true to resolve (default), false to reopen." },
        note: str("What changed, and at which version."),
      },
      required: ["runId", "commentId"],
    },
    async (input) => {
      const comment = await api<Record<string, any>>(
        "PATCH",
        `/runs/${encodeURIComponent(input.runId)}/comments/${encodeURIComponent(input.commentId)}`,
        {
          resolved: input.resolved === undefined ? true : Boolean(input.resolved),
          ...(input.note !== undefined ? { resolvedNote: input.note } : {}),
        },
      );
      return JSON.stringify(comment);
    },
  ),

  tool(
    "read_file",
    "Read a text file under the Omega root ($OMEGA_ROOT — relative paths resolve from it, e.g. " +
      "'workflows/<name>/workflow.js'). Returns numbered lines. Use offset (1-based line) and limit to page through large files.",
    {
      type: "object",
      properties: {
        path: str("File path, relative to the Omega root or absolute inside it."),
        offset: int("1-based line number to start at (default 1)."),
        limit: int("Max lines to return (default 400, max 2000)."),
      },
      required: ["path"],
    },
    async (input) => {
      const file = await resolvePath(String(input.path), { mustExist: true });
      const info = await stat(file);
      if (!info.isFile()) throw new Error(`not a file: ${input.path}`);
      const buf = await readFile(file);
      if (buf.includes(0)) return `(binary file, ${info.size} bytes)`;
      const lines = buf.toString("utf8").split("\n");
      const total = lines.length;
      const offset = Math.max(1, Math.floor(Number(input.offset) || 1));
      const limit = Math.min(Math.max(1, Math.floor(Number(input.limit) || 400)), 2000);
      const start = offset - 1;
      const slice = lines.slice(start, start + limit);
      const rel = await relToRoot(file);
      if (slice.length === 0) return `[${rel} · ${total} lines · offset ${offset} is past the end of the file]`;
      const end = start + slice.length;
      const width = String(end).length;
      const numbered = slice.map((l, i) => `${String(start + i + 1).padStart(width, " ")}\t${l}`).join("\n");
      const more = end < total ? `showing lines ${offset}-${end} of ${total}; next offset ${end + 1}` : `${total} lines`;
      return `[${rel} · ${more}]\n${numbered}`;
    },
  ),

  tool(
    "write_file",
    "Create or overwrite a text file (parent directories are created). With `name`, `path` is relative to that workflow's repo: " +
      "the write is validated (.js syntax-checked, .json parsed, eval cases schema-checked) and committed as a new version. " +
      "Without `name`, path is relative to the Omega root and nothing is validated. Use edit_file for targeted changes.",
    {
      type: "object",
      properties: {
        name: str("Workflow name. When set, path is relative to the workflow repo and the write is validated + committed."),
        path: str("File path, relative to the workflow repo (with name) or the Omega root (without)."),
        content: str("Full file content."),
        message: str("Commit message explaining the change."),
      },
      required: ["path", "content"],
    },
    async (input) => {
      const hasName = input.name !== undefined && String(input.name) !== "";
      const rawPath = hasName ? path.join("workflows", String(input.name), String(input.path)) : String(input.path);
      const file = await resolvePath(rawPath);
      const info = await stat(file).catch(() => null);
      if (info?.isDirectory()) throw new Error(`path is a directory: ${input.path}`);
      const content = String(input.content ?? "");
      const target = await workflowTarget(file);
      if (target) {
        const out = await api<{ version: string; path: string }>(
          "PUT",
          `/workflows/${encodeURIComponent(target.name)}/files`,
          { path: target.rel, content, message: input.message },
        );
        return `Committed ${out.path} (${lineCount(content)} lines) at version ${out.version.slice(0, 7)}.`;
      }
      if (hasName) throw new Error(`path is not inside a workflow repo: ${input.path}`);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, content);
      return `Wrote ${content.length} bytes (${lineCount(content)} lines) to ${await relToRoot(file)}`;
    },
  ),

  tool(
    "edit_file",
    "Edit a text file under the Omega root. Two modes: (1) string replacement — old_string → new_string " +
      "(old_string must occur exactly once unless replace_all:true); (2) line-range replacement — offset " +
      "(1-based start line), limit (number of lines to replace), new_string. Writes inside a workflow repo " +
      "are committed automatically as a new version.",
    {
      type: "object",
      properties: {
        path: str("File path, relative to the Omega root or absolute inside it."),
        new_string: str("Replacement text."),
        old_string: str("Exact text to replace (string mode)."),
        replace_all: { type: "boolean", description: "Replace every occurrence of old_string (default false)." },
        offset: int("1-based start line (line-range mode; requires limit)."),
        limit: int("Number of lines to replace from offset (line-range mode; may be 0 to insert)."),
        message: str("Optional commit message."),
      },
      required: ["path", "new_string"],
    },
    async (input) => {
      const file = await resolvePath(String(input.path), { mustExist: true });
      const info = await stat(file);
      if (!info.isFile()) throw new Error(`not a file: ${input.path}`);
      const buf = await readFile(file);
      if (buf.includes(0)) throw new Error(`refusing to edit binary file: ${input.path}`);
      const original = buf.toString("utf8");
      const replacement = String(input.new_string ?? "");
      let updated: string;
      let mode: string;

      if (typeof input.old_string === "string" && input.old_string.length > 0) {
        const occurrences = original.split(input.old_string).length - 1;
        if (occurrences === 0) throw new Error("old_string not found in file");
        if (occurrences > 1 && !input.replace_all) {
          throw new Error(`old_string occurs ${occurrences} times; include more context or set replace_all`);
        }
        updated = input.replace_all
          ? original.split(input.old_string).join(replacement)
          : original.replace(input.old_string, replacement);
        mode = occurrences > 1 ? `${occurrences} replacements` : "1 replacement";
      } else if (input.offset !== undefined) {
        const offset = Math.floor(Number(input.offset));
        const limit = Math.floor(Number(input.limit));
        if (!Number.isFinite(offset) || offset < 1) throw new Error("offset must be a 1-based line number");
        if (!Number.isFinite(limit) || limit < 0) throw new Error("limit must be a non-negative line count");
        const lines = original.split("\n");
        if (offset > lines.length) {
          throw new Error(`offset ${offset} is past the end of the file (${lines.length} lines)`);
        }
        lines.splice(offset - 1, limit, ...replacement.split("\n"));
        updated = lines.join("\n");
        mode = `replaced ${limit} line(s) at offset ${offset}`;
      } else {
        throw new Error("provide old_string (string replacement) or offset+limit (line-range replacement)");
      }

      if (updated === original) return "No change (replacement produced identical content).";
      const target = await workflowTarget(file);
      if (target) {
        const out = await api<{ version: string; path: string }>(
          "PUT",
          `/workflows/${encodeURIComponent(target.name)}/files`,
          { path: target.rel, content: updated, message: input.message },
        );
        return `Edited ${out.path} (${mode}) · committed ${out.version.slice(0, 7)}`;
      }
      await writeFile(file, updated);
      return `Edited ${await relToRoot(file)} (${mode})`;
    },
  ),

  tool(
    "bash",
    "Run a bash command with cwd at the Omega root ($OMEGA_ROOT), or at a workflow's directory when `name` is given. " +
      "Can inspect AND modify files — use it for git (log/diff/commit), mkdir, mv, rm, scripts, and inspecting artifacts. " +
      "Changes made inside a workflow repo are committed automatically after the command unless you committed yourself. " +
      "Keep paths within the Omega root. Output is capped; non-zero exits are returned as text, not errors.",
    {
      type: "object",
      properties: {
        command: str("Bash command, e.g. 'git -C workflows/my-wf log --oneline -5'."),
        name: str("Workflow name whose directory to run in. Omit to run at the Omega root."),
        timeoutMs: int("Timeout in ms (default 15000, max 60000)."),
      },
      required: ["command"],
    },
    async (input, ctx) => {
      let dir: string;
      if (input.name !== undefined && String(input.name) !== "") {
        const wfName = String(input.name);
        if (wfName.startsWith(".") || wfName.includes("/") || wfName.includes("\\")) {
          throw new Error(`invalid workflow name: ${wfName}`);
        }
        dir = await resolvePath(path.join("workflows", wfName), { mustExist: true });
        const info = await stat(dir);
        if (!info.isDirectory()) throw new Error(`not a workflow directory: ${wfName}`);
      } else {
        dir = await resolvePath(".", { mustExist: true });
      }
      const timeout = Math.min(Number(input.timeoutMs) || 15_000, 60_000);
      let out: string;
      try {
        const { stdout, stderr } = await execFileP("bash", ["-c", String(input.command)], {
          cwd: dir,
          timeout,
          maxBuffer: 1024 * 1024,
          signal: ctx.signal,
        });
        out = (stdout + (stderr ? `\n[stderr]\n${stderr}` : "")).trim();
      } catch (err) {
        const e = err as { code?: unknown; stdout?: string; stderr?: string; message?: string; killed?: boolean };
        if (ctx.signal?.aborted) return "aborted";
        const head = e.killed ? `timed out after ${timeout}ms` : `exit ${e.code ?? "?"}`;
        out = `${head}\n${e.stdout ?? ""}${e.stderr ? `\n[stderr]\n${e.stderr}` : ""}`.trim();
      }
      const commit = await maybeCommitWorkflow(dir);
      const body = out ? out.slice(0, 16_000) : "(no output)";
      return commit ? `${body}\n[auto-commit${commit.trim()}]` : body;
    },
  ),
];

export function toolDefinitions(): Record<string, unknown>[] {
  return harnessTools.map((t) => t.definition);
}

export function findTool(name: string): HarnessTool | undefined {
  return harnessTools.find((t) => t.definition.name === name);
}
