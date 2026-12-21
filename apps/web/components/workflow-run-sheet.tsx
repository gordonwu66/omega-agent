"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { WorkflowVersion } from "@omega/contracts";
import { fetchWorkflowFile, runWorkflow } from "@/lib/client-api";
import { FolderPicker } from "@/components/folder-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useFolder } from "@/lib/use-folder";
import {
  isJsonSchemaObject,
  sampleFromSchema,
  validateJsonSchema,
  type JsonSchema,
  type JsonSchemaObject,
} from "@/lib/json-schema";
import { cn } from "@/lib/utils";

/**
 * WorkflowRunSheet (WORKFLOW_UI.md — Run configuration): right-edge sheet with
 * the schema form / JSON editor, validation, and launch. Edits survive switching
 * between Form and JSON; "Run with changes" starts from a prior run's input and
 * shows the target revision when it differs from the original run.
 */

const INPUT_SCHEMA_PATH = "data/input.schema.json";
const MAX_RUNS = 50;

type FieldDraft = string | boolean;

function fieldsFromValue(value: unknown): Record<string, FieldDraft> {
  const out: Record<string, FieldDraft> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === "boolean") out[key] = raw;
    else if (typeof raw === "string") out[key] = raw;
    else if (raw !== null && raw !== undefined) out[key] = typeof raw === "object" ? JSON.stringify(raw) : String(raw);
  }
  return out;
}

function schemaTypeOf(prop: JsonSchema | undefined): string | undefined {
  if (!isJsonSchemaObject(prop)) return undefined;
  return Array.isArray(prop.type) ? prop.type[0] : prop.type;
}

