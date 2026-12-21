# Omega

Meta agent for orchestration, observation, and optimization of AI usage.

**One-liner:** Omega turns a described task into a JavaScript workflow of agent calls, runs it, reads the traces and costs, and rewrites the workflow to make it better.

The platform substrate (runs, events, sockets, cost tracking) is specced in [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md). This doc adds the layer above it: the meta-agent and the workflows it builds. Where the two disagree, this doc wins for the meta-agent layer and SYSTEM_DESIGN wins for the substrate.

## System components

| Component | Job | Novel? |
|---|---|---|
| **Platform** | Spawn the user's agent CLIs, persist every run's events, expose tokens / cost / status | No — commodity |
| **Meta-agent** | Chat → spec → write and edit workflow code → read run traces → optimize | Yes, only if it closes the loop |
| **Workflows** | `$OMEGA_ROOT/workflows/<name>/` — `workflow.js` plus knowledge and artifacts, plain files on disk | Format, not feature |

Omega implements exactly **one** agent harness: a minimal GPT tool-calling loop for the meta-agent (`apps/server/src/harness/`, SYSTEM_DESIGN §5). It exists because the meta-agent needs Omega's tools and prompt without an MCP server or a CLI in the middle; it is not a general agent framework and does not reopen the Agent SDK decision. Workflow `agent()` calls still run on the installed CLIs, which own their own loops.

## The loop

1. **Spec** — user describes a use case; the meta-agent chats until the task, inputs, outputs, and success criteria are pinned down.
2. **Build** — meta-agent writes `workflow.js`.
3. **Run** — alongside the user, then the eval suite scores them; every run is a first-class record of spans, cost, output, and scores.
4. **Optimize** — meta-agent reads runs across versions, identifies what's slow, expensive, or scoring low, edits the workflow, reruns, compares.
5. **Answer** — the meta-agent is also the top-level entry point for questions about your agent operations: query runs, compare versions, explain a failure.

Steps 1–2 are prompting and step 3 is plumbing. **The product is 3 → 4.** If the workflow doesn't measurably improve because the agent read its own traces, this is just another agent chat UI.

## Workflows

A workflow is a directory, not a config file (under `$OMEGA_ROOT/workflows/`, see SYSTEM_DESIGN §3):

```
workflows/<name>/
  .git/            # each workflow is its own git repo
  workflow.js      # the whole workflow, plain JavaScript
  evals/           # cases and scorers (see Fitness)
  knowledge/       # specs, rubrics, domain notes the script or agent reads
  artifacts/       # outputs written by runs
```

### Versioning

**The workflow directory is a git repo, and git is the version store.** No bespoke version table, no content-addressing to invent.

- **`workflow_version` is a commit sha.** Every run records the sha it executed against.
- **Every write commits.** The write tools commit immediately, so the working tree is always clean and every edit is a version — the meta-agent cannot forget to commit. A run against a dirty tree is refused rather than silently recorded against the wrong sha.
- **Diffs in the UI are `git diff <v1> <v2>`** — source, evals, and knowledge in one view. This is the artifact the human actually reviews, and it's why versioning is worth building early: the diff *is* the optimization's explanation.
- **Evals and knowledge are versioned with the source**, so a changed rubric bumps the version and old scores never get compared against new criteria. `artifacts/` is gitignored — outputs, not source.
- Per-workflow repos rather than one repo over `.omega/` — a workflow stays portable and shareable as a unit. Revisit if cross-workflow history turns out to matter.

### Trust model

No sandbox. Omega is a local, self-hosted tool, and `workflow.js` runs with the same trust as the agent CLIs it spawns — the user installed those and pointed them at their filesystem already. The per-call `tools` option is a capability choice for the workflow author, not a security boundary.

`workflow.js` is imperative JS that calls an SDK. There is no declared graph, no node table, no DSL — control flow, loops, gates, and concurrency are the language's:

```js
const spec = await agent("read docs/IDEA.md and list the risks", { model: "haiku" });
const [a, b] = await Promise.all([
  agent(`critique from the perf angle: ${spec}`, { model: "opus" }),
  agent(`critique from the cost angle: ${spec}`, { model: "sonnet" }),
]);
const verdict = await agent(`synthesize:\n${a}\n${b}`, { format: "json" });
if (!verdict.go) throw new Error(verdict.reason);
return { verdict };
```

- **Gate checks are just `if` / `throw`** — no separate primitive.
- **The return value is the run's output** — never its score. Scoring is the eval suite's job (see Fitness).
- **Concurrency is `Promise.all`**, subject to the global run cap.

