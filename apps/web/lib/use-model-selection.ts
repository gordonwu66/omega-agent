"use client";

import { useEffect, useMemo, useState } from "react";
import type { ModelOption, RuntimeId, Runtimes } from "@omega/contracts";

/** "" means "runtime default" — the server omits the flag and the runtime decides. */
export interface ModelSelection {
  models: ModelOption[];
  model: string;
  setModel: (model: string) => void;
  efforts: string[];
  effort: string;
  setEffort: (effort: string) => void;
  /** What "default" resolves to, for labels. */
  defaultModel: string | null;
  defaultEffort: string | null;
  /** Fields for startThreadTurn. */
  request: { model?: string; effort?: string };
}

const storageKey = (runtime: RuntimeId) => `omega:model-selection:${runtime}`;

function load(runtime: RuntimeId): { model: string; effort: string } {
  try {
    const raw = window.localStorage.getItem(storageKey(runtime));
    const parsed = raw ? (JSON.parse(raw) as { model?: unknown; effort?: unknown }) : {};
    return {
      model: typeof parsed.model === "string" ? parsed.model : "",
      effort: typeof parsed.effort === "string" ? parsed.effort : "",
    };
  } catch {
    return { model: "", effort: "" };
  }
}

/**
 * Model + effort picked in the composer, remembered per runtime in
 * localStorage. Stale picks (a model that left the catalog, an effort the new
 * model does not accept) fall back to the runtime default.
 */
export function useModelSelection(runtimes: Runtimes, runtime: RuntimeId): ModelSelection {
  const info = runtimes.find((r) => r.id === runtime);
  const models = useMemo(() => info?.models ?? [], [info]);
  const [picked, setPicked] = useState<{ runtime: RuntimeId; model: string; effort: string }>({
    runtime,
    model: "",
    effort: "",
  });

  // Hydrate after mount (localStorage is client-only) and on runtime switch.
  useEffect(() => {
    setPicked({ runtime, ...load(runtime) });
  }, [runtime]);

  const current = picked.runtime === runtime ? picked : { runtime, model: "", effort: "" };
  const model = models.some((m) => m.id === current.model) ? current.model : "";

  const defaultModel = info?.defaultModel ?? null;
  const resolved = models.find((m) => m.id === (model || defaultModel));
  const efforts = resolved?.efforts ?? [...new Set(models.flatMap((m) => m.efforts))];
  const effort = efforts.includes(current.effort) ? current.effort : "";
  const defaultEffort = (model ? resolved?.defaultEffort : info?.defaultEffort ?? resolved?.defaultEffort) ?? null;

  const save = (next: { model: string; effort: string }) => {
    setPicked({ runtime, ...next });
    try {
      window.localStorage.setItem(storageKey(runtime), JSON.stringify(next));
    } catch {
      // storage unavailable: the pick still applies for this session
    }
  };

  return {
    models,
    model,
    setModel: (m) => save({ model: m, effort }),
    efforts,
    effort,
    setEffort: (e) => save({ model, effort: e }),
    defaultModel,
    defaultEffort,
    request: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) },
  };
}