function parseInputJson(
  raw: string,
): { ok: true; value: Record<string, unknown> | undefined } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: true, value: undefined };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `Not valid JSON: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: 'Input must be a JSON object, e.g. {"key": "value"}' };
  }
  return { ok: true, value: value as Record<string, unknown> };
}

function parseRuns(raw: string): { ok: true; value: number } | { ok: false; error: string } {
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return { ok: false, error: "Runs must be a whole number" };
  const value = Number(text);
  if (value < 1 || value > MAX_RUNS) return { ok: false, error: `Runs must be between 1 and ${MAX_RUNS}` };
  return { ok: true, value };
}

export interface WorkflowRunTarget {
  name: string;
  title: string | null;
  latestVersion: string | null;
}

export function WorkflowRunSheet({
  workflow,
  open,
  onOpenChange,
  onStarted,
  initialInput,
  initialVersion,
  initialRunId,
  revisions,
  variant = "sheet",
}: {
  workflow: WorkflowRunTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStarted?: (message: string) => void;
  /** Prefill from a prior run ("Run with changes"). */
  initialInput?: unknown;
  /** Revision the prefilled run executed at. */
  initialVersion?: string | null;
  initialRunId?: string | null;
  /** Revisions the target revision select can offer (latest first). */
  revisions?: WorkflowVersion[];
  /** "sheet" slides in from the right; "dialog" is centered. */
  variant?: "sheet" | "dialog";
}) {
  const [inputMode, setInputMode] = useState<"form" | "json">("json");
  const [inputText, setInputText] = useState("");
  const [fields, setFields] = useState<Record<string, FieldDraft>>({});
  const [schema, setSchema] = useState<JsonSchemaObject | null>(null);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [runs, setRuns] = useState("1");
  const [version, setVersion] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { folder, savedFolders, setFolder, removeFolder } = useFolder();
  const seededKey = useRef("");

  // A closed sheet forgets its seed so the next open starts fresh.
  useEffect(() => {
    if (!open) seededKey.current = "";
  }, [open]);

  // Reset the form whenever the sheet opens or the target/prior run changes.
  useEffect(() => {
    if (!open || !workflow) return;
    const key = `${workflow.name}:${initialRunId ?? ""}:${initialInput ? JSON.stringify(initialInput) : ""}`;
    if (seededKey.current === key) return;
    seededKey.current = key;
    setError(null);
    setBusy(false);
    setRuns("1");
    setVersion("");
    setAdvancedOpen(false);
    setSchemaError(null);
    const text = initialInput != null ? JSON.stringify(initialInput, null, 2) : "";
    setInputText(text);
    setFields(fieldsFromValue(initialInput));
    setInputMode("json");
    setSchema(null);

    let alive = true;
    void (async () => {
      try {
        const content = await fetchWorkflowFile(workflow.name, INPUT_SCHEMA_PATH);
        if (!alive) return;
        if (content.truncated || content.content == null) throw new Error("file is truncated or unreadable");
        const parsed: unknown = JSON.parse(content.content);
        if (!isJsonSchemaObject(parsed)) throw new Error("root must be a JSON Schema object");
        setSchema(parsed);
        setSchemaError(null);
        if (initialInput == null) {
          const sample = sampleFromSchema(parsed) ?? undefined;
          if (sample) {
            setInputText(JSON.stringify(sample, null, 2));
            setFields(fieldsFromValue(sample));
          }
        }
        setInputMode("form");
      } catch (err) {
        if (!alive) return;
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes("not found") || message.includes("ENOENT") || message.includes("404")) return;
        setSchemaError(`${INPUT_SCHEMA_PATH}: ${message} — schema not applied`);
      }
    })();
    return () => {
      alive = false;
    };
  }, [open, workflow, initialInput, initialRunId]);

  const schemaProps = useMemo<Record<string, JsonSchema>>(() => schema?.properties ?? {}, [schema]);
  const requiredKeys = useMemo(() => new Set(schema?.required ?? []), [schema]);
  const formMode = inputMode === "form" && schema !== null;

  const formDraft = useMemo(() => {
    const out: Record<string, unknown> = {};
    const errors: string[] = [];
    for (const [key, prop] of Object.entries(schemaProps)) {
      const raw = fields[key];
      if (raw === undefined) continue;
      if (typeof raw === "boolean") {
        out[key] = raw;
        continue;
      }
      if (raw === "") continue;
      const t = schemaTypeOf(prop);
      if (t === "number" || t === "integer") {
        const n = Number(raw);
        if (!Number.isFinite(n) || (t === "integer" && !Number.isInteger(n))) {
          errors.push(`input.${key}: must be ${t === "integer" ? "an integer" : "a number"}`);
          continue;
        }
        out[key] = n;
      } else if (t === "array" || t === "object") {
        try {
          out[key] = JSON.parse(raw);
        } catch {
          errors.push(`input.${key}: must be valid JSON`);
        }
      } else {
        out[key] = raw;
      }
    }
    return { value: Object.keys(out).length ? out : undefined, errors };
  }, [fields, schemaProps]);

  const inputCheck = useMemo(() => {
    if (formMode) {
      return formDraft.errors.length
        ? ({ ok: false, error: formDraft.errors.join("; ") } as const)
        : ({ ok: true, value: formDraft.value } as const);
    }
    return parseInputJson(inputText);
  }, [formMode, formDraft, inputText]);

  const schemaErrors = useMemo(
    () => (inputCheck.ok && schema ? validateJsonSchema(inputCheck.value ?? {}, schema) : []),
    [inputCheck, schema],
  );
  const fieldErrors = useMemo(
    () => (formMode ? [...formDraft.errors, ...schemaErrors] : schemaErrors),
    [formMode, formDraft.errors, schemaErrors],
  );
  const isFieldError = (e: string, key: string) =>
    e.startsWith(`input.${key}:`) || e.startsWith(`input.${key}.`) || e.startsWith(`input.${key}[`);
  const errorsForField = (key: string) => fieldErrors.filter((e) => isFieldError(e, key));
  const unfieldedErrors = useMemo(
    () =>
      formMode
        ? fieldErrors.filter((e) => !Object.keys(schemaProps).some((k) => isFieldError(e, k)))
        : fieldErrors,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [formMode, fieldErrors, schemaProps],
  );
  const runsCheck = useMemo(() => parseRuns(runs), [runs]);

  function setField(key: string, value: FieldDraft | undefined) {
    setFields((prev) => {
      const next = { ...prev };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  }

  function switchInputMode(next: "form" | "json") {
    if (next === inputMode) return;
    setError(null);
    if (next === "json") {
      const draft: Record<string, unknown> = {};
      for (const [key, prop] of Object.entries(schemaProps)) {
        const raw = fields[key];
        if (raw === undefined) continue;
        if (typeof raw === "boolean") {
          draft[key] = raw;
          continue;
        }
        if (raw === "") continue;
        const t = schemaTypeOf(prop);
        if (t === "number" || t === "integer") {
          const n = Number(raw);
          if (Number.isFinite(n)) draft[key] = n;
        } else if (t === "array" || t === "object") {
          try {
            draft[key] = JSON.parse(raw);
          } catch {
            /* drop invalid JSON field when leaving form mode */
          }
        } else {
          draft[key] = raw;
        }
      }
      if (Object.keys(draft).length) setInputText(JSON.stringify(draft, null, 2));
    } else {
      const parsed = parseInputJson(inputText);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      setFields(fieldsFromValue(parsed.value));
    }
    setInputMode(next);
  }

  if (!workflow) return null;

  const targetVersion = version || workflow.latestVersion || null;
  const versionDiffers = Boolean(initialVersion && targetVersion && !targetVersion.startsWith(initialVersion.slice(0, 7)) && !initialVersion.startsWith(targetVersion.slice(0, 7)));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!workflow) return;
    if (!inputCheck.ok) {
      setError(inputCheck.error);
      return;
    }
    if (schemaErrors.length) {
      setError(schemaErrors.join("; "));
      return;
    }
    if (!runsCheck.ok) {
      setError(runsCheck.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const out = await runWorkflow(workflow.name, {
        input: inputCheck.value,
        runs: runsCheck.value,
        ...(version ? { version } : {}),
        ...(folder ? { workDir: folder } : {}),
      });
      onOpenChange(false);
      onStarted?.(
        `Started ${out.runIds.length} run${out.runIds.length === 1 ? "" : "s"} for ${workflow.title?.trim() || workflow.name}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          variant === "sheet"
            ? "left-auto right-0 top-0 h-full max-h-dvh w-full max-w-md translate-x-0 translate-y-0 grid-rows-[auto_1fr] overflow-y-auto rounded-none rounded-l-xl border-y-0 border-r-0"
            : "max-h-[85vh] max-w-lg grid-rows-[auto_1fr] overflow-y-auto",
        )}
      >
        <DialogHeader>
          <DialogTitle>Run workflow</DialogTitle>
          <DialogDescription className="flex flex-wrap items-center gap-2">
            <span>{workflow.title?.trim() || workflow.name}</span>
            {targetVersion ? <span className="font-mono">@ {targetVersion.slice(0, 7)}</span> : null}
            {initialRunId ? (
              <span className="w-full text-[10px]">Starting from run {initialRunId.slice(0, 8)}&apos;s input</span>
            ) : null}
            {versionDiffers ? (
              <span className="w-full text-[10px] text-warning">
                Target revision {targetVersion?.slice(0, 7)} differs from the original run&apos;s {initialVersion?.slice(0, 7)}
              </span>
            ) : null}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor="run-input" className="text-xs">
                Input
              </Label>
              {schema ? (
                <div className="inline-flex rounded-lg border border-border p-0.5 text-xs">
                  {(["form", "json"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => switchInputMode(m)}
                      className={cn(
                        "rounded-md px-2.5 py-0.5 font-medium transition-colors",
                        inputMode === m ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {m === "form" ? "Form" : "JSON"}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {formMode ? (
              Object.keys(schemaProps).length === 0 ? (
                <p className="text-xs text-muted-foreground">This workflow&apos;s input schema declares no properties.</p>
              ) : (
                <div className="flex flex-col gap-3">
                  {Object.entries(schemaProps).map(([key, prop]) => {
                    const p = isJsonSchemaObject(prop) ? prop : {};
                    const t = schemaTypeOf(prop);
                    const required = requiredKeys.has(key);
                    const raw = fields[key];
                    const errs = errorsForField(key);
                    const invalid = errs.length > 0;
                    const id = `sheet-input-${key}`;
                    return (
                      <div key={key} className="flex flex-col gap-1.5">
                        <Label htmlFor={id} className="text-xs">
                          {p.title ?? key}
                          {required ? (
                            <span className="text-destructive"> *</span>
                          ) : (
                            <span className="font-normal text-muted-foreground"> (optional)</span>
                          )}
                        </Label>
                        {p.enum?.length ? (
                          <Select
                            value={typeof raw === "string" && raw !== "" ? raw : "__unset__"}
                            onValueChange={(v) => setField(key, v === "__unset__" ? undefined : v)}
                          >
                            <SelectTrigger id={id} className={cn(invalid && "border-destructive")} aria-invalid={invalid}>
                              <SelectValue placeholder="Select…" />
                            </SelectTrigger>
                            <SelectContent>
                              {!required ? <SelectItem value="__unset__">—</SelectItem> : null}
                              {p.enum.map((opt) => (
                                <SelectItem key={String(opt)} value={String(opt)}>
                                  {String(opt)}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : t === "boolean" ? (
                          <div className="flex items-center gap-2 pt-1">
                            <input
                              id={id}
                              type="checkbox"
                              className="size-4 accent-primary"
                              checked={raw === true}
                              onChange={(e) => setField(key, e.target.checked)}
                            />
                            <span className="text-xs text-muted-foreground">{p.description ?? "true / false"}</span>
                          </div>
                        ) : t === "number" || t === "integer" ? (
                          <Input
                            id={id}
                            className={cn("font-mono text-xs", invalid && "border-destructive")}
                            aria-invalid={invalid}
                            inputMode={t === "integer" ? "numeric" : "decimal"}
                            placeholder={t === "integer" ? "0" : "0.0"}
                            value={typeof raw === "string" ? raw : ""}
                            onChange={(e) => setField(key, e.target.value)}
                          />
                        ) : (
                          <Textarea
                            id={id}
                            rows={t === "array" || t === "object" ? 2 : 2}
                            className={cn("text-xs", (t === "array" || t === "object") && "font-mono", invalid && "border-destructive")}
                            aria-invalid={invalid}
                            placeholder={t === "array" ? "[]" : t === "object" ? "{}" : (p.description ?? "")}
                            value={typeof raw === "string" ? raw : ""}
                            onChange={(e) => setField(key, e.target.value)}
                          />
                        )}
                        {p.description && t !== "boolean" ? (
                          <p className="text-xs text-muted-foreground">{p.description}</p>
                        ) : null}
                        {errs.map((err) => (
                          <p key={err} className="text-xs text-destructive">
                            {err}
                          </p>
                        ))}
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              <>
                <Textarea
                  id="run-input"
                  rows={10}
                  className={cn("font-mono text-xs", !inputCheck.ok && "border-destructive")}
                  aria-invalid={!inputCheck.ok}
                  placeholder='{"key": "value"}'
                  value={inputText}
                  onChange={(e) => setInputText(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">Leave empty to run with no input.</p>
              </>
            )}
          </div>

          {schemaError ? <p className="text-xs text-warning">{schemaError}</p> : null}
          {!inputCheck.ok && !formMode ? <p className="text-xs text-destructive">{inputCheck.error}</p> : null}
          {unfieldedErrors.map((e) => (
            <p key={e} className="text-xs text-destructive">
              {e}
            </p>
          ))}

          <details
            className="rounded-lg border border-border px-3 py-2"
            open={advancedOpen}
            onToggle={(e) => setAdvancedOpen((e.currentTarget as HTMLDetailsElement).open)}
          >
            <summary className="cursor-pointer text-xs font-medium">Advanced options</summary>
            <div className="mt-3 flex flex-col gap-3 pt-3">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="run-count" className="text-xs">
                  Runs
                </Label>
                <Input
                  id="run-count"
                  className={cn("w-24", !runsCheck.ok && "border-destructive")}
                  aria-invalid={!runsCheck.ok}
                  inputMode="numeric"
                  value={runs}
                  onChange={(e) => setRuns(e.target.value)}
                />
                {!runsCheck.ok ? <p className="text-xs text-destructive">{runsCheck.error}</p> : null}
              </div>
              {revisions && revisions.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="run-version" className="text-xs">
                    Target revision
                  </Label>
                  <Select value={version || "__latest__"} onValueChange={(v) => setVersion(v === "__latest__" ? "" : v)}>
                    <SelectTrigger id="run-version" className="text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__latest__">
                        Latest{workflow.latestVersion ? ` · ${workflow.latestVersion.slice(0, 7)}` : ""}
                      </SelectItem>
                      {revisions.map((v) => (
                        <SelectItem key={v.sha} value={v.sha}>
                          {v.shortSha} · {v.message.slice(0, 40)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="flex flex-col gap-1.5">
                <Label className="text-xs">Working folder</Label>
                <div className="[&>button]:rounded-lg [&>button]:border-b">
                  <FolderPicker value={folder} saved={savedFolders} onChange={setFolder} onRemove={removeFolder} />
                </div>
              </div>
            </div>
          </details>

          {error ? <p className="text-xs text-destructive">{error}</p> : null}
          <DialogFooter className="mt-auto">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={busy || !inputCheck.ok || schemaErrors.length > 0 || !runsCheck.ok}>
              {busy ? "Starting…" : "Run"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
