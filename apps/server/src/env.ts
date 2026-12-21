import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

function expandHome(p: string): string {
  if (p === "~") return os.homedir();
  if (p.startsWith("~/")) return os.homedir() + p.slice(1);
  return p;
}

function intEnv(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

function listEnv(name: string, fallback: string[]): string[] {
  const raw = process.env[name];
  if (!raw) return fallback;
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

/** apps/server/src → repo root. */
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const omegaRoot = expandHome(process.env.OMEGA_ROOT ?? "~/Omega");

export const env = {
  port: Number(process.env.PORT ?? 8000),
  databaseUrl:
    process.env.DATABASE_URL ?? "postgres://postgres:omega@localhost:5432/omega",
  /** Runtime data root; deliberately outside the Omega repo (SYSTEM_DESIGN §3). */
  omegaRoot,
  /** Shared cwd for every chat thread without a picked folder. */
  workspaceDir: path.join(omegaRoot, "workspace"),
  /** Workflows are plain directories on disk: $OMEGA_ROOT/workflows/<name>/. */
  workflowsDir: path.join(omegaRoot, "workflows"),
  snapshotsDir: path.join(omegaRoot, ".omega", "snapshots"),
  repoRoot,
  /** Browser origins allowed to call REST + sockets: hosted web UI and the Electron shell. */
  webOrigins: listEnv("WEB_ORIGIN", ["http://localhost:3000", "omega://app"]),
  serverUrl: process.env.OMEGA_SERVER_URL ?? `http://localhost:${process.env.PORT ?? 8000}`,
  nodeEnv: process.env.NODE_ENV ?? "development",
  /** Concurrency caps (§6). Thread turns are interactive and not capped. */
  maxConcurrentRuns: intEnv("OMEGA_MAX_CONCURRENT_RUNS", 2),
  maxConcurrentSpans: intEnv("OMEGA_MAX_CONCURRENT_SPANS", 4),
  maxSpansPerRun: intEnv("OMEGA_MAX_SPANS_PER_RUN", 4),
  /** Claude print mode cannot answer permission prompts: the allowlist is the policy (§5). */
  claudeAllowedTools: listEnv("OMEGA_CLAUDE_ALLOWED_TOOLS", [
    "Read",
    "Write",
    "Edit",
    "Bash",
    "Glob",
    "Grep",
    "WebSearch",
    "WebFetch",
  ]),
  claudePermissionMode: process.env.OMEGA_CLAUDE_PERMISSION_MODE ?? "acceptEdits",
  codexSandbox: process.env.OMEGA_CODEX_SANDBOX ?? "workspace-write",
  /** In-process GPT harness (§5): auth source, model, and the hard iteration cap. */
  gptAuth: (process.env.OMEGA_GPT_AUTH ?? "auto") as "auto" | "chatgpt" | "api-key",
  /** Explicit model override; when unset the harness picks one that matches the auth source. */
  gptModel: process.env.OMEGA_GPT_MODEL ?? null,
  gptMaxIterations: intEnv("OMEGA_HARNESS_MAX_ITERATIONS", 40),
  openaiApiKey: process.env.OPENAI_API_KEY ?? null,
  codexAuthFile: path.join(expandHome(process.env.CODEX_HOME ?? "~/.codex"), "auth.json"),
} as const;
