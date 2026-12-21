import { spawn } from "node:child_process";
import type { RuntimeProbe } from "@omega/contracts";

/** CLI runtimes probed by invoking `<cmd> --version`; the gpt harness probes its own auth. */
type CliRuntimeId = "claude" | "codex";

const COMMANDS: Record<CliRuntimeId, string> = {
  claude: "claude",
  codex: "codex",
};

const PROBE_TIMEOUT_MS = 5_000;

/**
 * Probe a runtime by actually invoking `<cmd> --version` and requiring exit 0
 * (SYSTEM_DESIGN §5). PATH presence alone is not enough: the vendored codex
 * binary can be missing while the wrapper still resolves.
 */
export function probeRuntime(id: CliRuntimeId): Promise<RuntimeProbe> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (probe: RuntimeProbe): void => {
      if (settled) return;
      settled = true;
      resolve(probe);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(COMMANDS[id], ["--version"], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      done({ id, available: false, version: null, error: messageOf(err) });
      return;
    }

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      done({
        id,
        available: false,
        version: null,
        error: `probe timed out after ${PROBE_TIMEOUT_MS}ms`,
      });
    }, PROBE_TIMEOUT_MS);

    child.on("error", (err) => {
      clearTimeout(timer);
      done({ id, available: false, version: null, error: messageOf(err) });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        const first = (stdout.trim() || stderr.trim()).split("\n")[0];
        done({ id, available: true, version: first ?? null, error: null });
      } else {
        const raw = stderr.trim() || stdout.trim() || `exited with code ${code}`;
        done({ id, available: false, version: null, error: firstLine(raw) });
      }
    });
  });
}

function messageOf(err: unknown): string {
  return firstLine(err instanceof Error ? err.message : String(err));
}

/** Probes surface the first line: the reason, not a stack trace. */
function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? "";
}
