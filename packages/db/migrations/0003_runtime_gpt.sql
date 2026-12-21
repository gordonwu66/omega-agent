-- 0003_runtime_gpt.sql — the in-process GPT harness is a runtime (SYSTEM_DESIGN §5, M9).

alter table threads drop constraint threads_runtime_check;
alter table threads add constraint threads_runtime_check check (runtime in ('claude', 'codex', 'gpt'));

-- Pricing for the harness's default model, so tokens-only cost is computed
-- rather than unknown. ChatGPT-plan runs have no per-token bill; treat this as
-- the API-equivalent estimate (cost_source stays 'computed', shown with "~").
insert into model_pricing (model, input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_creation_per_mtok) values
  ('gpt-5.1', 1.25, 10.00, 0.125, null)
on conflict (model) do nothing;