### SDK surface

`agent()` is the only required primitive:

```ts
agent(prompt: string, opts?: {
  runtime?: "claude" | "codex";  // default claude
  model?: string;
  format?: "text" | "json" | "bool";
  tools?: string[];          // claude allowlist / codex sandbox switch, default none
  cwd?: string;              // default: the run's own workDir (artifacts/<runId>/work)
  effort?: string;           // reasoning effort, passed to the CLI
  timeoutMs?: number;
  label?: string;            // human-readable, shown in the trace
}): Promise<AgentResult>      // { text, json?, spanId, costUsd, durationMs }
```

`log()` for trace notes. Anything else the workflow needs, it writes itself.

### Runtimes

The PoC supports both frontier lab CLIs — `claude -p` and `codex exec` — behind the `AgentRuntime` adapter from SYSTEM_DESIGN §4. `runtime` is per call, so one workflow can route by role: a cheap classifier on haiku, a hard synthesis on opus, a second opinion from codex. A third runtime, `gpt`, is the in-process harness that runs the meta-agent; from `agent()` it is only a plain model call without tools, so workflows use `claude` or `codex`; it reports tokens only (cost `~`).

| | `claude` | `codex` |
|---|---|---|
| Cost | `reported` | `computed` from pricing table (`~`) |
| Steering | yes | no — abort only |
| Resume | yes | yes |
| Tools | `--allowedTools` allowlist | `--sandbox` level |

Two consequences for the span model:

- **Cost is not comparable across runtimes without the `cost_source` tag.** Claude's dollars are measured, codex's are derived. Spans carry `costSource` and the UI keeps the `~`.
- **Cross-runtime comparison is a first-class operation**, not an afterthought: same workflow, same evals, `runtime` swapped, then `compare_versions` on cost *and* every score source. That is the most interesting thing a two-lab PoC can show, and it's cheap once spans exist.

Precondition: the local `codex` install is currently broken (SYSTEM_DESIGN §4, note of 2026-12-15). Reinstall before the codex leg; the probe reports `available: false` and degrades to claude-only until then.

### Spans

Every `agent()` call emits one **span**:

```
{ callId, parentCallId, label, runtime, model, input, output,
  inputTokens, outputTokens, cacheReadTokens, costUsd, costSource,
  durationMs, status, error? }
```

- Spans append to `run_events`, reusing the substrate's existing append-only event log.
- `parentCallId` comes from `AsyncLocalStorage`, so nested and concurrent calls attribute correctly **without the workflow declaring anything**.
- **A workflow is a script plus its span log.** That's the entire execution model.
- **Runtime is part of the source** — it's an argument to `agent()`. Swapping labs is therefore a version bump, and a cross-lab comparison is just `compare_versions`.

Why spans rather than a node model: cost attribution becomes per-call, which is strictly more useful for optimization. "This `Promise.all` of three opus critics is 70% of spend" is answerable; a node graph wouldn't say that. Schema impact is confined to `runs.workflow_id` / `runs.workflow_version`, span columns on `run_events`, and a `scores` table (SYSTEM_DESIGN §10).

**Runs are not reproducible** — LLM calls plus arbitrary JS. Optimization therefore compares *distributions* across N runs per version, never a single run against a single run.

## Meta-agent tool surface

This list *is* the PoC:

| Tool | Purpose |
|---|---|
| `create_workflow(name)` | Scaffold the directory |
| `write_workflow(name, source)` | Write or replace `workflow.js` |
| `read_workflow(name, version?)` | Read source and knowledge files |
| `write_file(name, path, content)` | Write specs, rubrics, prompts, lib helpers, scripts, data |
| `run_workflow(name, input, { runs? })` | Execute, return run ids |
| `read_run(runId)` | Full span tree, outputs, cost, status, scores |
| `query_runs({ workflow, version, since, status })` | Filtered run summaries |
| `compare_versions(name, v1, v2)` | Per-version cost, duration, pass rate, and every score source |
| `read_diff(name, v1, v2)` | `git diff` between two versions — the artifact the human reviews |
| `write_eval(name, case)` | Add or edit an eval case and its scorers |
| `run_evals(name, version)` | Execute the eval suite over N runs, score, and persist |
| `read_reviews({ workflow, version })` | Human review queue and submitted scores |
| `score_run(runId, source, score, note?)` | Record a human score |
| `bash(command)` | Shell at `$OMEGA_ROOT` / a workflow dir; can modify files |
| `read_file(path, offset?, limit?)` | Read any file under `$OMEGA_ROOT` with line offsets |
| `write_file(path, content)` | Write any file under `$OMEGA_ROOT` |
| `edit_file(path, old/new)` | Edit a file under `$OMEGA_ROOT` (string or line-range) |

