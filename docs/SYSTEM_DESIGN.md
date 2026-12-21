# Omega — System Design

A local-first full-stack tool for running async AI agents: Next.js frontend, Node backend, Postgres in Docker. Agents are driven by the agent CLIs the user already has installed — Omega is the substrate and session layer, and hosts a meta-agent that builds and optimizes workflows on top of it.

This document is the working spec for the substrate; update it as decisions change. The meta-agent and workflow layer is specced in [IDEA.md](IDEA.md). Where the two disagree, IDEA.md wins for the meta-agent layer and this doc wins for the substrate.

## 1. Scope & constraints

- **Local tool.** Single user, no auth, no tenancy, no deploy surface. Runs on the developer's machine.
- **Postgres in Docker** is the only containerized service. Apps run on the host for HMR.
- **No ORM, no queue, no Redis.** Raw SQL via the `postgres` driver; runs execute as detached async functions in the server process.
- **Realtime via Socket.IO** — bidirectional channel for abort, steering, and other mid-run interactions.
- **Agent runtimes = the user's installed CLIs** (`claude -p`, `codex exec`), spawned as child processes, **plus a built-in GPT harness** (`gpt`) that runs a tool-calling loop in-process. For the CLIs Omega stores no model credentials; auth comes from each CLI's own login. The harness uses the codex CLI's ChatGPT login (`~/.codex/auth.json`, refreshed and written back) or `OPENAI_API_KEY` (§5).
- **Omega implements exactly one harness: the GPT loop for the meta-agent.** The agent loop, tool dispatch, and iteration cap (40 model calls) live in `apps/server/src/harness/`. It is deliberately minimal — no MCP server, no provider SDK, no Agent SDK. The CLI-driven runtimes still own their own loops; nothing here reimplements them.
- **Two kinds of work: threads and workflow runs.** Both are `runs`; see §2.
- **Session history is first-class.** Every run's transcript is persisted in Postgres and is the record of truth. For a workflow run the record of truth is its events **plus its spans plus the git sha it executed** — the CLI's own session is a resume cache, never the archive.
- **Usage & cost tracking.** Every run records token usage and, where the runtime reports it, cost. Coverage is graded per runtime (§5); unreported values are shown as unknown, never estimated silently.
- **No sandbox.** Local, self-hosted, single user: `workflow.js` runs with the same trust as the CLIs it spawns.

## 2. Threads, workflows, runs, spans

One run model, two producers.

| Term | Meaning |
|---|---|
| **thread** | A human↔CLI conversation. Each turn is a run. |
| **workflow** | A directory that is its own git repo: `workflow.js`, `evals/`, `knowledge/`, `artifacts/` |
| **version** | A commit sha in that repo |
| **run** | One execution — of a thread turn, or of a workflow version |
| **span** | One `agent()` call inside a workflow run |
| **session** | The CLI session behind a span or turn (resume cache, not the record) |

Four distinctions the rest of this document depends on.

**Runs are unified; history is not.** `runs` serves both kinds: `thread_id` is nullable, and workflow runs carry `workflow_id` + `workflow_version`. Thread turns additionally write `messages`. Workflow runs do not — their output lives in the run and its spans, and their source of truth is a commit.

**`run_events` carries span columns.** Spans append to `run_events` — same writer, same monotonic `seq`, same replay path — but with **indexed structured columns**: `call_id`, `parent_call_id`, `runtime`, `model`, `cost_usd`, `cost_source`, `duration_ms`, `status`. Without them, "this `Promise.all` of three opus critics is 70% of spend" is a jsonb extraction over an append-only log. One table, one writer, no second source of truth.

**`tool.call` ≠ span.** From the meta-agent's view, `agent()` is a single tool call. From the substrate's view it is one span emitting many events. The trace view groups by `call_id`, or it double-counts.

**Steering is a thread affordance.** Workflow runs are **abort-only**: the script is in control, so mid-run input has no defined recipient. `run.steer` is rejected for workflow runs regardless of the runtime's capability.

## 3. Monorepo layout

```
omega/
├─ apps/
│  ├─ web/        Next.js (App Router) :3000 — UI, socket client
│  ├─ server/     Hono + Socket.IO :8000 — REST, run lifecycle, adapters,
│  │              workflow runner, git service, harness/ (GPT agent loop)
│  └─ mcp/        Legacy stdio MCP server (claude meta-agent path; not used by the gpt harness)
├─ packages/
│  ├─ contracts/  Zod schemas + inferred types shared by web and server
│  ├─ db/         schema.sql, migrations/, query helpers, migration runner
│  └─ workflow/   agent() SDK, span instrumentation, eval runner, git helpers
├─ docs/
└─ docker-compose.yml   postgres only
```

- pnpm workspaces; one `tsconfig.base.json`, each package extends it. Packages export TS source and are imported by package name — no build step before dev (§14.5).
- Dev: `pnpm dev` runs web + server concurrently (tsx watch on server).

