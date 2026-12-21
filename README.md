# Omega

Meta agent for orchestration, observation, and optimization of AI usage.

- [Workflow examples](docs/WORKFLOW_EXAMPLES.md) — run a coding ticket, review the evidence, and compare workflow versions.
- [Workflows and Inbox wireframes](docs/WORKFLOW_UI.md) — proposed layouts for running, inspecting, and reviewing workflows.
- Product spec: [docs/IDEA.md](docs/IDEA.md)
- Substrate spec: [docs/SYSTEM_DESIGN.md](docs/SYSTEM_DESIGN.md)

## Walkthrough

Omega works as a loop: describe what you want to a meta-agent, let it edit and run
a workflow, then review the run's evidence and give a verdict. The screenshots
below follow one pass through that loop on the desktop app.

**Home.** Pick Omega to talk to the meta-agent, or Claude/Codex for a direct chat.
The sidebar lists threads per folder, with the selected runtime and status.

![Omega home screen with Omega, Claude, and Codex runtime options](apps/web/public/omega-home-screen.png)

**Chat in progress.** The meta-agent reads the workflow's files, edits
`workflow.js`, and launches a test run — each tool call is shown inline with its
input and output. Here it changed `engineering-manager` to default to the latest
Opus model and ran a fake-runtime control-flow check at revision `679e390`.

![Omega chat showing workflow tool calls and a launched run](apps/web/public/omega-chat-in-progress.png)

**Run detail.** Clicking through to the run shows status, revision, duration,
cost, and tokens, plus the structured result, per-task breakdown, and tabs for
trace, scores, and events.

![Workflow run detail page with result and task table](apps/web/public/omega-run.png)

**Inbox (Reviews).** Completed runs queue here for a human verdict. Automated
scores stay hidden until you open them so the review is independent; add a
summary and mark the run Accept, Mixed, Reject, or Skip.

![Inbox review queue with a pending engineering-manager run](apps/web/public/omega-inbox.png)

## Run

```sh
pnpm install
docker compose up -d      # postgres:17 on :5432
cp .env.example .env      # optional; defaults match docker-compose
pnpm db:migrate           # applies packages/db/migrations/*.sql
pnpm dev                  # web :3000 + server :8000
```

### Desktop app

The web app is a static export (`apps/web/out`), so the same code also runs as
an Electron desktop app that talks to the same local server (`localhost:8000`):

```sh
pnpm build:desktop   # build web export + package installer into apps/desktop/dist
pnpm dev:desktop     # build web export + launch Electron unpackaged
pnpm dev:desktop:hot # Electron pointed at the Next dev server (run `pnpm dev` first)
```

For a hosted web deploy, serve `apps/web/out` with any static host (and set
`WEB_ORIGIN` on the server to its origin). The Electron shell's origin is
`omega://app`, which the server allows by default.

`GET http://localhost:8000/health` probes the installed `claude` and `codex`
CLIs, the GPT harness's credentials, and Postgres. The meta-agent runs on the
built-in GPT harness (`gpt` runtime): a minimal tool-calling loop against GPT
models, authenticated by the codex CLI's ChatGPT login or `OPENAI_API_KEY`
(see `.env.example`). The web root lists threads and creates/deletes them;
`/thread?id=…` is the chat surface (abort + steering on claude and gpt),
`/workflows` the optimization loop (files on disk with a list + reader, runs,
versions, diff, compare), `/inbox` (Reviews) the human review queue, `/settings`
probes/paths/caps/pricing and the meta-agent iteration limit.

**Dev-server note:** the server `tsx watch` must exclude `$OMEGA_ROOT` — the
workflow runner `import()`s `workflow.js` from there, and without the exclude
every workflow write restarts the dev server mid-request. The `dev` script
already passes `--exclude "${OMEGA_ROOT:-$HOME/Omega}"`; keep that if you
change it.

## Test

```sh
pnpm --filter @omega/server test:e2e   # full lifecycle on the zero-cost FakeRuntime
                                       # (OMEGA_TEST_URL to target another instance)
pnpm --filter @omega/server test:tools # harness file/bash tools: confinement, offsets, auto-commit
```

## Layout

```
apps/web       Next.js (App Router), static export; `next dev` on :3000
apps/desktop   Electron shell around apps/web/out (thin client → :8000)
apps/server    Hono + Socket.IO :8000; harness/ is the in-process GPT agent loop
apps/mcp       stdio MCP server (legacy meta-agent path; the gpt harness uses built-in tools)
packages/contracts   Zod schemas shared by web + server
packages/db          postgres client + migrations
packages/workflow    agent() SDK + span instrumentation
```
