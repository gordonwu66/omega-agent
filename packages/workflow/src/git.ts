import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

/**
 * System git via execFile — no library (SYSTEM_DESIGN §4). Commits use a fixed
 * identity so a missing global git config never blocks a write.
 */
const IDENTITY = ["-c", "user.name=Omega", "-c", "user.email=omega@localhost", "-c", "commit.gpgsign=false"];

export async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileP("git", [...IDENTITY, ...args], {
    cwd,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout;
}

export async function gitInit(cwd: string): Promise<void> {
  await git(cwd, ["init", "-q", "-b", "main"]);
}

/** Stage everything and commit; returns the new HEAD sha (or current HEAD if nothing changed). */
export async function commitAll(cwd: string, message: string): Promise<string> {
  await git(cwd, ["add", "-A"]);
  const staged = (await git(cwd, ["diff", "--cached", "--name-only"])).trim();
  if (staged) await git(cwd, ["commit", "-q", "-m", message]);
  return headSha(cwd);
}

export async function headSha(cwd: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "HEAD"])).trim();
}

export async function resolveVersion(cwd: string, version: string): Promise<string> {
  return (await git(cwd, ["rev-parse", "--verify", `${version}^{commit}`])).trim();
}

/** Paths changed in the working tree; empty means clean (§6 dirty-tree refusal). */
export async function dirtyPaths(cwd: string): Promise<string[]> {
  const out = await git(cwd, ["status", "--porcelain", "--untracked-files=all"]);
  return out
    .split("\n")
    .map((l) => l.slice(3).trim())
    .filter(Boolean);
}

export interface Commit {
  sha: string;
  message: string;
  committedAt: string;
}

export async function log(cwd: string, limit = 200): Promise<Commit[]> {
  const out = await git(cwd, ["log", `-n${limit}`, "--format=%H%x1f%cI%x1f%s%x1e"]);
  return out
    .split("\x1e")
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => {
      const [sha = "", committedAt = "", message = ""] = r.split("\x1f");
      return { sha, committedAt, message };
    });
}

export async function commitCount(cwd: string): Promise<number> {
  try {
    return Number((await git(cwd, ["rev-list", "--count", "HEAD"])).trim()) || 0;
  } catch {
    return 0;
  }
}

/** File content at a version, or null if absent. */
export async function showFile(cwd: string, version: string, file: string): Promise<string | null> {
  try {
    return await git(cwd, ["show", `${version}:${file}`]);
  } catch {
    return null;
  }
}

export async function listFiles(cwd: string, version: string, dir: string): Promise<string[]> {
  try {
    const out = await git(cwd, ["ls-tree", "-r", "--name-only", version, "--", dir]);
    return out.split("\n").map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export async function diff(cwd: string, v1: string, v2: string): Promise<string> {
  return git(cwd, ["diff", "--no-color", v1, v2]);
}

/**
 * Materialize the tree at `version` into `dest` (for running a non-HEAD
 * version without touching the working tree).
 */
export async function exportVersion(cwd: string, version: string, dest: string): Promise<void> {
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  await new Promise<void>((resolve, reject) => {
    const archive = spawn("git", ["archive", "--format=tar", version], { cwd });
    const tar = spawn("tar", ["-x", "-C", dest]);
    archive.stdout.pipe(tar.stdin);
    let err = "";
    archive.stderr.on("data", (d) => (err += d));
    tar.stderr.on("data", (d) => (err += d));
    tar.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err || `tar exited ${code}`))));
    archive.on("error", reject);
    tar.on("error", reject);
  });
}
