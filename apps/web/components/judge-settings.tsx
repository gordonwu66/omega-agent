"use client";

import { useState } from "react";
import type { JudgeSettings, Runtimes } from "@omega/contracts";
import { updateSettings } from "@/lib/client-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export function JudgeSettingsForm({ initial, runtimes }: { initial: JudgeSettings; runtimes: Runtimes }) {
  const [saved, setSaved] = useState(initial);
  const [runtime, setRuntime] = useState(initial.runtime);
  const [model, setModel] = useState(initial.model);
  const [editingCustom, setEditingCustom] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const info = runtimes.find((r) => r.id === runtime);
  const models = info?.models ?? [];
  const custom = editingCustom || (model !== null && !models.some((m) => m.id === model));
  const defaultLabel = runtime === "claude"
    ? "Haiku (default)"
    : info?.defaultModel ? `Default (${info.defaultModel})` : "Codex default";
  const selected = custom ? "custom" : model === null ? "default" : `model:${model}`;
  const value = model === null ? null : model.trim();
  const changed = runtime !== saved.runtime || value !== saved.model;

  async function save() {
    setBusy(true);
    setStatus(null);
    try {
      const { judge } = await updateSettings({ judge: { runtime, model: value } });
      setSaved(judge);
      setModel(judge.model);
      setEditingCustom(false);
      setStatus("Saved");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="judge-runtime">Runtime</Label>
          <Select
            disabled={busy}
            value={runtime}
            onValueChange={(next) => {
              if (next !== "claude" && next !== "codex") return;
              setRuntime(next);
              setModel(next === saved.runtime ? saved.model : null);
              setEditingCustom(false);
              setStatus(null);
            }}
          >
            <SelectTrigger id="judge-runtime"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="claude">Claude</SelectItem>
              <SelectItem value="codex">Codex</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="min-w-0 space-y-1.5">
          <Label htmlFor="judge-model">Model</Label>
          <Select
            disabled={busy}
            value={selected}
            onValueChange={(next) => {
              setEditingCustom(next === "custom");
              setModel(next === "default" ? null : next === "custom" ? "" : next.slice("model:".length));
              setStatus(null);
            }}
          >
            <SelectTrigger id="judge-model"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="default">{defaultLabel}</SelectItem>
              {models.map((m) => <SelectItem key={m.id} value={`model:${m.id}`}>{m.label}</SelectItem>)}
              <SelectItem value="custom">Custom model ID</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button type="button" disabled={busy || !changed || value === ""} onClick={() => void save()}>
          {busy ? "Saving…" : "Save"}
        </Button>
      </div>
      {custom ? (
        <Input
          aria-label="Custom judge model ID"
          placeholder="Enter a model ID supported by this runtime"
          maxLength={200}
          disabled={busy}
          value={model ?? ""}
          onChange={(e) => {
            setModel(e.target.value);
            setStatus(null);
          }}
        />
      ) : null}
      {info?.available === false ? (
        <p className="text-xs text-destructive">This runtime is unavailable. Judge calls will fail until it is available.</p>
      ) : null}
      {status ? (
        <p role="status" className={status === "Saved" ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>
          {status}
        </p>
      ) : null}
    </div>
  );
}
