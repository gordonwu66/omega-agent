-- 0006_thread_workflow.sql — a meta thread may be scoped to one workflow
-- (a subdirectory of $OMEGA_ROOT/workflows).

alter table threads add column workflow_name text;
