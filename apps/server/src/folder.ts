import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Expand `~` and require an absolute path; null when the input is relative. */
export function resolveFolder(raw: string): string | null {
  let p = raw.trim();
  if (p === "~") p = os.homedir();
  else if (p.startsWith("~/")) p = path.join(os.homedir(), p.slice(2));
  return path.isAbsolute(p) ? path.resolve(p) : null;
}

/** Resolve a picked folder and require it to exist as a directory. */
export async function resolveExistingFolder(
  raw: string,
): Promise<{ ok: true; folder: string } | { ok: false; error: string }> {
  const folder = resolveFolder(raw);
  if (!folder) return { ok: false, error: "folder path must be absolute or start with ~/" };
  const info = await stat(folder).catch(() => null);
  if (!info) return { ok: false, error: `folder does not exist: ${folder}` };
  if (!info.isDirectory()) return { ok: false, error: `not a folder: ${folder}` };
  return { ok: true, folder };
}