Runtime data lives outside the repo under `OMEGA_ROOT` (default `~/Omega`), so a child `claude` never inherits Omega's own `CLAUDE.md`:

```
~/Omega/
├─ workspace/                           # shared cwd for chat threads
├─ workflows/<name>/                    # one git repo per workflow (plain files on disk)
├─ .omega/snapshots/                    # materialized older versions for runs
└─ (per-workflow) artifacts/<run-id>/   # gitignored run outputs
```

## 4. Stack

| Layer | Choice |
|---|---|
| Runtime | Node 22, TypeScript. `tsx` for dev, `tsc` for build. |
| HTTP | Hono on `@hono/node-server` |
| Realtime | Socket.IO server (same `http.Server` as Hono) + `socket.io-client` in web |
| DB access | `postgres` (porsager) — tagged-template queries, parameterized by construction |
| Migrations | Plain `.sql` files + small runner (applies in filename order, tracks in `schema_migrations`) |
| Validation | Zod (`packages/contracts`) — HTTP bodies, socket payloads, eval files |
| Agent runtimes | `claude -p` and `codex exec` spawned via `child_process`; `gpt` harness in-process (`apps/server/src/harness`) |
| Workflow execution | `packages/workflow` — `AsyncLocalStorage` span context, semaphore, dynamic `import()` of `workflow.js` |
| Version control | system `git` via `execFile` — no library |
| Meta-agent tools | Native function tools in the harness (`harness/tools.ts`), executed over REST; `apps/mcp` is the legacy stdio path |
| Logging | pino |

Rejected: Fastify (extra abstraction over the http server Socket.IO needs), Drizzle/Prisma (raw SQL is fine at this scale), BullMQ/Redis (no queue — runs are in-process), Better Auth (local, single user), SSE (one-way only), provider SDKs / Claude Agent SDK (we call the installed CLIs instead of embedding a harness), isomorphic-git (shelling out to real git is simpler and matches what the user will diff by hand).

## 5. Agent runtime adapters

The adapter seam. Everything downstream (run lifecycle, sockets, UI, spans) sees one normalized event stream; the CLI behind it is swappable.

```ts
export interface AgentRuntime {
  readonly id: "claude" | "codex" | "gpt";
  probe(): Promise<RuntimeInfo>;          // { available, version, error? }
  start(run: RunSpec): AsyncIterable<RunEvent>;
  abort(runId: string): Promise<void>;
  readonly capabilities: {
    steering: boolean;                    // mid-run input (threads only, §2)
    resume: boolean;                      // continue a CLI session
    usageReporting: "tokens+cost" | "tokens-only" | "none";
  };
}
```

`RunEvent` — normalized union:

- `run.started` `{ sessionId }`
- `message.delta` `{ text }`
- `thinking.summary` `{ text }`
- `tool.call` `{ tool, input }`
- `tool.result` `{ tool, output, isError }`
- `run.usage` `{ model, inputTokens, outputTokens, cacheReadTokens?, cacheCreationTokens?, costUsd?, costSource }`
- `run.completed` `{ result }`
- `run.failed` `{ error }`

`costSource` ∈ `reported | computed` — `reported` when the CLI states the dollar amount, `computed` when Omega derived it from tokens × pricing (§9), so the UI can distinguish measured from derived spend.

**Every event emitted inside a workflow run carries `callId` and `parentCallId`** (§2). Thread turns carry neither.

### Usage sources per runtime

| Runtime | Tokens | Cost | Source |
|---|---|---|---|
| `claude` | per-message `usage`, incl. cache read/creation tokens | `total_cost_usd` on the final `result` event → `reported` | stream |
| `codex` | `turn.completed.usage` (input incl. cached / cached / output / reasoning) | none → `computed` from pricing table (unknown if the model is unpriced) | stream |
| `gpt` (harness) | per-response `usage`, incl. `input_tokens_details.cached_tokens`, summed over the loop | none → `computed` from pricing table (unknown if the model is unpriced) | stream |
| `FakeRuntime` | canned | canned | test fixture |
| others (opencode, pi, hermes) | determine at adapter time; default `none` | — | — |

- **Both labs are PoC-critical** (IDEA.md, PoC scope). The table above is load-bearing, not aspirational: a workflow can route per call, so a single run mixes `reported` and `computed` dollars and its `cost_source` is `mixed` (§9).
- **Cache tokens are tracked separately.** Agentic workloads are dominated by cache reads; pricing them as regular input is wrong by an order of magnitude. Adapters must map cache fields or report them absent.
- **`model` is recorded per run and per span** — a thread can switch models, a workflow can route by role, and computed cost depends on it.
- **`none` runtimes** record no usage; UI shows "unknown". No tokenizer-based estimates — fake precision is worse than a blank.

