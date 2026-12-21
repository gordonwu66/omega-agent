-- 0002_runs_workflows.sql — M2–M8 additions (docs/SYSTEM_DESIGN.md §10).

-- Eval runs carry the case they executed; dry runs are excluded from
-- version statistics and the review queue.
alter table runs add column eval_case text;
alter table runs add column dry_run boolean not null default false;

create index runs_status_idx on runs (status) where status in ('queued', 'running');

-- Span lookups are always scoped to a run.
drop index if exists run_events_call_idx;
create index run_events_call_idx on run_events (run_id, call_id) where call_id is not null;
create index run_events_span_end_idx on run_events (type) where type = 'span.ended';

create unique index reviews_run_unique on reviews (run_id);

-- Seed prices (USD per million tokens) for tokens-only runtimes. Editable;
-- a provider price change is an UPDATE, not a migration.
insert into model_pricing (model, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_creation_per_mtok) values
  ('gpt-5',            1.25, 10.00, 0.125, null),
  ('gpt-5-codex',      1.25, 10.00, 0.125, null),
  ('gpt-5-mini',       0.25,  2.00, 0.025, null),
  ('gpt-5-nano',       0.05,  0.40, 0.005, null),
  ('gpt-5.1',          1.25, 10.00, 0.125, null),
  ('gpt-5.1-codex',    1.25, 10.00, 0.125, null),
  ('gpt-5.1-codex-mini', 0.25, 2.00, 0.025, null),
  ('gpt-5.2',          1.75, 14.00, 0.175, null),
  ('gpt-5.2-codex',    1.75, 14.00, 0.175, null)
on conflict (model) do nothing;
