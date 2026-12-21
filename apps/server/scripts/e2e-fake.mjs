/**
 * End-to-end suite on the zero-cost FakeRuntime (milestone "done when" checks
 * for M2–M8). Run against a dev server:  OMEGA_TEST_URL=http://localhost:8000 node scripts/e2e-fake.mjs
 * Uses the web app's socket.io-client via a createRequire bridge.
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { io } = require("socket.io-client");

const BASE = process.env.OMEGA_TEST_URL ?? "http://localhost:8000";
const j = async (method, path, body) => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${JSON.stringify(json)}`);
  return json;
};

function assert(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`ok - ${msg}`);
}

// 1. Create a thread
const thread = await j("POST", "/threads", { title: "e2e fake", runtime: "claude" });
assert(thread.id, "thread created");

// 2. Start a fake turn over the socket and watch events stream in order
const socket = io(BASE, { transports: ["websocket"] });
await new Promise((r) => socket.on("connect", r));

const events = [];
let turnDone;
const done = new Promise((r) => (turnDone = r));
socket.on("run.event", (e) => {
  events.push(e);
  if (e.type === "run.completed" || e.type === "run.failed" || e.type === "run.aborted") turnDone(e);
});

const ack = await new Promise((r) =>
  socket.emit("run.start", { threadId: thread.id, prompt: "Say hello [fake:json]", runtime: "fake" }, r),
);
assert(ack.ok, `turn started: ${ack.runId}`);
await done;

const seqs = events.map((e) => e.seq);
assert(seqs.every((s, i) => i === 0 || s > seqs[i - 1]), "events arrived in monotonic seq order");
const types = events.map((e) => e.type);
assert(types.includes("message.delta") && types.includes("tool.call") && types.includes("tool.result"), "deltas + tool events present");
assert(types.includes("run.usage"), "usage event present");
const usage = events.find((e) => e.type === "run.usage");
assert(usage.costUsd === 0 && usage.costSource === "reported", `usage recorded: in=${usage.inputTokens} out=${usage.outputTokens}`);
assert(events[0].type === "user.message", "prompt echoed as user.message");

// 3. Reconnect replay: join with lastSeq halfway
const replay = await new Promise((r) => socket.emit("join", { runId: ack.runId, lastSeq: 2 }, r));
assert(replay.ok && replay.events.length === events.length - 2, `replay returns missed events (${replay.events.length})`);

// 4. Messages persisted
const detail = await j("GET", `/threads/${thread.id}`);
const roles = detail.messages.map((m) => m.role);
assert(roles.includes("user") && roles.includes("assistant"), "messages persisted");
const asst = detail.messages.find((m) => m.role === "assistant");
assert(Array.isArray(asst.content) && asst.content.some((b) => b.type === "text"), "assistant content blocks persisted");
assert(detail.runs.length === 1 && detail.runs[0].status === "completed", `run summary: ${detail.runs[0].status} cost=${detail.runs[0].costUsd}`);

// 5. Second turn with abort
const ack2 = await new Promise((r) =>
  socket.emit("run.start", { threadId: thread.id, prompt: "[fake:slow] take your time", runtime: "fake" }, r),
);
await new Promise((r) => setTimeout(r, 800));
const abortRes = await new Promise((r) => socket.emit("run.abort", { runId: ack2.runId }, r));
assert(abortRes.ok, "abort accepted");
const aborted = detail2().catch(() => null);
function detail2() { return j("GET", `/threads/${thread.id}`); }
await new Promise((r) => setTimeout(r, 1500));
const d2 = await j("GET", `/threads/${thread.id}`);
assert(d2.runs[1].status === "aborted", `second run aborted (status=${d2.runs[1].status})`);

// 6. Steering on fake runtime
const ack3 = await new Promise((r) =>
  socket.emit("run.start", { threadId: thread.id, prompt: "[fake:slow] hello", runtime: "fake" }, r),
);
await new Promise((r) => setTimeout(r, 500));
const steerRes = await new Promise((r) => socket.emit("run.steer", { runId: ack3.runId, text: "say BANANA" }, r));
assert(steerRes.ok, "steer accepted");
let d3;
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  d3 = await j("GET", `/threads/${thread.id}`);
  if (d3.runs[2].status !== "running" && d3.runs[2].status !== "queued") break;
}
assert(d3.runs[2].status === "completed", `steered run completed (${d3.runs[2].status})`);
const steerMsg = d3.messages.find((m) => m.runId === ack3.runId && m.role === "user" && m.content?.[0]?.text === "say BANANA");
assert(steerMsg, "steer message persisted");

// 7. Workflow: create → single run with fake runtime → spans
const name = `e2e-${Date.now().toString(36)}`;
const wf = await j("POST", "/workflows", { name, title: "E2E workflow" });
assert(wf.name === name && wf.version, `workflow created @${wf.version?.slice(0, 7)}`);

const source = `
export default async function ({ input, agent, span, log }) {
  const spec = await agent("Plan: " + input.q, { runtime: "fake", label: "plan" });
  const [a, b] = await span("critics", () => Promise.all([
    agent("critique A: " + spec.text, { runtime: "fake", label: "critic:a" }),
    agent("critique B: " + spec.text, { runtime: "fake", label: "critic:b" }),
  ]));
  const verdict = await agent("synthesize", { runtime: "fake", label: "synth", format: "json" });
  log("done");
  return { ok: true, spec: spec.text.slice(0, 20), verdict: verdict.json };
}`;
const wrote = await j("PUT", `/workflows/${name}/source`, { source, message: "real workflow" });
assert(wrote.version !== wf.version, `second version committed @${wrote.version.slice(0, 7)}`);

// 7b. On-disk file list + reader (workflows page)
const fileList = await j("GET", `/workflows/${name}/files`);
assert(fileList.files.some((f) => f.path === "workflow.js"), "file list includes workflow.js");
assert(fileList.path.endsWith(`/workflows/${name}`), `workflow lives at $OMEGA_ROOT/workflows (${fileList.path})`);
const fileRead = await j("GET", `/workflows/${name}/file?path=${encodeURIComponent("workflow.js")}`);
assert(fileRead.content.includes("critique A") && fileRead.binary === false, "file reader returns workflow.js content");
const escapeRes = await fetch(`${BASE}/workflows/${name}/file?path=${encodeURIComponent("../escape.txt")}`);
assert(escapeRes.status === 400 || escapeRes.status === 404, "file reader refuses path traversal");

// 7c. A workflow directory created directly on disk (meta-agent bash path) is adopted
const diskName = `disk-${Date.now().toString(36)}`;
const diskDir = `${process.env.HOME}/Omega/workflows/${diskName}`;
const fs7 = await import("node:fs");
fs7.mkdirSync(diskDir, { recursive: true });
fs7.writeFileSync(`${diskDir}/workflow.js`, `export default async function () { return { disk: true }; }\n`);
const { execSync: execSyncEarly } = await import("node:child_process");
execSyncEarly("git init -q -b main && git add -A && git -c user.name=Omega -c user.email=omega@localhost commit -q -m init", { cwd: diskDir });
const allWf = await j("GET", "/workflows");
assert(allWf.items.some((w) => w.name === diskName), "disk-only workflow appears in GET /workflows");
const diskDetail = await j("GET", `/workflows/${diskName}`);
assert(diskDetail.version && diskDetail.source.includes("disk: true"), "disk-only workflow is registered and readable");

const runOut = await j("POST", `/workflows/${name}/runs`, { input: { q: "hello" }, runs: 2 });
assert(runOut.runIds.length === 2, "two runs launched");

// watch one run
const wfEvents = [];
let wfDone;
const wfPromise = new Promise((r) => (wfDone = r));
socket.on("run.event", (e) => { if (e.runId === runOut.runIds[0]) { wfEvents.push(e); if (e.type === "run.completed") wfDone(); } });
socket.emit("join", { runId: runOut.runIds[0], lastSeq: 0 }, () => {});
await Promise.race([wfPromise, new Promise((r) => setTimeout(r, 30_000))]);
assert(wfEvents.some((e) => e.type === "span.started" && e.callId), "span.started events with call_id");
assert(wfEvents.some((e) => e.type === "span.ended" && e.callId), "span.ended events with call_id");
assert(wfEvents.some((e) => e.type === "log"), "log event present");

await new Promise((r) => setTimeout(r, 5_000));
const runDetail = await j("GET", `/runs/${runOut.runIds[0]}?compact=1`);
assert(runDetail.spans.length === 3, `span tree has 3 roots (${runDetail.spans.length})`);
const critics = runDetail.spans.find((s) => s.label === "critics");
assert(critics && critics.children.length === 2, "critics group has 2 children (parentCallId attribution)");
assert(runDetail.run.status === "completed", `workflow run completed (${runDetail.run.status})`);
assert(runDetail.run.result && runDetail.run.result.ok === true, "return value persisted as result");

// 8. Dirty-tree refusal
const fs = await import("node:fs");
fs.writeFileSync(`${process.env.HOME}/Omega/workflows/${name}/workflow.js`, source + "\n// dirty");
const dirtyRes = await fetch(`${BASE}/workflows/${name}/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
assert(dirtyRes.status === 409, "dirty tree refused with 409");
// restore via git: a write tool would (correctly) refuse over a dirty tree
const { execSync } = await import("node:child_process");
execSync("git checkout -- workflow.js", { cwd: `${process.env.HOME}/Omega/workflows/${name}` });

// 9. Evals: write case + rubric, run_evals
await j("PUT", `/workflows/${name}/knowledge`, { path: "rubric.md", content: "The reply must mention the plan and be concise." });
await j("PUT", `/workflows/${name}/evals`, {
  case: {
    name: "basic",
    input: { q: "hello world" },
    expected: { ok: true },
    scorers: [
      { type: "fields", fields: ["ok"] },
      { type: "contains", value: "Fake reply" },
      { type: "judge", rubric: "knowledge/rubric.md", runtime: "fake", name: "concise-judge" },
    ],
  },
});
const evalsOut = await j("POST", `/workflows/${name}/evals/run`, { runs: 2 });
assert(evalsOut.cases.length === 1 && evalsOut.cases[0].runIds.length === 2, "eval runs launched");

// poll for eval runs to finish and score
let scored = null;
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  scored = await j("GET", `/runs/${evalsOut.cases[0].runIds[0]}`);
  if (scored.run.status !== "queued" && scored.run.status !== "running") break;
}
assert(scored.run.status === "completed", `eval run completed (${scored.run.status})`);
const sources = scored.scores.map((s) => s.source);
assert(sources.includes("deterministic") && sources.includes("judge"), `score vector written: ${sources.join(",")}`);
assert(scored.review && scored.review.status === "pending", "review queued for eval run");

// 10. compare_versions — eval runs execute at HEAD, so compare HEAD against the first source edit
const cmp = await j("GET", `/workflows/${name}/compare?v1=${wrote.version}&v2=${evalsOut.version}`);
assert(cmp.v2.runs >= 2, `v2 has ${cmp.v2.runs} runs`);
assert(cmp.v2.spansByLabel.length >= 3, `spansByLabel populated (${cmp.v2.spansByLabel.map((s) => s.label).join(", ")})`);
assert("deterministic" in cmp.v2.scores, "deterministic score stat present");

// 11. Human score via REST + review queue
await j("POST", `/runs/${evalsOut.cases[0].runIds[0]}/scores`, { source: "human", score: 1, note: "looks good" });
const reviews = await j("GET", `/reviews?workflow=${name}&status=submitted`);
assert(reviews.items.length === 1, "review submitted after human score");

// 12. Diff
const diff = await j("GET", `/workflows/${name}/diff?v1=${wf.version}&v2=${wrote.version}`);
assert(diff.diff.includes("critique A"), "diff shows the source change");

// 13. Settings: harness iteration limit is editable at runtime
const beforeSettings = await j("GET", "/settings");
assert(typeof beforeSettings.gpt.maxIterations === "number", `settings exposes gpt.maxIterations (${beforeSettings.gpt.maxIterations})`);
const patched = await j("PATCH", "/settings", { gpt: { maxIterations: 17 } });
assert(patched.gpt.maxIterations === 17, "PATCH /settings updates the harness iteration limit");
const refetched = await j("GET", "/settings");
assert(refetched.gpt.maxIterations === 17, "updated iteration limit persists");
await j("PATCH", "/settings", { gpt: { maxIterations: beforeSettings.gpt.maxIterations } });
const badPatch = await fetch(`${BASE}/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ gpt: { maxIterations: 0 } }) });
assert(badPatch.status === 400, "PATCH /settings rejects an invalid iteration limit");

// 14. Git view of a thread's home directory (read-only)
const { mkdtempSync, writeFileSync, mkdirSync } = await import("node:fs");
const { execFileSync } = await import("node:child_process");
const os = await import("node:os");
const path = await import("node:path");
const repoDir = mkdtempSync(path.join(os.tmpdir(), "omega-git-"));
const g = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd: repoDir });
g("init", "-q", "-b", "main");
writeFileSync(path.join(repoDir, "a.txt"), "one\n");
g("add", "-A");
g("commit", "-q", "-m", "init");
writeFileSync(path.join(repoDir, "a.txt"), "one\ntwo\n");
writeFileSync(path.join(repoDir, "b.txt"), "staged\n");
g("add", "b.txt");
mkdirSync(path.join(repoDir, "sub"));
writeFileSync(path.join(repoDir, "sub", "new file.txt"), "untracked\n");

const gitThread = await j("POST", "/threads", { title: "e2e git", runtime: "claude", workspaceDir: repoDir });
const gs = await j("GET", `/threads/${gitThread.id}/git`);
assert(gs.isRepo === true && gs.branch === "main" && gs.head, `git status detects repo (${gs.branch} ${gs.head?.slice(0, 7)})`);
const fileByPath = Object.fromEntries(gs.files.map((f) => [f.path, f]));
assert(fileByPath["a.txt"]?.status === "modified" && fileByPath["a.txt"].staged === false, "unstaged modification listed");
assert(fileByPath["b.txt"]?.status === "added" && fileByPath["b.txt"].staged === true, "staged addition listed");
assert(fileByPath["sub/new file.txt"]?.status === "untracked", "untracked file with spaces listed");
const unstagedDiff = await j("GET", `/threads/${gitThread.id}/git/diff?path=${encodeURIComponent("a.txt")}`);
assert(unstagedDiff.diff.includes("+two"), "working-tree diff shows the change");
const stagedDiff = await j("GET", `/threads/${gitThread.id}/git/diff?staged=1&path=b.txt`);
assert(stagedDiff.diff.includes("+staged"), "staged diff shows the addition");
const cleanBefore = execFileSync("git", ["status", "--porcelain"], { cwd: repoDir, encoding: "utf8" });
assert(cleanBefore.includes("a.txt") && cleanBefore.includes("b.txt"), "git endpoints are read-only (status unchanged)");
const noRepoThread = await j("POST", "/threads", { title: "e2e nongit", runtime: "claude" });
const gs2 = await j("GET", `/threads/${noRepoThread.id}/git`);
assert(gs2.isRepo === false && gs2.files.length === 0, "default workspace is reported as not a git repo");
const missing = await fetch(`${BASE}/threads/00000000-0000-0000-0000-000000000000/git`);
assert(missing.status === 404, "git status 404s for an unknown thread");

console.log("\nALL E2E CHECKS PASSED");
socket.disconnect();
process.exit(0);