### Claude adapter (`claude -p`)

Verified against `claude --version 2.1.347`.

```
claude -p "<prompt>" \
  --output-format stream-json --include-partial-messages --verbose \
  --session-id <uuid> \
  --model claude-opus-5-5 \
  --permission-mode acceptEdits \
  --allowedTools "Read,Write,Edit,Bash,Glob,Grep,WebSearch,WebFetch"
```

- `--verbose` is required alongside `stream-json` in print mode.
- `--include-partial-messages` yields incremental chunks → `message.delta`.
- `--session-id` is **our** UUID, so session identity is known before the process starts. Continuation: `--resume <session-id>`.
- `--input-format stream-json` alongside `--output-format stream-json` makes the run bidirectional over stdin → **steering is possible** for this adapter (`capabilities.steering = true`).
- **Print mode cannot answer permission prompts.** Tools not covered by `--allowedTools` are denied (or the run stalls). The allowlist is part of the runtime config, editable in the UI later.
- For the meta-agent, the same invocation additionally gets `--mcp-config` pointing at `apps/mcp`, and an allowlist covering Omega's tools.

### Codex adapter (`codex exec`)

```
codex exec --json --skip-git-repo-check \
  --cd <workspace-dir>          # also -C
  --sandbox workspace-write     # -s; read-only when the span allows no tools
  --model <model>
  "<prompt>"
```

Verified against codex-cli 0.177.4 (captured 2026-12-15):

- `--json` emits newline-delimited ThreadEvents: `thread.started {thread_id}`, `item.started`/`item.completed {item}`, `turn.completed {usage}`. Items: `agent_message` (with `phase: "commentary" | "final_answer"`), `command_execution {command, aggregated_output, exit_code, status}` (plus `file_change`, `mcp_tool_call`, `web_search`, `error` handled defensively).
- Commentary messages map to `thinking.summary`; the `final_answer` maps to `message.delta` and the result.
- `usage`: `input_tokens` **includes** `cached_input_tokens`; the adapter subtracts. `cache_write_input_tokens` → cache creation. No cost is reported — computed from `model_pricing` (`costSource: computed`); a model with no pricing row shows cost as unknown, never estimated.
- `codex exec` is non-interactive by design: approval requests are rejected immediately (no `-a` flag exists anymore). `--dangerously-bypass-approvals-and-sandbox` is explicitly out.
- The model is not in the event stream; the adapter falls back to `~/.codex/config.toml`'s `model`.
- Continuation: `codex exec resume <session-id> "<prompt>"`.
- **No mid-run input** → `capabilities.steering = false`. Abort only.

### GPT harness (`gpt`)

The meta-agent's runtime (M9): a minimal agent loop in `apps/server/src/harness/`, no CLI and no MCP. Verified end to end 2026-12-15 against a ChatGPT account.

- **Loop.** Send the conversation + native function tools to a Responses API endpoint, stream `message.delta` from `response.output_text.delta`, append the model's output items, execute every `function_call` (emitting `tool.call` / `tool.result`), append `function_call_output`, repeat. No tool calls → `run.completed` with the final text.
- **Iteration cap.** 40 model calls per turn by default (`OMEGA_HARNESS_MAX_ITERATIONS` is the env fallback); editable at runtime in Settings (`PATCH /settings`, stored in `app_settings`). Hitting it fails the run with an explicit "iteration limit reached" error rather than silently truncating.
- **Auth.** `OMEGA_GPT_AUTH=auto` (default) prefers `OPENAI_API_KEY` (public `api.openai.com/v1/responses`); otherwise it reuses the codex CLI's ChatGPT OAuth tokens from `~/.codex/auth.json` and calls the ChatGPT backend (`chatgpt.com/backend-api/codex/responses`). Expired access tokens are refreshed via `auth.openai.com/oauth/token` and written back so the codex login keeps working.
- **Model.** `OMEGA_GPT_MODEL` when set; otherwise the codex CLI's configured model for a ChatGPT account (the ChatGPT catalog rejects API-only ids) or `gpt-5.1` for an API key.
- **Tools.** The 16 meta-agent tools (§7) are native function definitions executed over the same REST API the UI uses, plus direct file/bash tools confined to `$OMEGA_ROOT` (`read_file` with offset/limit, `write_file`, `edit_file` with string or line-range offsets, and `bash` that can modify files and auto-commit workflow repos). `apps/mcp` is retained as the legacy `claude` meta-agent path.
- **No session.** `capabilities.resume = false`; the thread executor replays persisted `messages` into the request each turn. Tool calls in prior turns are flattened to text. Steering appends the user's message at the next iteration.
- **Usage.** Tokens are summed across the loop and emitted as cumulative `run.usage` snapshots; cost is `computed` from `model_pricing` or unknown. ChatGPT-plan runs have no per-token bill — the computed number is an API-equivalent estimate, shown with `~`.

