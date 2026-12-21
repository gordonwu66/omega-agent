import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat as fsStat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  evalCaseSchema,
  type CompareResult,
  type CreateWorkflowInput,
  type EvalCase,
  type HumanCriterion,
  type Run,
  type RunEvalsInput,
  type ScoreSource,
  type Stat,
  type StartWorkflowRunInput,
  type VersionMetrics,
  type WorkflowDetail,
  type WorkflowDiskFile,
  type WorkflowFile,
  type WorkflowFileContent,
  type WorkflowFiles,
  type WorkflowListPage,
  type WorkflowSummary,
} from "@omega/contracts";
import {
  clampPageLimit,
  decodeCursor,
  encodeCursor,
  ensureWorkflowRow,
  getWorkflowByName,
  insertWorkflow,
  listScores,
  listWorkflowRows,
  meanScoresForVersion,
  queryRuns,
  versionCommentStats,
  versionRuns,
  versionSpanEnds,
  workflowRunAggregates,
  type Db,
  type WorkflowListInput,
  type WorkflowRow,
} from "@omega/db";
import { gitOps } from "@omega/workflow";
import { env } from "../env.js";
import { resolveExistingFolder } from "../folder.js";
import { HttpError } from "../runs/thread-executor.js";
import { launchWorkflowRuns } from "../runs/workflow-executor.js";
import { getJudgeSettings } from "../settings.js";

const execFileP = promisify(execFile);

/**
 * Workflow service (SYSTEM_DESIGN §7). REST routes and the MCP tools both call
 * this — one code path, two front doors. Git is the version store: every write
 * commits, so the tree is always clean and every edit is a version.
 */

const SCAFFOLD_SOURCE = `/**
 * Omega workflow. Default-export an async function; its return value is the
 * run's output. Each agent() call is one Claude Code or Codex CLI session;
 * see the meta-agent prompt for its options.
 */
export default async function ({ input, agent, log }) {
  const runtime = input?.runtime ?? "claude"; // "claude" | "codex" | "fake" (control-flow tests)
  const reply = await agent(\`Say hello to \${input?.name ?? "the world"} in one short sentence.\`, {
    runtime,
    model: runtime === "claude" ? "haiku" : undefined, // codex: omit to use the user's default
    label: "hello",
    timeoutMs: 120_000,
  });
  log(\`hello span cost \${reply.costUsd ?? "unknown"}\`);
  return { text: reply.text };
}
`;

/** A workflow name is one directory segment under $OMEGA_ROOT/workflows. */
function safeWorkflowName(name: string): boolean {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 128 &&
    !name.startsWith(".") &&
    !name.includes("/") &&
    !name.includes("\\") &&
    !name.includes("\0")
  );
}

/**
 * Workflows are literally directories on disk ($OMEGA_ROOT/workflows/<name>/).
 * The DB row is a registration/cache: a directory created directly (e.g. by
 * the meta-agent via bash) is adopted on first sight, and a missing repo is
 * initialized so it is immediately usable.
 */
async function requireWorkflow(sql: Db, name: string): Promise<WorkflowRow> {
  if (!safeWorkflowName(name)) throw new HttpError(404, `workflow "${name}" not found`);
  const dir = path.join(env.workflowsDir, name);
  const info = await fsStat(dir).catch(() => null);
  if (!info?.isDirectory()) throw new HttpError(404, `workflow "${name}" not found`);
  const wf = await ensureWorkflowRow(sql, { name, path: dir });
  if (!existsSync(path.join(dir, ".git"))) {
    await gitOps.gitInit(dir);
    await gitOps.commitAll(dir, `create workflow ${name}`);
  }
  return wf;
}

/**
 * One-time move from the old hidden location ($OMEGA_ROOT/.omega/workflows)
 * to the visible $OMEGA_ROOT/workflows, updating DB paths to match.
 */
