-- 0007_review_feedback.sql — human review text, verdicts, and span comments.

alter table reviews add column verdict text check (verdict in ('accept', 'mixed', 'reject'));
alter table reviews add column summary text;

-- Comments are feedback anchored to a run, optionally to one span (call_id).
-- Flat, no threads: a single reviewer leaves a note, issue, or suggestion.
create table comments (
  id            uuid primary key default gen_random_uuid(),
  run_id        uuid not null references runs (id) on delete cascade,
  call_id       text,
  span_label    text,
  kind          text not null default 'note' check (kind in ('issue', 'suggestion', 'note')),
  body          text not null,
  author        text not null default 'human' check (author in ('human', 'agent')),
  created_at    timestamptz not null default now(),
  resolved_at   timestamptz,
  resolved_note text
);

create index comments_run_idx on comments (run_id, created_at);
create index comments_open_idx on comments (run_id) where resolved_at is null;
