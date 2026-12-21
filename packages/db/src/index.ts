import postgres from "postgres";

export type Db = ReturnType<typeof postgres>;

export const DEFAULT_DATABASE_URL =
  "postgres://postgres:omega@localhost:5432/omega";

export function createDb(url = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL): Db {
  return postgres(url, {
    max: 10,
    onnotice: () => {},
  });
}

export async function checkDb(sql: Db): Promise<{ connected: boolean; error: string | null }> {
  try {
    await sql`select 1 as ok`;
    return { connected: true, error: null };
  } catch (err) {
    return { connected: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export * from "./paging.js";
export * from "./threads.js";
export * from "./runs.js";
export * from "./workflows.js";
