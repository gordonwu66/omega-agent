-- 0009_pagination_indexes.sql — keyset pagination + LIKE search support.

-- Reviews queue: status filter + (created_at, id) keyset ordering.
create index reviews_status_created_idx on reviews (status, created_at desc, id desc);

-- Threads: (kind=meta, updated_at, id) keyset + folder filters.
create index threads_updated_idx on threads (updated_at desc, id desc);
create index threads_folder_idx on threads (folder, updated_at desc, id desc);
create index threads_meta_idx on threads (updated_at desc, id desc) where kind = 'meta';

-- Workflows list: (created_at, id) keyset ordering.
create index workflows_created_idx on workflows (created_at desc, id desc);
