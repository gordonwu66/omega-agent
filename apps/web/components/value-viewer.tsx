"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CodeBlock } from "@/components/code-block";
import { cn } from "@/lib/utils";

/**
 * ValueViewer (WORKFLOW_UI.md — component boundaries): preview, raw value, and
 * copy for a run's result (and any other JSON-ish value). The preview picks a
 * renderer from the value's shape so Markdown reads as a document, JSON objects
 * expand as fields, repeated records become a table, source/patches highlight
 * (with unified diffs), and anything else falls back to a formatted raw value.
 * The original value is always reachable through the JSON toggle and Copy.
 */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function rawValueText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function looksLikeDiff(s: string): boolean {
  return (
    /^diff --git /m.test(s) ||
    (/^--- /m.test(s) && /^\+\+\+ /m.test(s) && /^@@ /m.test(s))
  );
}

function looksLikeMarkdown(s: string): boolean {
  return (
    /^#{1,6}\s+\S/m.test(s) ||
    /```/.test(s) ||
    /^\s*[-*]\s+\S/m.test(s) ||
    /\*\*[^*\n]+\*\*/.test(s) ||
    /\[[^\]\n]+\]\([^)\n]+\)/.test(s)
  );
}

function detectCodeLanguage(s: string): string | null {
  if (/^\s*(def|class)\s+\w+.*:\s*$/m.test(s) || /^\s*from\s+\S+\s+import\s/m.test(s)) return "python";
  if (
    /^\s*(import|export)\s.+from\s+['"]/m.test(s) ||
    /\b(const|let|var)\s+\w+\s*=/.test(s) ||
    /=>\s*[{(]/.test(s) ||
    /^\s*(async\s+)?function\s+\w*\s*\(/m.test(s)
  ) {
    return /\b(interface|type)\s+\w+/.test(s) ? "typescript" : "javascript";
  }
  if (/^\s*#!/m.test(s)) return "bash";
  return null;
}

export type PreviewKind = "diff" | "markdown" | "code" | "text" | "object" | "records" | "raw";

export function previewKindOf(value: unknown): PreviewKind {
  if (typeof value === "string") {
    if (looksLikeDiff(value)) return "diff";
    if (looksLikeMarkdown(value)) return "markdown";
    if (detectCodeLanguage(value)) return "code";
    return "text";
  }
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(isPlainObject)) return "records";
    return "raw";
  }
  if (isPlainObject(value)) return "object";
  return "raw";
}

function formatScalar(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function DiffPreview({ text }: { text: string }) {
  const lines = useMemo(() => text.split("\n"), [text]);
  return (
    <pre className="max-h-[560px] overflow-auto rounded-lg border border-border bg-muted/30 py-2 font-mono text-xs leading-relaxed">
      <code className="block">
        {lines.map((line, i) => {
          const added = line.startsWith("+") && !line.startsWith("+++");
          const removed = line.startsWith("-") && !line.startsWith("---");
          const hunk = line.startsWith("@@");
          const meta =
            line.startsWith("diff ") ||
            line.startsWith("index ") ||
            line.startsWith("--- ") ||
            line.startsWith("+++ ");
          return (
            <span
              key={i}
              className={cn(
                "block whitespace-pre-wrap break-words px-3",
                added && "bg-success/10 text-success",
                removed && "bg-destructive/10 text-destructive",
                hunk && "bg-muted/60 text-muted-foreground",
                meta && "text-muted-foreground",
              )}
            >
              {line || " "}
            </span>
          );
        })}
      </code>
    </pre>
  );
}

function RecordsTable({ records }: { records: Record<string, unknown>[] }) {
  const columns = useMemo(() => {
    const seen: string[] = [];
    for (const row of records) {
      for (const key of Object.keys(row)) if (!seen.includes(key)) seen.push(key);
    }
    return seen;
  }, [records]);

  if (columns.length === 0) {
    return <p className="text-sm text-muted-foreground">(empty records)</p>;
  }

  return (
    <div className="max-h-[560px] overflow-auto rounded-lg border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            {columns.map((col) => (
              <TableHead key={col} className="font-mono text-xs">
                {col}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {records.map((row, i) => (
            <TableRow key={i}>
              {columns.map((col) => {
                const cell = row[col];
                const text = isPlainObject(cell) || Array.isArray(cell) ? JSON.stringify(cell) : formatScalar(cell);
                const long = text.length > 120;
                return (
                  <TableCell
                    key={col}
                    title={long ? text : undefined}
                    className={cn("max-w-[320px] align-top text-xs", long ? "truncate" : "whitespace-pre-wrap break-words")}
                  >
                    {cell === undefined ? "–" : text}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Recursive expandable fields for a JSON object. */
export function JsonFields({ value, depth = 0 }: { value: Record<string, unknown>; depth?: number }) {
  const entries = Object.entries(value);
  if (entries.length === 0) {
    return <p className="px-3 py-2 text-sm text-muted-foreground">(empty object)</p>;
  }
  return (
    <div className="flex flex-col divide-y divide-border/60 overflow-hidden rounded-lg border border-border">
      {entries.map(([name, field]) => (
        <JsonField key={name} name={name} value={field} depth={depth} />
      ))}
    </div>
  );
}

function JsonField({ name, value, depth }: { name: string; value: unknown; depth: number }) {
  const expandable = isPlainObject(value) || Array.isArray(value);
  if (!expandable) {
    const text = formatScalar(value);
    return (
      <div className="flex items-start justify-between gap-4 px-3 py-2 text-sm">
        <span className="shrink-0 font-mono text-xs text-muted-foreground">{name}</span>
        <span
          className={cn(
            "min-w-0 whitespace-pre-wrap break-words text-right font-mono text-xs",
            text.length > 200 && "max-h-40 overflow-auto text-left",
          )}
        >
          {text === "" ? <span className="text-muted-foreground">(empty)</span> : text}
        </span>
      </div>
    );
  }
  const summary = Array.isArray(value)
    ? `[${value.length} item${value.length === 1 ? "" : "s"}]`
    : `{${Object.keys(value).length} field${Object.keys(value).length === 1 ? "" : "s"}}`;
  const records =
    Array.isArray(value) && value.length > 0 && value.every(isPlainObject)
      ? (value as Record<string, unknown>[])
      : null;
  return (
    <details open={depth < 1} className="group">
      <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-sm">
        <span className="font-mono text-xs text-muted-foreground">{name}</span>
        <span className="font-mono text-[10px] text-muted-foreground">{summary}</span>
      </summary>
      <div className="border-t border-border/60 px-3 py-2">
        {isPlainObject(value) ? (
          <JsonFields value={value} depth={depth + 1} />
        ) : records ? (
          <RecordsTable records={records} />
        ) : (
          <pre className="max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-3 font-mono text-xs">
            {JSON.stringify(value, null, 2)}
          </pre>
        )}
      </div>
    </details>
  );
}

/** The type-aware preview body, without the Preview/JSON toggle or Copy action. */
export function ValuePreview({ value, className }: { value: unknown; className?: string }) {
  const kind = previewKindOf(value);

  switch (kind) {
    case "diff":
      return <DiffPreview text={value as string} />;
    case "markdown":
      return <CodeBlock code={value as string} path="result.md" className={cn("max-h-[560px]", className)} />;
    case "code":
      return (
        <CodeBlock
          code={value as string}
          language={detectCodeLanguage(value as string) ?? undefined}
          className={cn("max-h-[560px]", className)}
        />
      );
    case "text": {
      const text = value as string;
      if (!text) return <p className="text-sm text-muted-foreground">(empty output)</p>;
      return (
        <div
          className={cn(
            "max-h-[560px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-4 text-sm leading-relaxed",
            className,
          )}
        >
          {text}
        </div>
      );
    }
    case "object":
      return (
        <div className={cn("max-h-[560px] overflow-auto", className)}>
          <JsonFields value={value as Record<string, unknown>} />
        </div>
      );
    case "records":
      return <RecordsTable records={value as Record<string, unknown>[]} />;
    case "raw":
    default: {
      const raw = rawValueText(value);
      if (raw === "") return <p className="text-sm text-muted-foreground">(no value)</p>;
      return (
        <pre
          className={cn(
            "max-h-[560px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-4 font-mono text-xs leading-relaxed",
            className,
          )}
        >
          {raw}
        </pre>
      );
    }
  }
}

/** Preview/raw toggle + copy, wrapping a type-aware preview of the value. */
export function ValueViewer({
  value,
  className,
  label = "result",
}: {
  value: unknown;
  className?: string;
  label?: string;
}) {
  const [mode, setMode] = useState<"preview" | "json">("preview");
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const raw = useMemo(() => rawValueText(value), [value]);
  const kind = previewKindOf(value);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  async function copy() {
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable: the JSON view still exposes the original value */
    }
  }

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-border p-0.5 text-xs">
          {(["preview", "json"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              aria-pressed={mode === m}
              className={cn(
                "rounded-md px-2.5 py-1 font-medium transition-colors",
                mode === m ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {m === "preview" ? "Preview" : "JSON"}
            </button>
          ))}
        </div>
        {mode === "preview" ? (
          <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">{kind}</span>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="ml-auto h-7 px-2 text-xs"
          onClick={() => void copy()}
          aria-label={`Copy ${label}`}
          title={`Copy original ${label}`}
        >
          {copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {mode === "json" ? (
        <pre className="max-h-[560px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-4 font-mono text-xs leading-relaxed">
          {raw || "(empty)"}
        </pre>
      ) : (
        <ValuePreview value={value} />
      )}
    </div>
  );
}
