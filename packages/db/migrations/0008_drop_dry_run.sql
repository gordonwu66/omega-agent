-- Dry runs were removed: every workflow run is a real run. Workflows that need
-- sandboxing manage it themselves (temp dirs, configs) inside workflow.js.
alter table runs drop column if exists dry_run;
