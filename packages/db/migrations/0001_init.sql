-- 0001_init.sql — full schema per docs/SYSTEM_DESIGN.md §10.
-- One migration creates the whole substrate; later migrations are additive.

create table threads (
  id            uuid primary key default gen_random_uuid(),
  title         text not null,
  runtime       text not null check (runtime in ('claude', 'codex')),
  kind          text not null default 'chat' check (kind in ('chat', 'meta')),
  session_id    text,
  workspace_dir text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create table messages (
  id         uuid primary key default gen_random_uuid(),
  thread_id  uuid not null references threads (id) on delete cascade,
  role       text not null check (role in ('user', 'assistant', 'system')),
  content    jsonb not null,
  run_id     uuid,
  created_at timestamptz not null default now()
);

create index messages_thread_idx on messages (thread_id, created_at);

create table workflows (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique,
  path        text not null,
  title       text,
  description text,
  created_at  timestamptz not null default now()
);

create table runs (
  id                    uuid primary key default gen_random_uuid(),
  thread_id             uuid references threads (id) on delete cascade,
  workflow_id           uuid references workflows (id) on delete cascade,
  workflow_version      text,
  kind                  text not null check (kind in ('thread', 'workflow')),
  runtime               text,
  status                text not null default 'queued'
                        check (status in ('queued', 'running', 'completed', 'failed', 'aborted')),
  error                 text,
  model                 text,
  session_id            text,
  input                 jsonb,
  result                jsonb,
  started_at            timestamptz,
  ended_at              timestamptz,
  created_at            timestamptz not null default now(),
  input_tokens          integer,
  output_tokens         integer,
  cache_read_tokens     integer,
  cache_creation_tokens integer,
  cost_usd              numeric(12, 6),
  cost_source           text check (cost_source in ('reported', 'computed', 'mixed'))
);

create index runs_thread_idx on runs (thread_id, created_at desc);
create index runs_workflow_idx on runs (workflow_id, workflow_version, created_at desc);

-- Spans append here: one writer, one monotonic seq, structured span columns (§2).
create table run_events (
  run_id         uuid not null references runs (id) on delete cascade,
  seq            integer not null,
  type           text not null,
  payload        jsonb not null default '{}'::jsonb,
  created_at     timestamptz not null default now(),
  call_id        text,
  parent_call_id text,
  runtime        text,
  model          text,
  cost_usd       numeric(12, 6),
  cost_source    text,
  duration_ms    integer,
  status         text,
  primary key (run_id, seq)
);

create index run_events_call_idx on run_events (call_id) where call_id is not null;

create table scores (
  id         uuid primary key default gen_random_uuid(),
  run_id     uuid not null references runs (id) on delete cascade,
  source     text not null check (source in ('deterministic', 'judge', 'human')),
  scorer     text,
  eval_case  text,
  value      numeric not null,
  note       text,
  created_at timestamptz not null default now()
);

create index scores_run_idx on scores (run_id);

create table reviews (
  id           uuid primary key default gen_random_uuid(),
  run_id       uuid not null references runs (id) on delete cascade,
  status       text not null default 'pending'
               check (status in ('pending', 'submitted', 'skipped')),
  created_at   timestamptz not null default now(),
  submitted_at timestamptz
);

create index reviews_run_idx on reviews (run_id);

create table artifacts (
  id         uuid primary key default gen_random_uuid(),
  run_id     uuid not null references runs (id) on delete cascade,
  name       text not null,
  mime       text,
  path       text not null,
  created_at timestamptz not null default now()
);

create index artifacts_run_idx on artifacts (run_id);

-- Only used for tokens-only runtimes (codex); claude reports cost itself (§10).
create table model_pricing (
  model                    text primary key,
  input_per_mtok           numeric not null,
  output_per_mtok          numeric not null,
  cache_read_per_mtok      numeric,
  cache_creation_per_mtok  numeric,
  updated_at               timestamptz not null default now()
);
