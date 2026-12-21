/** Shared cursor + LIKE helpers for the paginated list queries. */

export const DEFAULT_PAGE_LIMIT = 25;
export const MAX_PAGE_LIMIT = 100;

export function clampPageLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit)) return DEFAULT_PAGE_LIMIT;
  return Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.floor(limit as number)));
}

/** Opaque cursor: base64url of the last row's sort-key tuple. */
export function encodeCursor(key: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(key), "utf8").toString("base64url");
}

/** Decode a cursor; garbage decodes to null (treated as "first page"). */
export function decodeCursor<T>(cursor: string): T | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    return null;
  }
}

/** '%'-wrapped LIKE pattern with \ % _ escaped; pair with `escape '\'`. */
export function likePattern(q: string): string {
  return `%${q.replace(/([\\%_])/g, "\\$1")}%`;
}