### Runtime probe

At boot and on demand, verify each runtime with an actual invocation, not just `PATH` presence:

```ts
spawn(cmd, ["--version"])   // must exit 0
```

Result feeds `/health` and the UI runtime picker. A broken or logged-out CLI surfaces as `available: false`, and the UI degrades to the available runtimes rather than crash. **Note (2026-12-15, resolved same day):** the local codex install was broken (vendored `codex-darwin-arm64` binary missing at 0.120.0); `npm install -g @openai/codex` fixed it — now codex-cli 0.177.4, probe green, adapter verified end to end.

### Workspace directories

Three paths, three jobs:

| Path | Purpose |
|---|---|
| `~/Omega/workspace/` | Shared cwd for every chat thread without a picked folder. Created on demand. |
| `~/Omega/workflows/<name>/` | The workflow repo: source, evals, knowledge. Git-versioned, plain files on disk. |
| `~/Omega/workflows/<name>/artifacts/<run-id>/` | That run's outputs. Gitignored, so concurrent runs never collide and never dirty the tree. |

Workflows are discovered from disk: a directory created directly under `workflows/` (e.g. by the meta-agent via bash) is adopted into the DB on first sight, and a missing `.git` is initialized. The old `$OMEGA_ROOT/.omega/workflows/` location is migrated on boot.

- Thread cwd is deliberately **not** inside the Omega repo — otherwise the child `claude` inherits Omega's own `CLAUDE.md` and settings. (Not using `--bare`; it disables OAuth/keychain auth.)
- A workflow script runs from its version's snapshot (`dir`) and reads `knowledge/` etc. with `readFile`. Its agents default to a per-run work dir, `artifacts/<runId>/work/` (`workDir`), so concurrent runs never share a cwd and agent writes never land in the snapshot that later runs of the version reuse. A relative `cwd` resolves inside `workDir`. A run may override it with a picked folder (`workDir` on `POST /workflows/:name/runs`, validated like a chat thread's folder: absolute or `~/…`, must exist) — then every agent in every repetition of that launch defaults to that folder.

### Session continuity

Two options; use (a):

- **(a) CLI session resume.** Store `session_id` on the thread; each turn spawns with `--resume` / `exec resume`. Cheap — the CLI holds the transcript. Fall back to (b) if resume fails (session pruned, CLI upgraded).
- (b) Replay `messages.content` into a fresh prompt. Fully self-contained but resends everything each turn.

`session_id` is set by Omega for claude (we pass `--session-id`), and read from the codex event stream's first session record for codex. **Workflow spans do not resume across runs** — a workflow run is fresh, and each span gets its own session.

### Adapters built in order

| | Status | Notes |
|---|---|---|
| `FakeRuntime` | M2 | Canned events with delays; proves the lifecycle at zero cost |
| `claude` | M3 | Primary; steering + resume |
| `codex` | M3.5 | Abort only; needs a working install |
| `gpt` (harness) | M9 | Meta-agent; ChatGPT login or API key; steering, history replay, 40-iteration cap |

## 6. Run lifecycle (no queue)

Two entry points, one executor:

```
POST /threads/:id/runs       { runtime }
POST /workflows/:name/runs   { runs?, input? }
```

**Thread turns**

1. `POST /threads/:id/runs` — insert `runs` row (`queued`), return `{runId}` immediately, then `void executeRun(runId)`.
2. `executeRun` flips status to `running`, spawns the runtime, and for each `RunEvent`: append to `run_events` (monotonic `seq`), emit on the `run:{id}` socket room.
3. Terminal event sets `runs.status` / `error`; `run.usage` events fill token totals (incl. cache), `model`, `cost_usd`, `cost_source`. Usage is written incrementally — a failed or aborted run keeps whatever was reported up to that point.
4. **History persistence:** every `RunEvent` is already durable in `run_events`; on terminal, the run's assistant content blocks are also written to `messages` so thread history is readable without replaying events. Both are written in the same loop, so `messages` and `run_events` never disagree about what happened.

**Workflow runs**

1. Resolve the workflow repo and **refuse a dirty tree** (`409`, listing changed paths). The tree is clean by construction because every write tool commits (§7), so a dirty tree means something outside the meta-agent touched the source.
2. Record `workflow_version = git rev-parse HEAD`. Insert N `runs` rows (one per repetition) and execute them.
3. `executeRun` `import()`s `workflow.js` with a span context installed. Each `agent()` call acquires the semaphore, spawns a runtime, emits events with its `call_id`, and returns.
4. The script's return value becomes `runs.result` (jsonb). A thrown error is a failed run.
5. **Abort** kills every live child in the run's span tree, then the run itself.

**Concurrency.** Workflows break the thread-era assumption of two heavy subprocesses:

