import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { env } from "../env.js";
import { logger } from "../logger.js";

const execFileP = promisify(execFile);

/**
 * Child-process management for agent CLIs (SYSTEM_DESIGN §6).
 *
 * - Every CLI is spawned `detached`, so it leads its own process group and
 *   `process.kill(-pid)` takes its subprocesses (tool shells, MCP servers) too.
 * - Live pids are mirrored to `$OMEGA_ROOT/.omega/children.json`, so the next
 *   boot can reap children orphaned by a crash or a `tsx watch` restart.
 */

const live = new Map<string, ChildProcess>();
const registryFile = path.join(env.omegaRoot, ".omega", "children.json");

function persist(): void {
  try {
    mkdirSync(path.dirname(registryFile), { recursive: true });
    const pids = [...live.values()].map((c) => c.pid).filter((p): p is number => typeof p === "number");
    writeFileSync(registryFile, JSON.stringify(pids));
  } catch (err) {
    logger.warn({ err }, "could not persist child registry");
  }
}

export interface SpawnedCli {
  child: ChildProcess;
  /** Resolves with the exit code once the process has closed. */
  closed: Promise<number | null>;
  stderrTail: () => string;
}

export function spawnCli(
  key: string,
  cmd: string,
  args: string[],
  opts: { cwd: string; stdin?: "pipe" | "ignore"; env?: NodeJS.ProcessEnv },
  onLine: (line: string) => void,
): SpawnedCli {
  const child = spawn(cmd, args, {
    cwd: opts.cwd,
    detached: true,
    stdio: [opts.stdin ?? "ignore", "pipe", "pipe"],
    env: { ...process.env, ...opts.env },
  });
  live.set(key, child);
  persist();

  let buf = "";
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  });

  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-8_000);
  });

  const closed = new Promise<number | null>((resolve) => {
    let done = false;
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      if (buf.trim()) onLine(buf.trim());
      buf = "";
      if (live.get(key) === child) live.delete(key);
      persist();
      resolve(code);
    };
    child.on("error", (err) => {
      stderr += `\n${err.message}`;
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });

  return { child, closed, stderrTail: () => stderr.trim() };
}

/** SIGTERM the process group, then SIGKILL after a grace period. */
export async function killCli(key: string, graceMs = 3_000): Promise<void> {
  const child = live.get(key);
  if (!child?.pid) return;
  const pid = child.pid;
  signalGroup(pid, "SIGTERM");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signalGroup(pid, "SIGKILL");
      resolve();
    }, graceMs);
    child.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  }
}

export function liveChildCount(): number {
  return live.size;
}

/** Kill every live child — used on shutdown. */
export function killAllSync(): void {
  for (const child of live.values()) if (child.pid) signalGroup(child.pid, "SIGKILL");
  live.clear();
  persist();
}

/**
 * Boot-time orphan reaping (§6). Only kills pids whose command line still
 * looks like an agent CLI, so a recycled pid is never shot by mistake.
 */
export async function reapOrphans(): Promise<number> {
  let pids: number[] = [];
  try {
    pids = JSON.parse(readFileSync(registryFile, "utf8")) as number[];
  } catch {
    return 0;
  }
  let reaped = 0;
  for (const pid of pids) {
    try {
      const { stdout } = await execFileP("ps", ["-o", "command=", "-p", String(pid)]);
      if (/\b(claude|codex)\b/.test(stdout)) {
        signalGroup(pid, "SIGKILL");
        reaped += 1;
      }
    } catch {
      /* not running */
    }
  }
  writeFileSync(registryFile, "[]");
  return reaped;
}
