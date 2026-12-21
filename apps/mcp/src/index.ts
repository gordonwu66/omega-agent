#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

/**
 * The meta-agent's tool server (SYSTEM_DESIGN §7, M5). stdio transport, one
 * process per meta-agent turn. Tools call the Omega server's REST API — the
 * same service layer the UI calls; one code path, two front doors.
 *
 * Tool descriptions carry the policy (IDEA.md, Decisions): how to structure
 * workflow.js, when to compare, how to read the score vector honestly.
 */

const baseUrl = process.env.OMEGA_SERVER_URL ?? "http://localhost:8000";

async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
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

const server = new McpServer({ name: "omega", version: "0.0.0" });

server.registerTool(
  "create_workflow",
  {
    title: "Create workflow",
    description:
      "Create a new workflow: a git-versioned directory with workflow.js, evals/, knowledge/, artifacts/. " +
      "Scaffolds a working starter workflow.js. Every later write creates a new version (commit).",
    inputSchema: {
      name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).describe("Short slug, e.g. 'answer-support-emails'."),
      title: z.string().optional().describe("Human title."),
      description: z.string().optional().describe("What this workflow is for — one or two sentences."),
    },
  },
  async ({ name, title, description }) => {
    const wf = await api<{ name: string }>("POST", "/workflows", { name, title, description });
    return { content: [{ type: "text", text: `Created workflow "${name}". Scaffolded workflow.js runs one haiku 'hello' span. Next: write the spec to knowledge/, then evals, then edit workflow.js.` }], structuredContent: wf as never };
  },
);

server.registerTool(
  "write_workflow",
  {
    title: "Write workflow.js",
    description:
      "Replace workflow.js (checked for syntax errors first) and commit; the commit sha is the new version. " +
      "Plain ES module: `export default async function ({ input, agent, span, log, readFile, artifactsDir }) { … }`. " +
      "The return value is the run's output — never its score. Gates are if/throw. Concurrency is Promise.all. " +
      "Always set `label` on agent() calls; labels group spend across runs. Write files only under artifactsDir.",
    inputSchema: {
      name: z.string().describe("Workflow name."),
      source: z.string().describe("Full new source of workflow.js."),
      message: z.string().optional().describe("Commit message explaining the change and its hypothesis."),
    },
  },
  async ({ name, source, message }) => {
    const out = await api<{ version: string }>("PUT", `/workflows/${name}/source`, { source, message });
    return { content: [{ type: "text", text: `Committed version ${out.version}.` }], structuredContent: out as never };
  },
);

server.registerTool(
  "write_knowledge",
  {
    title: "Write knowledge file",
    description:
      "Write or replace a file under knowledge/ (spec, rubric, domain notes) and commit. The workflow and its judges read these with readFile('knowledge/<path>').",
    inputSchema: {
      name: z.string().describe("Workflow name."),
      path: z.string().describe("Relative path under knowledge/, e.g. 'spec.md' or 'rubrics/accuracy.md'."),
      content: z.string().describe("Full file content (markdown)."),
      message: z.string().optional().describe("Commit message."),
    },
  },
  async ({ name, path, content, message }) => {
    const out = await api<{ version: string; path: string }>("PUT", `/workflows/${name}/knowledge`, { path, content, message });
    return { content: [{ type: "text", text: `Committed ${out.path} at version ${out.version}.` }], structuredContent: out as never };
  },
);