| Cap | Default | Behaviour on overflow |
|---|---|---|
| concurrent runs | 2 | queued in-process |
| concurrent spans per run | 4 | `agent()` awaits |
| concurrent spans globally | 4 | `agent()` awaits |

`agent()` calls are leaves — they never invoke another workflow — so awaiting a semaphore cannot deadlock. A workflow that asks for more parallelism than the cap gets **backpressure, not an error**; `Promise.all` of 10 simply runs four at a time. All three caps are configurable (§10).

Invariants & mitigations:

- **Process restart kills in-flight runs.** On boot: `update runs set status='failed', error='server restarted' where status in ('queued','running')`, and `SIGKILL` any orphaned children by pgid.
- **Orphaned CLIs.** Spawn with `detached: true` and kill the process group (`process.kill(-pid)`), so a `claude` child's own subprocesses die with it.
- **No retries** — later; `runs.status` already supports it.
- **Reconnect replay** — on `join {runId, lastSeq}`, server sends `run_events` rows with `seq > lastSeq` before live events. `run_events` is append-only and is what makes reconnects lossless.

## 7. Workflow versioning & the meta-agent's tools

**Git is the version store.** No version table, no content-addressing.

- `create_workflow` initialises the repo; `write_workflow` / `write_file` (with a workflow name) / `write_eval` **commit immediately**, so the working tree is always clean and every edit is a version.
- `workflow_version` is the commit sha at run start (§6).
- Diffs in the UI are `git diff <v1> <v2>` over source, evals, and knowledge at once. The diff is the optimization's explanation and the artifact a human reviews.
- Evals and knowledge are versioned with the source, so a changed rubric bumps the version and old scores are never compared against new criteria.

**Transport.** The meta-agent's tools are built into the gpt harness (`harness/tools.ts`) as native function definitions; execution calls the same service layer as REST — one code path, two front doors. `apps/mcp` (stdio MCP) remains for a `claude` meta thread but is no longer the default path.

| Tool | Purpose |
|---|---|
| `create_workflow(name)` | Init the repo and scaffold the directory |
| `write_workflow(name, source)` | Write `workflow.js`, commit |
| `read_workflow(name, version?)` | Read source and knowledge at a version |
| `write_file(name, path, content)` | Write any supporting file in the workflow repo (`knowledge/`, `prompts/`, `lib/`, `scripts/`, `data/`), validated + committed |
| `write_eval(name, case)` | Add or edit an eval case, commit |
| `run_workflow(name, { runs?, input? })` | Execute, return run ids |
| `run_evals(name, version)` | Score N runs across the eval suite |
| `read_run(runId)` | Span tree, outputs, cost, status, scores |
| `query_runs({ workflow, version, since, status })` | Filtered run summaries |
| `compare_versions(name, v1, v2)` | Per-version cost, duration, pass rate, every score source |
| `read_diff(name, v1, v2)` | `git diff` between versions |
| `read_reviews({ workflow, version })` | Review queue and submitted scores |
| `score_run(runId, source, score, note?)` | Record a human score |
| `bash(command, { name? })` | Shell at `$OMEGA_ROOT` (or a workflow dir); can modify files; auto-commits workflow changes |
| `read_file(path, { offset?, limit? })` | Numbered-line read under `$OMEGA_ROOT` (1-based offset) |
| `write_file(path, content, { name?, message? })` | Create/overwrite a file under `$OMEGA_ROOT`; with `name`, path is repo-relative, validated and committed as a version |
| `edit_file(path, old_string/new_string \| offset+limit+new_string)` | Targeted edit; inside a workflow repo goes through the same validated commit |

The file and bash tools are confined to the Omega root (`$OMEGA_ROOT`), refusing `..` and symlink escapes. Every write into a workflow repo commits immediately (the bash tool commits after the command unless the agent committed itself), so direct edits still satisfy "every edit is a version" and the clean-tree rule. The structured write tools (`write_workflow`, `write_eval`) remain as convenience front doors; `write_file`/`edit_file` on a workflow repo route through the same validation and commit path. Runs execute from a snapshot per sha so helper modules under `lib/` are never stale.

## 8. Socket protocol

Single namespace, room per run. All payloads Zod-validated in `packages/contracts`.

```
client → server            server → client
run.start {threadId,       run.started {runId, sessionId}
           runtime}        message.delta {runId, callId?, text}
run.abort {runId}          thinking.summary {runId, callId?, text}
run.steer {runId, text}    tool.call {runId, callId?, tool, input}
join {runId, lastSeq}      tool.result {runId, callId?, tool, output, isError}
                           run.usage {runId, callId?, model, inputTokens, outputTokens, cacheReadTokens?, cacheCreationTokens?, costUsd?, costSource}
                           run.completed {runId, result}
                           run.failed {runId, error}
```

