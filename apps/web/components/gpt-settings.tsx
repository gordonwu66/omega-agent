"use client";

import { useState } from "react";
import { updateSettings } from "@/lib/client-api";
import { KV } from "@/components/kv";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Meta-agent harness settings — the iteration cap is editable at runtime. */
export function GptSettings({
  model,
  auth,
  maxIterations,
}: {
  model: string | null;
  auth: string;
  maxIterations: number;
}) {
  const [value, setValue] = useState(String(maxIterations));
  const [saved, setSaved] = useState(maxIterations);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 1000) {
      setStatus("Enter an integer between 1 and 1000.");
      return;
    }
    setBusy(true);
    setStatus(null);
    try {
      const res = (await updateSettings({ gpt: { maxIterations: n } })) as {
        gpt?: { maxIterations?: number };
      };
      const next = res?.gpt?.maxIterations ?? n;
      setSaved(next);
      setValue(String(next));
      setStatus("Saved");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <KV label="model">{model ?? "default"}</KV>
      <KV label="auth">{auth}</KV>
      <div className="flex flex-wrap items-center gap-2 pt-2">
        <label htmlFor="gpt-max-iterations" className="font-mono text-xs text-muted-foreground">
          iteration limit
        </label>
        <Input
          id="gpt-max-iterations"
          type="number"
          min={1}
          max={1000}
          className="w-24"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setStatus(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
          }}
        />
        <Button type="button" size="sm" disabled={busy || Number(value) === saved} onClick={() => void save()}>
          Save
        </Button>
        {status ? (
          <span className={status === "Saved" ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>
            {status}
          </span>
        ) : null}
      </div>
      <p className="pt-3 text-xs text-muted-foreground">
        Max model calls per meta-agent turn (default 40; env fallback OMEGA_HARNESS_MAX_ITERATIONS). Applies to the
        next turn; hitting it fails the run explicitly rather than truncating.
      </p>
    </div>
  );
}
