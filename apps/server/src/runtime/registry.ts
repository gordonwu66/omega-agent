import type { RunRuntimeId, RuntimeEvent } from "@omega/contracts";
import { listPricing, type Db, type PricingRow } from "@omega/db";
import { ClaudeRuntime } from "./claude.js";
import { CodexRuntime } from "./codex.js";
import { FakeRuntime } from "./fake.js";
import { GptRuntime } from "../harness/gpt.js";
import type { AgentRuntime } from "./types.js";

export const runtimes: Record<RunRuntimeId, AgentRuntime> = {
  claude: new ClaudeRuntime(),
  codex: new CodexRuntime(),
  gpt: new GptRuntime(),
  fake: new FakeRuntime(),
};

export function getRuntime(id: string): AgentRuntime {
  const rt = runtimes[id as RunRuntimeId];
  if (!rt) throw new Error(`unknown runtime "${id}"`);
  return rt;
}

// ---------------------------------------------------------------------------
// Computed cost for tokens-only runtimes (SYSTEM_DESIGN §5, §10)
// ---------------------------------------------------------------------------

let pricingCache: { at: number; rows: Map<string, PricingRow> } | null = null;

async function pricing(sql: Db): Promise<Map<string, PricingRow>> {
  if (pricingCache && Date.now() - pricingCache.at < 30_000) return pricingCache.rows;
  const rows = await listPricing(sql);
  pricingCache = { at: Date.now(), rows: new Map(rows.map((r) => [r.model, r])) };
  return pricingCache.rows;
}

/**
 * Fill `costUsd` on a `run.usage` from a tokens-only runtime. Unknown model →
 * cost stays absent ("unknown"), never estimated (§5).
 */
export async function enrichUsage(sql: Db, runtimeId: string, ev: RuntimeEvent): Promise<RuntimeEvent> {
  if (ev.type !== "run.usage" || ev.costUsd !== undefined) return ev;
  if (getRuntime(runtimeId).capabilities.usageReporting !== "tokens-only" || !ev.model) return ev;
  const p = (await pricing(sql)).get(ev.model);
  if (!p) return ev;
  const cost =
    (ev.inputTokens * p.inputPerMtok +
      ev.outputTokens * p.outputPerMtok +
      (ev.cacheReadTokens ?? 0) * (p.cacheReadPerMtok ?? p.inputPerMtok) +
      (ev.cacheCreationTokens ?? 0) * (p.cacheCreationPerMtok ?? p.inputPerMtok)) /
    1_000_000;
  return { ...ev, costUsd: cost, costSource: "computed" };
}