- `callId` is present exactly when the event originates inside a workflow span (§2). The client groups the trace by it.
- `run.steer` is capability-gated per runtime **and** rejected for workflow runs.
- Scaling note (not now): Socket.IO needs sticky sessions with >1 server instance. Single process is fine locally.

## 9. REST surface

```
GET    /health                          runtime probe results
GET    /runtimes                        probe results + capabilities
GET    /threads                         list
POST   /threads                         create (runtime, workspace dir)
GET    /threads/:id                     messages + runs
DELETE /threads/:id
POST   /threads/:id/runs                start a turn

GET    /workflows                       list (disk dirs adopted; name, versions, last run, spend)
POST   /workflows                       create + git init
GET    /workflows/:name                 source, knowledge, versions, runs
GET    /workflows/:name/files           on-disk file list (excluding .git)
GET    /workflows/:name/file?path=…     on-disk file reader (text, capped, traversal-safe)
POST   /workflows/:name/runs            { runs?, input? } → run ids
GET    /workflows/:name/diff?v1&v2      unified diff
GET    /workflows/:name/compare?v1&v2   metrics + score vectors

GET    /runs/:id                        span tree, events, usage, scores
POST   /runs/:id/scores                 { source, score, note? }
GET    /reviews?workflow&version        review queue
PATCH  /settings                        { gpt: { maxIterations } } — runtime-editable settings
POST   /runs/:id/retry                  (later)
```

## 10. Schema

```sql
threads      (id, title, runtime, kind, session_id, workspace_dir,
              created_at, updated_at)            -- kind: chat | meta

messages     (id, thread_id, role, content jsonb, run_id, created_at)

workflows    (id, name, path, title, description, created_at)

runs         (id, thread_id, workflow_id, workflow_version, kind,
              runtime, status, error, model, session_id, input jsonb, result jsonb,
              started_at, ended_at,
              input_tokens, output_tokens,
              cache_read_tokens, cache_creation_tokens,
              cost_usd, cost_source)             -- kind: thread | workflow

run_events   (run_id, seq, type, payload jsonb, created_at,      -- pk (run_id, seq)
              call_id, parent_call_id,                            -- span columns, §2
              runtime, model, cost_usd, cost_source, duration_ms, status)

scores       (id, run_id, source, scorer, eval_case, value numeric,
              note, created_at)                  -- source: deterministic | judge | human

reviews      (id, run_id, status, created_at, submitted_at)       -- status: pending | submitted | skipped

artifacts    (id, run_id, name, mime, path, created_at)

model_pricing(model text pk, input_per_mtok, output_per_mtok,
              cache_read_per_mtok, cache_creation_per_mtok,
              updated_at)                        -- seeded by migration, editable

app_settings (key text pk, value jsonb, updated_at)  -- runtime-editable settings
```

- `messages.content` is jsonb holding the normalized content-block array (text + `tool_use` + `tool_result`) — used for rendering and for the replay fallback. **Thread turns only**; workflow runs have no messages.
- `threads.session_id` is the CLI session to resume; `runs.session_id` records what a given run used. `threads.kind = 'meta'` marks the meta-agent — it is a thread like any other, and its spend is tracked and visible.
- `runs.status` ∈ `queued | running | completed | failed | aborted`.
- `runs.workflow_version` is a commit sha; `runs.input` is the argument the workflow was invoked with; `runs.result` is the script's return value.
- `run_events.seq` is per-run monotonic (assigned by the writer loop). The span columns are NULL for thread events and for events not scoped to a call.
- `runs.cost_source` ∈ `reported | computed | mixed | null` — `mixed` when a run's spans span both labs.
- **Usage columns are per run and never aggregated in storage.** Thread-, workflow-, and app-level totals are queries over `runs` (`sum(cost_usd)` etc.), so history stays exact and re-aggregates cheaply.
- **Evals are files, not rows.** Cases live in `evals/` at a commit; only scores are persisted. No drift between a table and a repo.
- `model_pricing` exists only to compute cost for `tokens-only` runtimes (codex); rows are seeded per model id and can be edited when a provider changes prices. Claude runs ignore it — their cost is `reported`.
- NULL `cost_usd` means the runtime reported nothing usable. `cost_source = 'computed'` marks derived dollars; the UI renders those with a "~" so measured and derived spend never look alike.

## 11. Configuration

```
DATABASE_URL=postgres://postgres:omega@localhost:5432/omega
PORT=8000
OMEGA_ROOT=~/Omega
OMEGA_MAX_CONCURRENT_RUNS=2
OMEGA_MAX_CONCURRENT_SPANS=4
OMEGA_MAX_SPANS_PER_RUN=4
OMEGA_GPT_AUTH=auto            # auto | chatgpt | api-key
OMEGA_GPT_MODEL=               # unset: codex's model (chatgpt) or gpt-5.1 (api-key)
OMEGA_HARNESS_MAX_ITERATIONS=40   # fallback default; Settings overrides (app_settings)
# OPENAI_API_KEY=sk-...        # api-key auth for the gpt harness
```

