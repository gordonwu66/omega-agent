import { judgeSettingsSchema, type JudgeSettings, type Scorer } from "@omega/contracts";
import { getSetting, setSetting, type Db } from "@omega/db";
import { env } from "./env.js";

/**
 * Runtime-editable server settings. The DB (`app_settings`) is the source of
 * truth once written; absent keys fall back to the env defaults. Loaded at
 * boot and kept in memory so the hot loop (the harness) reads it synchronously.
 */

const GPT_MAX_ITERATIONS_KEY = "gpt.maxIterations";
const JUDGE_KEY = "judge";

let gptMaxIterations = env.gptMaxIterations;
let judgeSettings: JudgeSettings = { runtime: "claude", model: null };

export function getJudgeSettings(): JudgeSettings {
  return judgeSettings;
}

export async function setJudgeSettings(sql: Db, value: JudgeSettings): Promise<void> {
  await setSetting(sql, JUDGE_KEY, value);
  judgeSettings = value;
}

export function resolveJudge(scorer: Extract<Scorer, { type: "judge" }>, defaults: JudgeSettings) {
  // Existing cases that pin only a model implicitly selected Claude.
  const runtime = scorer.runtime ?? (scorer.model ? "claude" : defaults.runtime);
  const preferredModel = runtime === defaults.runtime ? defaults.model : null;
  const model = scorer.model ?? preferredModel ?? (runtime === "claude" ? "haiku" : undefined);
  return { runtime, model };
}

export function getGptMaxIterations(): number {
  return gptMaxIterations;
}

export async function loadSettings(sql: Db): Promise<void> {
  try {
    const stored = Number(await getSetting(sql, GPT_MAX_ITERATIONS_KEY));
    if (Number.isInteger(stored) && stored > 0) gptMaxIterations = stored;
    const judge = judgeSettingsSchema.safeParse(await getSetting(sql, JUDGE_KEY));
    if (judge.success) judgeSettings = judge.data;
  } catch {
    /* table not migrated yet — keep the env default */
  }
}

export async function setGptMaxIterations(sql: Db, value: number): Promise<number> {
  if (!Number.isInteger(value) || value < 1 || value > 1000) {
    throw new Error("gpt.maxIterations must be an integer between 1 and 1000");
  }
  await setSetting(sql, GPT_MAX_ITERATIONS_KEY, value);
  gptMaxIterations = value;
  return gptMaxIterations;
}
