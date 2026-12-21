import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDb } from "./index.js";

/**
 * Plain .sql files applied in filename order, tracked in schema_migrations
 * (SYSTEM_DESIGN §4). Each file runs in its own transaction.
 */
const migrationsDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../migrations",
);

const sql = createDb();

await sql`
  create table if not exists schema_migrations (
    name       text primary key,
    applied_at timestamptz not null default now()
  )
`;

const applied = new Set(
  (await sql<{ name: string }[]>`select name from schema_migrations`).map((r) => r.name),
);

const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();

let count = 0;
for (const file of files) {
  if (applied.has(file)) continue;
  const fullPath = path.join(migrationsDir, file);
  await sql.begin(async (tx) => {
    await tx.file(fullPath);
    await tx`insert into schema_migrations (name) values (${file})`;
  });
  console.log(`applied ${file}`);
  count += 1;
}

console.log(count === 0 ? "no pending migrations" : `applied ${count} migration(s)`);
await sql.end();