`OMEGA_ROOT` holds `workspace/` and `workflows/` (§3). The CLI runtimes authenticate themselves (`~/.claude/`, `~/.codex/auth.json`). The gpt harness uses `OPENAI_API_KEY` when present, else the codex CLI's ChatGPT login. A broken or logged-out runtime surfaces as `available: false` from the probe, not a crash.

`docker-compose.yml`: postgres:17, port 5432, volume `omega-pg`, password `omega`.

## 12. Frontend

- `/` — thread list (RSC); each row shows total cost and last-run status; "new thread" picks a runtime from the probed list (unavailable runtimes disabled with the probe error as the reason). The meta-agent thread is pinned here.
- `/threads/[id]` — chat surface: message history (RSC initial render), live turn via socket client component; assistant turn renders from `RunEvent` stream (deltas → text, `tool.call`/`tool.result` → collapsible rows, status chip); per-turn usage line (tokens, cost with `~` when computed); thread-level running total; abort button; steering input shown only when supported.
- `/workflows` — workflow list from disk: name, latest version, last run status, spend, latest score vector.
- `/workflows/[name]` — **Files** tab (the workflow directory on disk: file list + reader for any file, including artifacts), source viewer, version list, run list, and the **diff view** (`v1 → v2`, plus the metric/score delta beside it). This is the page the optimization loop is demonstrated on.
- `/runs/[id]` — run debug page: span tree grouped by `call_id` (per-span cost, runtime, duration), raw events, usage, scores, exit code. Serves both threads and workflows.
- `/inbox` (Reviews) — human review queue: pending runs, output, deterministic and judge scores, submit a human score.
- `/settings` — runtime probe results, paths, allowlist/sandbox settings, concurrency caps, and the meta-agent harness iteration limit (editable).
- `useRunStream(runId)` hook — socket join + replay + live events, `lastSeq`-tracked reconnect.

## 13. Milestones

| M | Deliverable | Done when | Status | Notes / where things stand |
|---|---|---|---|---|
| M0 | Scaffold: monorepo, compose, tsconfig, pnpm workspaces, all apps boot | `docker compose up -d && pnpm dev` → web :3000, server :8000, `/health` green | ✅ done 2026-12-15 | `apps/{web,server,mcp}`, `packages/{contracts,db,workflow}`. `/health` probes real CLIs; claude available (2.1.347), codex unavailable as documented (§5). Socket.IO handshake proven. tsconfig decided (§14.5). |
| M1 | DB: schema, migrations runner, thread CRUD + REST | threads created/listed/deleted from web | ✅ done 2026-12-15 | `migrations/0001_init.sql` = full §10 schema; `pnpm db:migrate`. Thread CRUD in `apps/server/src/routes/threads.ts`, queries in `packages/db/src/threads.ts`. `GET /threads` returns run aggregates. `DELETE` leaves the workspace dir on disk; `runs.created_at` added beyond §10 for aggregate ordering. |
| M2 | Run lifecycle with `FakeRuntime` over Socket.IO | start → events stream to UI → abort works → reconnect replays missed events → messages and usage persisted | ✅ done 2026-12-15 | `FakeRuntime` proves the lifecycle: start → stream → abort → reconnect replay (`join {lastSeq}`) → messages + usage persisted; steering works. One writer per run serializes `seq` with the broadcast order. Verified by an end-to-end suite (threads + sockets). |
| M3 | Claude CLI adapter | real conversation, tool calls render, history persists, usage/cost `reported`, abort + steering work | ✅ done 2026-12-15 | Mapper built from a captured stream (not docs), verified against claude 2.1.347: real turns with tools, usage incl. cache tokens + `reported` cost, session resume across turns, abort + steering (§14.1). Subagent events (`parent_tool_use_id`) filtered from the trace. |
| M3.5 | Codex adapter | same thread flow on `codex exec`; abort only; tokens captured, cost `computed` from pricing table | ✅ done 2026-12-15 | codex reinstalled (0.177.4); adapter rewritten from a captured run (§5). Turn, shell tool events, commentary→thinking, tokens with the cache split, abort; steering correctly rejected. Cost unknown until `gpt-6.3-astra` gets a pricing row (§14.7). |
| M4 | Workflow SDK + runner: `agent()`, span columns, semaphore, git versioning, dirty-tree refusal | a hand-written `workflow.js` runs N times; spans queryable by `call_id`; cost per span; a second edit produces a diffable commit | ✅ done 2026-12-15 | `packages/workflow`: `agent()`/`span()`/`log()` with AsyncLocalStorage parents, FIFO semaphores (runs, global spans, per-run spans) with backpressure, `export default async function (ctx)` via cache-busted `import()`, dirty-tree refusal (409), snapshots for older versions, `format: json|bool`. Span tree + per-span cost verified. |
| M5 | Meta-agent tools (MCP) + `/workflows` UI | prompt → agent writes `workflow.js` → run from the UI → span tree visible | ✅ done 2026-12-15 | `apps/mcp` exposes all 13 tools over stdio → REST (one service layer, two front doors). Meta thread (`kind=meta`) attaches it via `--mcp-config --strict-mcp-config` plus the system prompt at `apps/server/src/meta/system-prompt.md`. Verified: a real claude meta-agent created a workflow, wrote evals, dry-ran, ran evals, read traces, and reported honestly (including "fake-runtime scorers failing is expected"). |
| M6 | Evals + scores + reviews | deterministic and judge scorers write tagged scores; human review queue submits a score | ✅ done 2026-12-15 | Evals are files at a commit; `run_evals` runs N per case; deterministic scorers (exact/contains/regex/fields) + judge (an agent span reading a `knowledge/` rubric) write tagged scores inside the run so judge cost counts; reviews queue on completion; `/reviews` + `POST /runs/:id/scores` with skip. |
| M7 | Optimization loop | `compare_versions` + diff UI show cost/score delta between versions; same workflow reruns on the other lab | ✅ done 2026-12-15 | `compare_versions` (cost/duration/success/pass-rate stats, per-source score vectors, spansByLabel spend share, honest notes incl. cheaper-but-worse) + diff/compare UI on `/workflows/[name]`. Machinery verified end to end on fake + real claude spans; the full real-money cycle hit the account 5h limit mid-demo (resets 2:50am) — rerun the `optimize-demo` workflow after reset. |
| M8 | Hardening: boot recovery, orphan reaping, concurrency caps, resume fallback | — | ✅ done 2026-12-15 | Boot recovery (in-flight → failed with reason; orphan reaping by pgid with a ps command-line guard), detached process groups + a persisted child registry, SIGKILL-verified mid-run; resume fallback (§5b) replays `messages` into a fresh session when resume fails before any output; caps visible in `/settings` with live gauges. |
| M9 | GPT harness for the meta-agent | meta thread runs on `gpt`; native tool calls; ChatGPT-login or API-key auth; 40-iteration cap | ✅ done 2026-12-15 | Replaces MCP+`claude -p` for the meta-agent. `apps/server/src/harness/` (auth, Responses client, tools, loop); migration 0003 admits `gpt` as a thread runtime. Verified live: plain turn, native `query_runs` tool call, multi-turn history replay, token usage. Model `gpt-6.3-astra` has no pricing row → cost unknown (§14.7). |

