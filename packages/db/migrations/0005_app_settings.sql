-- Runtime-editable settings (e.g. the meta-agent harness iteration limit).
-- Values are jsonb; absent keys fall back to env defaults.

create table app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);