export async function migrateLegacyWorkflows(sql: Db): Promise<void> {
  const legacy = path.join(env.omegaRoot, ".omega", "workflows");
  if (!existsSync(legacy)) return;
  await mkdir(env.workflowsDir, { recursive: true });
  for (const entry of await readdir(legacy, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const from = path.join(legacy, entry.name);
    const to = path.join(env.workflowsDir, entry.name);
    if (!existsSync(to)) await rename(from, to);
  }
  await sql`
    update workflows
    set path = ${env.workflowsDir} || substring(path from ${legacy.length + 1})
    where path like ${legacy + "/%"}
  `;
  const rest = await readdir(legacy).catch(() => []);
  if (rest.length === 0) await rm(legacy, { recursive: true, force: true });
}

/** Directory names under the workflows root (direct child dirs, dot-dirs skipped). */
async function workflowDirNames(): Promise<string[]> {
  const entries = await readdir(env.workflowsDir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((e) => e.isDirectory() && safeWorkflowName(e.name))
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
}

export async function createWorkflow(sql: Db, input: CreateWorkflowInput): Promise<WorkflowRow> {
  if (await getWorkflowByName(sql, input.name)) throw new HttpError(409, `workflow "${input.name}" already exists`);
  const dir = path.join(env.workflowsDir, input.name);
  if (existsSync(dir)) throw new HttpError(409, `directory already exists: ${dir}`);

  await mkdir(path.join(dir, "evals"), { recursive: true });
  await mkdir(path.join(dir, "knowledge"), { recursive: true });
  await mkdir(path.join(dir, "artifacts"), { recursive: true });
  await writeFile(path.join(dir, ".gitignore"), "artifacts/\nnode_modules/\n");
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ name: input.name, private: true, type: "module" }, null, 2) + "\n");
  await writeFile(path.join(dir, "workflow.js"), SCAFFOLD_SOURCE);
  await writeFile(path.join(dir, "evals", ".gitkeep"), "");
  await writeFile(
    path.join(dir, "knowledge", "README.md"),
    `# ${input.title ?? input.name}\n\n${input.description ?? "Specs, rubrics, and domain notes the workflow and its judges read."}\n`,
  );
  await gitOps.gitInit(dir);
  await gitOps.commitAll(dir, `create workflow ${input.name}`);
  return insertWorkflow(sql, { name: input.name, path: dir, title: input.title, description: input.description });
}

