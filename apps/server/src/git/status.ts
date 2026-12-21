import type { GitFileStatus, GitStatus } from "@omega/contracts";
import { gitOps } from "@omega/workflow";

/**
 * Read-only git inspection of an agent's home directory. Never writes: no
 * index updates, no refs, no commits, no `git init`.
 */

const CODE: Record<string, GitFileStatus["status"]> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "typechange",
  U: "conflicted",
};

function mapCode(ch: string, untracked: boolean): GitFileStatus["status"] {
  if (untracked) return "untracked";
  return CODE[ch] ?? "modified";
}

export async function gitStatus(cwd: string): Promise<GitStatus> {
  const empty: GitStatus = {
    isRepo: false,
    cwd,
    repoRoot: null,
    branch: null,
    head: null,
    ahead: 0,
    behind: 0,
    files: [],
  };
  let repoRoot: string;
  try {
    repoRoot = (await gitOps.git(cwd, ["rev-parse", "--show-toplevel"])).trim();
  } catch {
    return empty;
  }

  const out = await gitOps.git(cwd, ["status", "--porcelain=v2", "--branch", "--untracked-files=all"]);
  const status: GitStatus = { ...empty, isRepo: true, repoRoot };
  const files: GitFileStatus[] = [];

  for (const line of out.split("\n")) {
    if (!line) continue;
    if (line.startsWith("# ")) {
      const [key, ...rest] = line.slice(2).split(" ");
      const val = rest.join(" ");
      if (key === "branch.head") status.branch = val === "(detached)" ? null : val;
      else if (key === "branch.oid") status.head = val === "(initial)" ? null : val;
      else if (key === "branch.ab") {
        const m = /^\+(\d+) -(\d+)$/.exec(val);
        if (m) {
          status.ahead = Number(m[1]);
          status.behind = Number(m[2]);
        }
      }
      continue;
    }
    if (line.startsWith("? ")) {
      files.push({ path: line.slice(2), status: "untracked", staged: false });
      continue;
    }
    if (line.startsWith("! ")) continue; // ignored
    // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
    // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path><sep><origPath>
    // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
    const kind = line[0];
    const parts = line.split(" ");
    const xy = parts[1] ?? "..";
    const pathParts = kind === "1" ? parts.slice(8) : kind === "2" ? parts.slice(9) : parts.slice(10);
    const path = pathParts.join(" ");
    if (!path) continue;
    const [x, y] = [xy[0] ?? ".", xy[1] ?? "."];
    if (x !== ".") files.push({ path, status: mapCode(x, false), staged: true });
    if (y !== ".") files.push({ path, status: mapCode(y, false), staged: false });
  }

  // Collapse the same path reported as both staged and unstaged.
  const byPath = new Map<string, GitFileStatus>();
  for (const f of files) {
    const existing = byPath.get(f.path);
    if (!existing) byPath.set(f.path, f);
    else if (f.staged) byPath.set(f.path, f);
  }
  status.files = [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  return status;
}

export async function gitDiff(cwd: string, opts: { staged?: boolean; path?: string } = {}): Promise<string> {
  const args = ["diff", "--no-color"];
  if (opts.staged) args.push("--cached");
  if (opts.path) args.push("--", opts.path);
  try {
    return await gitOps.git(cwd, args);
  } catch {
    return "";
  }
}
