import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ModelOption, RuntimeId } from "@omega/contracts";
import { env } from "../env.js";
import { describeGptAuth } from "../harness/auth.js";

/**
 * Model + effort catalog for the composer. Claude is a static alias list (the
 * CLI resolves aliases to the latest model). Codex and the GPT harness read
 * the codex CLI's own catalog cache (`$CODEX_HOME/models_cache.json`), so the
 * list tracks whatever the account can actually use.
 */

export interface RuntimeModels {
  models: ModelOption[];
  defaultModel: string | null;
  defaultEffort: string | null;
}

const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** Versioned model ids as shipped by the claude CLI (2.1.x). */
const CLAUDE_MODELS: ModelOption[] = [
  { id: "claude-fable-5-2", label: "Fable 5.2", description: null, efforts: CLAUDE_EFFORTS, defaultEffort: null },
  { id: "claude-opus-5-5", label: "Opus 5.5", description: null, efforts: CLAUDE_EFFORTS, defaultEffort: null },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5", description: null, efforts: CLAUDE_EFFORTS, defaultEffort: null },
  { id: "claude-haiku-5-5", label: "Haiku 5.5", description: null, efforts: CLAUDE_EFFORTS, defaultEffort: null },
];

/** Levels that switch codex into a special mode rather than just reasoning harder. */
const CODEX_SKIP_EFFORTS = new Set(["persistent"]);
/** The harness has no task delegation, so codex-only modes are dropped too. */
const GPT_SKIP_EFFORTS = new Set(["persistent", "ultra"]);

interface CachedModel {
  slug?: string;
  display_name?: string;
  description?: string;
  visibility?: string;
  supported_in_api?: boolean;
  default_reasoning_level?: string;
  supported_reasoning_levels?: { effort?: string }[];
}

const codexHome = () => path.dirname(env.codexAuthFile);

async function codexCatalog(): Promise<CachedModel[]> {
  const raw = await readFile(path.join(codexHome(), "models_cache.json"), "utf8").catch(() => null);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { models?: CachedModel[] };
    return (parsed.models ?? []).filter((m) => m.slug && m.visibility === "list");
  } catch {
    return [];
  }
}

async function codexConfig(): Promise<{ model: string | null; effort: string | null }> {
  const toml = await readFile(path.join(codexHome(), "config.toml"), "utf8").catch(() => "");
  return {
    model: /^\s*model\s*=\s*"([^"]+)"/m.exec(toml)?.[1] ?? null,
    effort: /^\s*model_reasoning_effort\s*=\s*"([^"]+)"/m.exec(toml)?.[1] ?? null,
  };
}

function toOption(m: CachedModel, skip: Set<string>): ModelOption {
  const efforts = (m.supported_reasoning_levels ?? [])
    .map((l) => l.effort)
    .filter((e): e is string => !!e && !skip.has(e));
  return {
    id: m.slug!,
    label: m.display_name ?? m.slug!,
    description: m.description ?? null,
    efforts,
    defaultEffort: m.default_reasoning_level ?? null,
  };
}

export async function runtimeModels(id: RuntimeId): Promise<RuntimeModels> {
  switch (id) {
    case "claude":
      return { models: CLAUDE_MODELS, defaultModel: null, defaultEffort: null };
    case "codex": {
      const [catalog, config] = await Promise.all([codexCatalog(), codexConfig()]);
      return {
        models: catalog.map((m) => toOption(m, CODEX_SKIP_EFFORTS)),
        defaultModel: config.model,
        defaultEffort: config.effort,
      };
    }
    case "gpt": {
      const [catalog, config, auth] = await Promise.all([codexCatalog(), codexConfig(), describeGptAuth()]);
      const apiKey = auth.detail === "api-key";
      const models = catalog
        .filter((m) => !apiKey || m.supported_in_api !== false)
        .map((m) => toOption(m, GPT_SKIP_EFFORTS));
      // Mirrors defaultGptModel(): env override, else codex's model for a ChatGPT login.
      const defaultModel = env.gptModel ?? (apiKey ? "gpt-5.1" : (config.model ?? "gpt-5.1-codex"));
      return { models, defaultModel, defaultEffort: "medium" };
    }
  }
}