The meta-agent edits workflow files directly on disk with bash and the file tools (confined to `$OMEGA_ROOT`, auto-committing workflow repos); the workflows page shows the same files on disk with a file list and reader.

`compare_versions` is what makes the loop legible; without it the optimizer is guessing.

## Fitness

"Optimize" needs a score or it's vibes. Scores come from three independent sources, all recorded per run and never overwritten by each other:

| Source | What it measures | Who scores | Determinism |
|---|---|---|---|
| **Deterministic evals** | Expected output — exact, structural, or field-level match against a golden case | Code | Deterministic |
| **Subjective evals** | Quality against a rubric | Human review, LLM-as-judge, or both — each adds its own score | Non-deterministic |
| **Span / run tracking** | Cost, duration, status | Instrumentation | Measured |

- **Evals are declared, not returned.** The workflow's return value is its *output*; scoring lives in `evals/` so the same suite scores every version. A workflow that scored itself would be marking its own homework, and the score would change when the workflow changed — destroying comparability across versions.
- **Each scorer writes its own score, tagged by source** (`deterministic`, `judge`, `human`). Two subjective sources on the same run produce two scores; neither overwrites the other.
- **Human review is async.** A completed run can have a `pending` review state while everything else proceeds. Reviews are queued per version so the reviewer chooses how much to look at, rather than the system deciding for them.
- **LLM-as-judge is an `agent()` call with a rubric** from `knowledge/`, run by `run_evals` — so judge cost is itself a span and appears in the run's cost like any other call.
- **Per span:** cost, duration, status. **Per run:** status plus a score vector. **Per version:** mean and spread of each source over N runs.

**Scores are a vector, not a scalar.** Collapsing them is the agent's judgement call, made in conversation and explained in the diff — not a configured weight. The UI always shows the vector, so a version that got cheaper by getting worse at both eval sources cannot be presented as an improvement.

A workflow with no evals is optimizable on cost and duration only. Say so in the UI rather than implying a quality judgement.

## Vocabulary

One term per level, used everywhere:

| Term | Meaning |
|---|---|
| **workflow** | A named directory containing `workflow.js`, `evals/`, and knowledge |
| **version** | An immutable snapshot of a workflow's source and evals |
| **run** | One execution of a workflow version |
| **span** | One `agent()` call inside a run |
| **eval case** | An input plus expected output and one or more scorers |
| **score** | One source's judgement of a run — `deterministic`, `judge`, or `human` |
| **review** | A human's judgement of a run: pending or submitted, with a triage verdict, written summary, and span-anchored **comments** |
| **session** | The underlying CLI session for a span (resume cache, not the record) |

Avoid: node, graph, step, task, job, thread (reserved for the substrate's chat surface).

## PoC scope

Both frontier lab CLIs (`claude`, `codex`), one workflow template, one full optimization cycle. Cut: opencode/pi/hermes, settings UI, auth, deploy, artifact management.

Demo, three minutes:

1. Describe a task; meta-agent writes `workflow.js`.
2. Single run — show the span tree with per-call cost and runtime.
3. "Too expensive / too slow."
4. Meta-agent edits the workflow, reruns.
5. `compare_versions` shows the delta — and the same workflow rerun on the other lab.

If the delta isn't visible on screen, the idea didn't land.

## Decisions

- **No sandbox.** Local, self-hosted, same trust as the agent CLIs. See Trust model.
- **Git is the version store**, per workflow repo; commit sha is the version. See Versioning.
- **No tunables in code.** Runs per version, edit granularity, how scores are combined, how much gets reviewed — all of these are choices made by the human and the agent in conversation, not configuration. `run_workflow` takes `runs: n` as an argument; the meta-agent decides `n`. There are no weights to configure because the agent reads the score vector and reasons about it.
- **The guardrail against metric-gaming is the diff plus the human**, not a config check: every optimization is a reviewable commit, and a version that improved the numbers without improving the output is visible as a diff someone can reject.

The consequence of the last two: **the meta-agent's prompt and tool descriptions carry the policy.** Anything that would otherwise be a config file is instead something the agent must be told how to do well — which makes the meta-agent prompt part of the PoC deliverable, not an afterthought.
