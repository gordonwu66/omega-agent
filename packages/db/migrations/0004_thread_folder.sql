-- 0004_thread_folder.sql — a thread may run in a user-chosen folder instead of
-- its default per-thread workspace under $OMEGA_ROOT/workspaces/<id>.

alter table threads add column folder text;