server.registerTool(
  "write_eval",
  {
    title: "Write eval case",
    description:
      "Add or edit one eval case in evals/ and commit. A case: { name, description?, input, expected?, scorers }. " +
      "Scorers: {type:'exact',path?}, {type:'contains',value,path?,caseSensitive?}, {type:'regex',pattern,flags?,path?}, " +
      "{type:'fields',fields}, {type:'judge',rubric,runtime?,model?} where rubric is a knowledge/ path. " +
      "Each scorer writes its own score tagged by source (deterministic/judge) — none overwrites another. " +
      "Write evals BEFORE optimizing: without them, only cost and duration are comparable.",
    inputSchema: {
      name: z.string().describe("Workflow name."),
      case: z.string().describe("The eval case as a JSON string."),
      message: z.string().optional().describe("Commit message."),
    },
  },
  async ({ name, case: caseJson, message }) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(caseJson);
    } catch (err) {
      throw new Error(`case is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    const out = await api<{ version: string }>("PUT", `/workflows/${name}/evals`, { case: parsed, message });
    return { content: [{ type: "text", text: `Committed eval at version ${out.version}.` }], structuredContent: out as never };
  },
);

server.registerTool(
  "read_workflow",
  {
    title: "Read workflow source",
    description: "Read workflow.js, knowledge files, and eval cases — at the latest version or a given version/sha.",
    inputSchema: {
      name: z.string().describe("Workflow name."),
      version: z.string().optional().describe("Version: 'HEAD', a full sha, a short sha, or a tag/branch. Default HEAD."),
    },
  },
  async ({ name, version }) => {
    const out = await api<Record<string, any>>("GET", `/workflows/${name}/source${version ? `?version=${encodeURIComponent(version)}` : ""}`);
    const files = [...out.knowledge, ...out.evals]
      .map((f: { path: string; content: string }) => `--- ${f.path} ---\n${f.content}`)
      .join("\n\n");
    const text = `--- workflow.js @ ${out.version} ---\n${out.source ?? "(missing)"}\n\n${files}`;
    return { content: [{ type: "text", text }] };
  },
);

server.registerTool(
  "run_workflow",
  {
    title: "Run workflow",
    description:
      "Execute a workflow version and return run ids. Run once (runs:1) to prove it works and see the span tree before " +
      "spending; then runs:N (>=3 for comparisons: runs are not reproducible, only distributions compare). " +
      "Estimate cost from a single run before launching large batches, and say the estimate out loud.",
    inputSchema: {
      name: z.string().describe("Workflow name."),
      input: z.string().optional().describe("Input object as a JSON string — passed to the workflow function."),
      runs: z.number().int().min(1).max(50).optional().describe("Repetitions (default 1). Use >=3 for comparable results."),
      version: z.string().optional().describe("Version to run (default HEAD). Refused if the tree is dirty."),
    },
  },
  async ({ name, input, runs, version }) => {
    let parsed: unknown;
    if (input !== undefined) {
      try {
        parsed = JSON.parse(input);
      } catch {
        throw new Error("input is not valid JSON");
      }
    }
    const out = await api<Record<string, any>>("POST", `/workflows/${name}/runs`, { input: parsed, runs, version });
    const text = `Launched ${out.runIds.length} run(s) at version ${out.version}. Poll with read_run / query_runs.`;
    return { content: [{ type: "text", text }], structuredContent: out as never };
  },
);

server.registerTool(
  "run_evals",
  {
    title: "Run eval suite",
    description:
      "Run every eval case (or a subset) against a version: N runs per case, each scored by all its scorers inside the run. " +
      "Judge calls are spans and count toward the run's cost. Use after any edit, then compare_versions.",
    inputSchema: {
      name: z.string().describe("Workflow name."),
      version: z.string().optional().describe("Version to evaluate (default HEAD)."),
      runs: z.number().int().min(1).max(20).optional().describe("Runs per case (default 1; >=3 for comparisons)."),
      cases: z.array(z.string()).optional().describe("Subset of case names."),
    },
  },
  async (args) => {
    const out = await api<Record<string, any>>("POST", `/workflows/${args.name}/evals/run`, {
      version: args.version,
      runs: args.runs,
      cases: args.cases,
    });
    return { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out as never };
  },
);

server.registerTool(
  "read_run",
  {
    title: "Read one run",
    description:
      "Full record of a run: span tree with per-span cost, duration, model, runtime and status, the run's output and error, " +
      "usage, and scores. Quote the actual error before proposing a fix. Use runs.changed / query_runs first to find ids.",
    inputSchema: { runId: z.string().uuid().describe("Run id.") },
  },
  async ({ runId }) => {
    const out = await api<Record<string, any>>("GET", `/runs/${runId}?compact=1`);
    return { content: [{ type: "text", text: JSON.stringify(out) }] };
  },
);

server.registerTool(
  "query_runs",
  {
    title: "Query runs",
    description: "Filtered run summaries: by workflow, version (prefix ok), status, thread, or since (ISO date).",
    inputSchema: {
      workflow: z.string().optional(),
      version: z.string().optional().describe("Commit sha or short sha prefix."),
      status: z.enum(["queued", "running", "completed", "failed", "aborted"]).optional(),
      threadId: z.string().optional(),
      since: z.string().optional().describe("ISO timestamp."),
      limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
    },
  },
  async (args) => {
    const q = new URLSearchParams(Object.entries(args).filter(([, v]) => v !== undefined) as [string, string][]);
    const runs = await api<unknown[]>("GET", `/runs?${q}`);
    return { content: [{ type: "text", text: JSON.stringify(runs) }] };
  },
);

server.registerTool(
  "compare_versions",
  {
    title: "Compare versions",
    description:
      "Per-version cost, duration, success/pass rate, every score source, and where spend goes (spansByLabel) — plus the deltas " +
      "and honest notes (sample size, missing scores, computed (~) cost, cheaper-but-worse). This is what makes the loop legible; " +
      "run it after every optimization, and report all metrics together, never cost alone.",
    inputSchema: {
      name: z.string().describe("Workflow name."),
      v1: z.string().describe("Older version."),
      v2: z.string().describe("Newer version."),
    },
  },
  async ({ name, v1, v2 }) => {
    const out = await api<Record<string, any>>(
      "GET",
      `/workflows/${name}/compare?v1=${encodeURIComponent(v1)}&v2=${encodeURIComponent(v2)}`,
    );
    return { content: [{ type: "text", text: JSON.stringify(out) }] };
  },
);

server.registerTool(
  "read_diff",
  {
    title: "Read diff",
    description: "git diff between two versions over workflow.js, evals and knowledge. The diff is the optimization's explanation — summarize it in plain words when reporting a change.",
    inputSchema: { name: z.string(), v1: z.string(), v2: z.string() },
  },
  async ({ name, v1, v2 }) => {
    const out = await api<Record<string, any>>(
      "GET",
      `/workflows/${name}/diff?v1=${encodeURIComponent(v1)}&v2=${encodeURIComponent(v2)}`,
    );
    return { content: [{ type: "text", text: out.diff ?? "(no changes)" }] };
  },
);

server.registerTool(
  "read_reviews",
  {
    title: "Read review queue",
    description: "The human review queue and already-submitted scores for a workflow (optionally a version).",
    inputSchema: {
      workflow: z.string().optional(),
      version: z.string().optional(),
      status: z.enum(["pending", "submitted", "skipped"]).optional(),
    },
  },
  async (args) => {
    const q = new URLSearchParams(Object.entries(args).filter(([, v]) => v !== undefined) as [string, string][]);
    const out = await api<{ items: unknown[]; nextCursor: string | null }>("GET", `/reviews?${q}`);
    return { content: [{ type: "text", text: JSON.stringify(out.items ?? []) }] };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error("[omega-mcp] stdio server ready");