/** Reject syntax errors in an ES module before they become a version. */
async function checkModuleSyntax(source: string, label: string): Promise<void> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "omega-check-"));
  const file = path.join(tmp, "module.mjs");
  try {
    await writeFile(file, source);
    await execFileP(process.execPath, ["--check", file]);
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? String(err);
    throw new HttpError(400, `${label} has a syntax error:\n${stderr.replaceAll(file, label).trim()}`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/** Reject syntax errors before they become a version. */
async function checkSyntax(source: string): Promise<void> {
  await checkModuleSyntax(source, "workflow.js");
  if (!/export\s+default|export\s+(async\s+)?function\s+run\b/.test(source)) {
    throw new HttpError(400, "workflow.js must `export default async function (ctx) { … }`");
  }
}

async function writeAndCommit(wf: WorkflowRow, rel: string, content: string, message: string) {
  const dirty = await gitOps.dirtyPaths(wf.path);
  if (dirty.length) throw new HttpError(409, "workflow tree is dirty; refusing to commit over it", { dirty });
  const file = path.join(wf.path, rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  const version = await gitOps.commitAll(wf.path, message);
  return { version, path: rel };
}

export async function writeWorkflowSource(sql: Db, name: string, source: string, message?: string) {
  const wf = await requireWorkflow(sql, name);
  await checkSyntax(source);
  return writeAndCommit(wf, "workflow.js", source, message ?? "update workflow.js");
}

export async function writeKnowledge(sql: Db, name: string, rel: string, content: string, message?: string) {
  return writeWorkflowFile(sql, name, path.posix.join("knowledge", rel), content, message);
}

const RESERVED_WORKFLOW_PATHS = /^(\.git|node_modules|artifacts)(\/|$)/;

/**
 * Write any text file in the workflow repo (knowledge/, prompts/, lib/,
 * scripts/, data/, evals/). Validates before committing: workflow.js goes
 * through writeWorkflowSource, eval cases through the eval schema, .js/.mjs
 * files are syntax-checked, .json files parsed.
 */
export async function writeWorkflowFile(sql: Db, name: string, relPath: string, content: string, message?: string) {
  const wf = await requireWorkflow(sql, name);
  if (!relPath || relPath.includes("\0")) throw new HttpError(400, "path is required");
  const clean = path.posix.normalize(relPath.replace(/^\/+/, ""));
  if (clean === "." || clean === ".." || clean.startsWith("../") || RESERVED_WORKFLOW_PATHS.test(clean)) {
    throw new HttpError(400, `refusing path: ${relPath}`);
  }
  if (clean === "workflow.js") return writeWorkflowSource(sql, name, content, message);
  if (clean.startsWith("evals/") && clean.endsWith(".json")) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch (err) {
      throw new HttpError(400, `${clean} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    const result = evalCaseSchema.safeParse(parsed);
    if (!result.success) throw new HttpError(400, `invalid eval case: ${result.error.message}`);
    return writeEval(sql, name, result.data, message);
  }
  if (/\.(m?js|cjs)$/.test(clean)) await checkModuleSyntax(content, clean);
  if (clean.endsWith(".json")) {
    try {
      JSON.parse(content);
    } catch (err) {
      throw new HttpError(400, `${clean} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return writeAndCommit(wf, clean, content, message ?? `update ${clean}`);
}

export async function writeEval(sql: Db, name: string, evalCase: EvalCase, message?: string) {
  const wf = await requireWorkflow(sql, name);
  return writeAndCommit(
    wf,
    `evals/${evalCase.name}.json`,
    JSON.stringify(evalCase, null, 2) + "\n",
    message ?? `update eval ${evalCase.name}`,
  );
}

async function filesAt(dir: string, version: string, sub: string): Promise<WorkflowFile[]> {
  const paths = (await gitOps.listFiles(dir, version, sub)).filter((p) => !p.endsWith(".gitkeep"));
  return Promise.all(paths.map(async (p) => ({ path: p, content: (await gitOps.showFile(dir, version, p)) ?? "" })));
}

export async function readWorkflow(sql: Db, name: string, version?: string) {
  const wf = await requireWorkflow(sql, name);
  const sha = await resolve(wf, version ?? "HEAD");
  return {
    name,
    version: sha,
    source: await gitOps.showFile(wf.path, sha, "workflow.js"),
    knowledge: await filesAt(wf.path, sha, "knowledge"),
    evals: await filesAt(wf.path, sha, "evals"),
  };
}

/** Human scorers declared by an eval case at a version (rendered as review form fields). */
export async function humanCriteria(
  sql: Db,
  name: string,
  version: string | null,
  evalCase: string | null,
): Promise<HumanCriterion[]> {
  if (!evalCase) return [];
  try {
    const wf = await requireWorkflow(sql, name);
    const sha = await resolve(wf, version ?? "HEAD");
    const file = await gitOps.showFile(wf.path, sha, `evals/${evalCase}.json`);
    if (!file) return [];
    const parsed = evalCaseSchema.parse(JSON.parse(file));
    return parsed.scorers
      .filter((s): s is Extract<typeof s, { type: "human" }> => s.type === "human")
      .map((s) => ({ name: s.name, rubric: s.rubric ?? null, description: s.description ?? null }));
  } catch {
    return [];
  }
}

async function resolve(wf: WorkflowRow, version: string): Promise<string> {
  try {
    return await gitOps.resolveVersion(wf.path, version);
  } catch {
    throw new HttpError(404, `version "${version}" not found in ${wf.name}`);
  }
}

export async function readDiff(sql: Db, name: string, v1: string, v2: string) {
  const wf = await requireWorkflow(sql, name);
  const [a, b] = await Promise.all([resolve(wf, v1), resolve(wf, v2)]);
  return { v1: a, v2: b, diff: await gitOps.diff(wf.path, a, b) };
}

/**
 * Disk adoption: register any workflows/ directory not yet in the DB (the meta
 * agent can create repos via bash). One readdir + one small select when nothing
 * changed; the upsert only fires for fresh directories. Runs at boot and on
 * GET /workflows so a new repo appears immediately.
 */
export async function adoptWorkflowDirs(sql: Db): Promise<void> {
  const names = await workflowDirNames();
  if (names.length === 0) return;
  const known = new Set((await listWorkflowRows(sql)).map((r) => r.name));
  const fresh = names.filter((n) => !known.has(n));
  if (fresh.length === 0) return;
  await Promise.all(
    fresh.map((name) => ensureWorkflowRow(sql, { name, path: path.join(env.workflowsDir, name) })),
  );
}

/**
 * GET /workflows — filter and sort across the whole collection, then paginate
 * with an opaque offset cursor. Page rows carry their full stats.
 */
export async function listWorkflows(sql: Db, input: WorkflowListInput = {}): Promise<WorkflowListPage> {
  await adoptWorkflowDirs(sql);
  const limit = clampPageLimit(input.limit);
  const rows = await listWorkflowRows(sql);
  const aggs = await workflowRunAggregates(sql);
  const q = input.q?.trim().toLowerCase() ?? "";

  const entries = await Promise.all(
    rows.map(async (wf) => {
      let latestVersion: string | null = null;
      try {
        latestVersion = await gitOps.headSha(wf.path);
      } catch {
        /* repo missing — surfaced as no versions */
      }
      return {
        wf,
        agg: aggs.get(wf.id),
        latestVersion,
        lastStatus: aggs.get(wf.id)?.lastRunStatus ?? null,
      };
    }),
  );

  const filtered = entries.filter(({ wf, lastStatus }) => {
    if (q) {
      const hay = `${wf.name}\n${wf.title ?? ""}\n${wf.description ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    if (input.status) {
      if (input.status === "never" ? lastStatus !== null : lastStatus !== input.status) return false;
    }
    return true;
  });

  const sort = input.sort ?? "created";
  const dir = input.dir ?? (sort === "name" || sort === "latestSha" ? "asc" : "desc");
  const sign = dir === "asc" ? 1 : -1;
  const label = (e: (typeof entries)[number]) => e.wf.title?.trim() || e.wf.name;
  const compareNullable = (a: string | null, b: string | null, cmp: (x: string, y: string) => number) => {
    if (a == null && b == null) return 0;
    if (a == null) return 1;
    if (b == null) return -1;
    return sign * cmp(a, b);
  };

  filtered.sort((a, b) => {
    switch (sort) {
      case "name":
        return (
          sign *
          (label(a).localeCompare(label(b), undefined, { sensitivity: "base" }) ||
            a.wf.name.localeCompare(b.wf.name))
        );
      case "lastStatus":
        return compareNullable(a.lastStatus, b.lastStatus, (x, y) => x.localeCompare(y));
      case "lastRun": {
        const at = a.agg?.lastRunAt ?? null;
        const bt = b.agg?.lastRunAt ?? null;
        if (at == null && bt == null) return 0;
        if (at == null) return 1;
        if (bt == null) return -1;
        return sign * (at < bt ? -1 : at > bt ? 1 : 0);
      }
      case "runs":
        return sign * ((a.agg?.runCount ?? 0) - (b.agg?.runCount ?? 0));
      case "latestSha":
        return compareNullable(a.latestVersion, b.latestVersion, (x, y) => x.localeCompare(y));
      case "created":
      default:
        return (
          sign *
          (a.wf.createdAt < b.wf.createdAt ? -1 : a.wf.createdAt > b.wf.createdAt ? 1 : a.wf.id.localeCompare(b.wf.id))
        );
    }
  });

  const cur = input.cursor ? decodeCursor<{ o?: number }>(input.cursor) : null;
  const offset = cur && typeof cur.o === "number" && cur.o >= 0 ? Math.floor(cur.o) : 0;
  const page = filtered.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const nextCursor = nextOffset < filtered.length ? encodeCursor({ o: nextOffset }) : null;
  const items = await Promise.all(page.map(({ wf, agg }) => summarize(sql, wf, agg)));
  return { items, nextCursor };
}

// ---------------------------------------------------------------------------
// On-disk file list + reader (the workflows page shows the real files)
// ---------------------------------------------------------------------------

const FILE_TREE_IGNORED = new Set([".git", "node_modules"]);
const MAX_LISTED_FILES = 5_000;
const MAX_FILE_BYTES = 256 * 1024;

export async function listWorkflowFiles(sql: Db, name: string): Promise<WorkflowFiles> {
  const wf = await requireWorkflow(sql, name);
  const files: WorkflowDiskFile[] = [];

  async function walk(rel: string): Promise<void> {
    if (files.length >= MAX_LISTED_FILES) return;
    const entries = await readdir(path.join(wf.path, rel), { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_LISTED_FILES) return;
      if (entry.isDirectory()) {
        if (FILE_TREE_IGNORED.has(entry.name)) continue;
        await walk(path.join(rel, entry.name));
      } else if (entry.isFile()) {
        const full = path.join(wf.path, rel, entry.name);
        const info = await fsStat(full).catch(() => null);
        if (!info) continue;
        files.push({
          path: path.join(rel, entry.name).split(path.sep).join("/"),
          size: info.size,
          mtime: info.mtime.toISOString(),
        });
      }
    }
  }

  await walk("");
  return { name, path: wf.path, files };
}

export async function readWorkflowFile(sql: Db, name: string, relPath: string): Promise<WorkflowFileContent> {
  const wf = await requireWorkflow(sql, name);
  if (!relPath || relPath.includes("\0")) throw new HttpError(400, "path is required");
  const clean = relPath.replace(/^\/+/, "");
  if (clean === ".git" || clean.startsWith(".git/")) throw new HttpError(400, "refusing to read .git internals");
  const root = path.resolve(wf.path);
  const target = path.resolve(root, clean);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new HttpError(400, "path escapes the workflow directory");
  }
  const info = await fsStat(target).catch(() => null);
  if (!info) throw new HttpError(404, `file not found: ${relPath}`);
  const realRoot = await realpath(root);
  const real = await realpath(target);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) {
    throw new HttpError(400, "path escapes the workflow directory");
  }
  const realInfo = await fsStat(real);
  if (!realInfo.isFile()) throw new HttpError(404, `not a file: ${relPath}`);
  const buf = await readFile(real);
  const truncated = buf.length > MAX_FILE_BYTES;
  const slice = truncated ? buf.subarray(0, MAX_FILE_BYTES) : buf;
  const binary = slice.includes(0);
  return {
    path: clean.split(path.sep).join("/"),
    size: realInfo.size,
    mtime: realInfo.mtime.toISOString(),
    binary,
    truncated,
    content: binary ? null : slice.toString("utf8"),
  };
}

async function summarize(
  sql: Db,
  wf: WorkflowRow,
  agg?: { runCount: number; totalCostUsd: number | null; lastRunStatus: Run["status"] | null; lastRunAt: string | null },
): Promise<WorkflowSummary> {
  let latest: string | null = null;
  let versionCount = 0;
  try {
    latest = await gitOps.headSha(wf.path);
    versionCount = await gitOps.commitCount(wf.path);
  } catch {
    /* repo missing — surfaced as no versions */
  }
  return {
    ...wf,
    latestVersion: latest,
    versionCount,
    runCount: agg?.runCount ?? 0,
    totalCostUsd: agg?.totalCostUsd ?? null,
    lastRunStatus: agg?.lastRunStatus ?? null,
    lastRunAt: agg?.lastRunAt ?? null,
    latestScores: latest ? await meanScoresForVersion(sql, wf.id, latest) : {},
  };
}

export async function getWorkflowDetail(sql: Db, name: string, version?: string): Promise<WorkflowDetail> {
  const wf = await requireWorkflow(sql, name);
  const aggs = await workflowRunAggregates(sql, [wf.id]);
  const summary = await summarize(sql, wf, aggs.get(wf.id));
  const sha = await resolve(wf, version ?? "HEAD");
  const commits = await gitOps.log(wf.path);
  return {
    ...summary,
    version: sha,
    source: await gitOps.showFile(wf.path, sha, "workflow.js"),
    knowledge: await filesAt(wf.path, sha, "knowledge"),
    evals: await filesAt(wf.path, sha, "evals"),
    versions: commits.map((c) => ({ ...c, shortSha: c.sha.slice(0, 7) })),
    runs: await queryRuns(sql, { workflow: name, limit: 100 }),
    dirty: await gitOps.dirtyPaths(wf.path),
  };
}

/**
 * Where a version executes: the repo itself at HEAD (refusing a dirty tree,
 * §6), or a read-only snapshot for an older version.
 */
async function executionDir(wf: WorkflowRow, version?: string): Promise<{ sha: string; dir: string }> {
  const head = await gitOps.headSha(wf.path);
  const sha = version ? await resolve(wf, version) : head;
  if (sha === head) {
    const dirty = await gitOps.dirtyPaths(wf.path);
    if (dirty.length) {
      throw new HttpError(409, "workflow tree is dirty; commit or revert before running", { dirty });
    }
  }
  // Always execute from a snapshot keyed by sha: Node caches modules by
  // resolved path, so helper modules under lib/ would otherwise stay stale at HEAD.
  const dir = path.join(env.snapshotsDir, wf.name, sha);
  if (!existsSync(path.join(dir, "workflow.js"))) await gitOps.exportVersion(wf.path, sha, dir);
  return { sha, dir };
}

export async function runWorkflow(sql: Db, name: string, input: StartWorkflowRunInput) {
  const wf = await requireWorkflow(sql, name);
  const { sha, dir } = await executionDir(wf, input.version);
  let workDir: string | undefined;
  if (input.workDir) {
    const resolved = await resolveExistingFolder(input.workDir);
    if (!resolved.ok) throw new HttpError(400, resolved.error);
    workDir = resolved.folder;
  }
  const runs = await launchWorkflowRuns(sql, {
    workflow: wf,
    version: sha,
    dir,
    input: input.input,
    runs: input.runs ?? 1,
    workDir,
  });
  return { version: sha, runIds: runs.map((r) => r.id) };
}

/** Score N runs per eval case at a version (run_evals). */
export async function runEvals(sql: Db, name: string, input: RunEvalsInput) {
  const wf = await requireWorkflow(sql, name);
  const { sha, dir } = await executionDir(wf, input.version);
  const files = await filesAt(wf.path, sha, "evals");
  const cases: EvalCase[] = [];
  const errors: string[] = [];
  for (const f of files) {
    if (!f.path.endsWith(".json")) continue;
    try {
      const parsed = evalCaseSchema.parse(JSON.parse(f.content));
      if (!input.cases || input.cases.includes(parsed.name)) cases.push(parsed);
    } catch (err) {
      errors.push(`${f.path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (cases.length === 0) {
    throw new HttpError(400, `no runnable eval cases at ${sha.slice(0, 7)}${errors.length ? `: ${errors.join("; ")}` : ""}`);
  }
  const launched: { evalCase: string; runIds: string[] }[] = [];
  // Hold one set of defaults across every case and repetition, including queued runs.
  const judgeDefaults = getJudgeSettings();
  for (const c of cases) {
    const runs = await launchWorkflowRuns(sql, {
      workflow: wf,
      version: sha,
      dir,
      input: c.input,
      runs: input.runs ?? 1,
      evalCase: { ...c, judgeDefaults },
    });
    launched.push({ evalCase: c.name, runIds: runs.map((r) => r.id) });
  }
  return { version: sha, cases: launched, errors };
}

// ---------------------------------------------------------------------------
// compare_versions
// ---------------------------------------------------------------------------

function stat(values: (number | null | undefined)[]): Stat {
  const xs = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  if (xs.length === 0) return { n: 0, mean: null, sd: null, min: null, max: null };
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = xs.length > 1 ? Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1)) : 0;
  return { n: xs.length, mean, sd, min: Math.min(...xs), max: Math.max(...xs) };
}

async function versionMetrics(sql: Db, wf: WorkflowRow, sha: string, message: string | null): Promise<VersionMetrics> {
  const runs = await versionRuns(sql, wf.id, sha);
  const terminal = runs.filter((r) => r.status === "completed" || r.status === "failed" || r.status === "aborted");
  const completed = runs.filter((r) => r.status === "completed");
  const scores = await listScores(sql, runs.map((r) => r.id));
  const spans = (await versionSpanEnds(sql, wf.id, sha)).filter((s) => s.kind !== "group");
  const commentStats = await versionCommentStats(sql, wf.id, sha);

  // Per-run mean per source, then the distribution of those means over runs.
  const bySource: Partial<Record<ScoreSource, Stat>> = {};
  for (const source of ["deterministic", "judge", "human"] as const) {
    const perRun = runs
      .map((r) => scores.filter((s) => s.runId === r.id && s.source === source).map((s) => s.value))
      .filter((v) => v.length > 0)
      .map((v) => v.reduce((a, b) => a + b, 0) / v.length);
    if (perRun.length) bySource[source] = stat(perRun);
  }
  // Same, broken out per scorer so human criteria (triage, clarity, …) stay distinct.
  const scorerKeys = new Map<string, { source: ScoreSource; scorer: string }>();
  for (const s of scores) {
    const scorer = s.scorer ?? s.source;
    scorerKeys.set(`${s.source}:${scorer}`, { source: s.source, scorer });
  }
  const scoresByScorer: VersionMetrics["scoresByScorer"] = [];
  for (const [key, { source, scorer }] of scorerKeys) {
    const perRun = runs
      .map((r) => scores.filter((s) => s.runId === r.id && s.source === source && (s.scorer ?? s.source) === scorer).map((s) => s.value))
      .filter((v) => v.length > 0)
      .map((v) => v.reduce((a, b) => a + b, 0) / v.length);
    if (perRun.length) scoresByScorer.push({ source, scorer, stat: stat(perRun) });
  }
  scoresByScorer.sort((a, b) => a.source.localeCompare(b.source) || a.scorer.localeCompare(b.scorer));
  const scored = runs.filter((r) => scores.some((s) => s.runId === r.id && s.source === "deterministic"));
  const passed = scored.filter((r) => scores.filter((s) => s.runId === r.id && s.source === "deterministic").every((s) => s.value >= 1));

  const runtimes: VersionMetrics["runtimes"] = {};
  const models: VersionMetrics["models"] = {};
  const labels = new Map<string, { spans: number; cost: number; dur: number[] }>();
  for (const s of spans) {
    const rt = (runtimes[s.runtime ?? "unknown"] ??= { spans: 0, costUsd: 0 });
    rt.spans += 1;
    rt.costUsd += s.costUsd ?? 0;
    const m = (models[s.model ?? "unknown"] ??= { spans: 0, costUsd: 0 });
    m.spans += 1;
    m.costUsd += s.costUsd ?? 0;
    const key = s.label ?? "(unlabeled)";
    const l = labels.get(key) ?? { spans: 0, cost: 0, dur: [] };
    l.spans += 1;
    l.cost += s.costUsd ?? 0;
    if (s.durationMs != null) l.dur.push(s.durationMs);
    labels.set(key, l);
  }
  const spanSpend = [...labels.values()].reduce((a, l) => a + l.cost, 0);
  const runCount = Math.max(1, runs.length);

  const durationOf = (r: Run) =>
    r.startedAt && r.endedAt ? new Date(r.endedAt).getTime() - new Date(r.startedAt).getTime() : null;

  return {
    version: sha,
    message,
    runs: runs.length,
    completed: completed.length,
    failed: runs.filter((r) => r.status === "failed").length,
    aborted: runs.filter((r) => r.status === "aborted").length,
    successRate: terminal.length ? completed.length / terminal.length : null,
    passRate: scored.length ? passed.length / scored.length : null,
    costUsd: stat(completed.map((r) => r.costUsd)),
    durationMs: stat(completed.map(durationOf)),
    tokens: {
      input: stat(completed.map((r) => r.inputTokens)),
      output: stat(completed.map((r) => r.outputTokens)),
      cacheRead: stat(completed.map((r) => r.cacheReadTokens)),
    },
    costSources: [...new Set(runs.map((r) => r.costSource).filter((s): s is NonNullable<typeof s> => !!s))],
    runtimes,
    models,
    scores: bySource,
    scoresByScorer,
    feedback: {
      open: commentStats.reduce((a, c) => a + c.open, 0),
      total: commentStats.reduce((a, c) => a + c.total, 0),
      bySpanLabel: commentStats,
    },
    spansByLabel: [...labels.entries()]
      .map(([label, l]) => ({
        label,
        spans: l.spans,
        meanCostUsd: l.cost / runCount,
        share: spanSpend > 0 ? l.cost / spanSpend : null,
        meanDurationMs: l.dur.length ? l.dur.reduce((a, b) => a + b, 0) / l.dur.length : null,
      }))
      .sort((a, b) => (b.meanCostUsd ?? 0) - (a.meanCostUsd ?? 0)),
  };
}

function delta(a: number | null | undefined, b: number | null | undefined): number | null {
  return a == null || b == null ? null : b - a;
}

export async function compareVersions(sql: Db, name: string, v1: string, v2: string): Promise<CompareResult> {
  const wf = await requireWorkflow(sql, name);
  const [a, b] = await Promise.all([resolve(wf, v1), resolve(wf, v2)]);
  const commits = new Map((await gitOps.log(wf.path)).map((c) => [c.sha, c.message]));
  const [m1, m2] = await Promise.all([
    versionMetrics(sql, wf, a, commits.get(a) ?? null),
    versionMetrics(sql, wf, b, commits.get(b) ?? null),
  ]);

  const notes: string[] = [];
  for (const m of [m1, m2]) {
    if (m.runs === 0) notes.push(`${m.version.slice(0, 7)} has no runs yet — run it before comparing.`);
    else if (m.completed < 3) notes.push(`${m.version.slice(0, 7)} has only ${m.completed} completed run(s); runs are not reproducible, so treat the delta as noisy.`);
    if (m.runs > 0 && Object.keys(m.scores).length === 0) notes.push(`${m.version.slice(0, 7)} has no scores: comparable on cost and duration only, not quality.`);
    if (m.costSources.includes("computed") || m.costSources.includes("mixed")) notes.push(`${m.version.slice(0, 7)} includes computed (~) cost from a pricing table, not reported spend.`);
  }
  const sources = new Set([...Object.keys(m1.scores), ...Object.keys(m2.scores)]) as Set<ScoreSource>;
  const scoreDelta: CompareResult["delta"]["scores"] = {};
  for (const s of sources) scoreDelta[s] = delta(m1.scores[s]?.mean, m2.scores[s]?.mean);

  const breakdownKeys = new Map<string, { source: ScoreSource; scorer: string }>();
  for (const b of [...m1.scoresByScorer, ...m2.scoresByScorer]) {
    breakdownKeys.set(`${b.source}:${b.scorer}`, { source: b.source, scorer: b.scorer });
  }
  const scoreBreakdown: CompareResult["delta"]["scoreBreakdown"] = [...breakdownKeys.values()]
    .map(({ source, scorer }) => ({
      source,
      scorer,
      delta: delta(
        m1.scoresByScorer.find((b) => b.source === source && b.scorer === scorer)?.stat.mean,
        m2.scoresByScorer.find((b) => b.source === source && b.scorer === scorer)?.stat.mean,
      ),
    }))
    .sort((a, b) => a.source.localeCompare(b.source) || a.scorer.localeCompare(b.scorer));

  for (const m of [m1, m2]) {
    if (m.feedback.open > 0) {
      const top = m.feedback.bySpanLabel
        .filter((l) => l.open > 0)
        .slice(0, 3)
        .map((l) => `${l.label ?? "(run)"} ×${l.open}`)
        .join(", ");
      notes.push(`${m.version.slice(0, 7)} has ${m.feedback.open} open human comment(s)${top ? ` (${top})` : ""} — read them before trusting the scores.`);
    }
  }

  const costD = delta(m1.costUsd.mean, m2.costUsd.mean);
  if (costD != null && costD < 0 && Object.values(scoreDelta).some((d) => d != null && d < 0)) {
    notes.push("v2 is cheaper but at least one score source got worse — not a clean improvement.");
  }

  return {
    workflow: name,
    v1: m1,
    v2: m2,
    delta: {
      meanCostUsd: costD,
      meanDurationMs: delta(m1.durationMs.mean, m2.durationMs.mean),
      successRate: delta(m1.successRate, m2.successRate),
      passRate: delta(m1.passRate, m2.passRate),
      scores: scoreDelta,
      scoreBreakdown,
    },
    notes,
  };
}