**Resuming asynchronously.** State lives in Postgres (`omega-pg` volume) and the repo — nothing else is needed. Boot with `docker compose up -d && pnpm db:migrate && pnpm dev`. Verify with `pnpm -r typecheck`, `curl localhost:8000/health`, and the milestone's "Done when". Update the Status/Notes cells as each milestone lands; the notes are the handoff.

## 14. Open questions

1. **Steering semantics.** Resolved (spike, 2026-12-15): with `--input-format stream-json` a mid-run user message on stdin is folded into the same turn and yields a single `result`; the CLI exits when stdin closes after `result`. Implemented — `run.steer` on claude threads only.
2. **Codex event schema.** Resolved (2026-12-15): captured a real 0.177.4 run; mapper verified end to end. See §5.
7. **Codex pricing rows.** The local codex runs `gpt-6.3-astra` (config fallback), which has no `model_pricing` row, so codex cost shows as unknown. Add rows when prices are known; never estimate.
3. **Workspace policy.** Per-thread dir vs. user-chosen project dir (a user may want Omega pointed at an existing repo). Per-thread is the default; `--add-dir` / `--cd` make user-chosen dirs easy later.
4. **Artifact handling:** filesystem path vs. bytes in Postgres — currently filesystem, per-run subdir, gitignored. Decide whether artifacts are ever committed (i.e. whether a workflow ships its outputs).
5. **tsconfig strategy.** Decided at M0: neither project references nor path aliases. Workspace packages export TypeScript source (`"exports": "./src/index.ts"`) and are imported by package name (`@omega/contracts`); `tsx` and Next's `transpilePackages` compile it on the fly, so nothing needs building before `pnpm dev`.
6. **MCP transport:** resolved 2026-12-15 for the meta-agent — the gpt harness uses built-in function tools, so no MCP server is spawned per turn. `apps/mcp` remains only for a claude meta thread; delete it if that fallback is retired.
8. **(resolved 2026-12-15) tsx watch vs. dynamic imports.** `tsx watch` tracks the runner's dynamic `import()` of `workflow.js` even outside the repo, so every workflow write restarted the dev server and killed in-flight requests (`CONNECTION_ENDED`). Fix: the server `dev` script passes `--exclude "${OMEGA_ROOT:-$HOME/Omega}"`. Keep it when editing the script.
