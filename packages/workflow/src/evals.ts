/**
 * Deterministic scorers and the judge prompt (IDEA.md, Fitness). Scores are
 * 0..1; each scorer writes its own score tagged by source.
 */

export type DeterministicScorer =
  | { type: "exact"; path?: string; name?: string }
  | { type: "contains"; value: string; path?: string; caseSensitive?: boolean; name?: string }
  | { type: "regex"; pattern: string; flags?: string; path?: string; name?: string }
  | { type: "fields"; fields: string[]; name?: string };

export interface ScoreResult {
  value: number;
  note: string;
}

export function getPath(value: unknown, path?: string): unknown {
  if (!path) return value;
  let cur: any = value;
  for (const key of path.split(".")) {
    if (cur == null) return undefined;
    cur = cur[key];
  }
  return cur;
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as any)[k], (b as any)[k]));
}

function asText(v: unknown): string {
  if (typeof v === "string") return v;
  if (v && typeof v === "object" && "text" in v && typeof (v as any).text === "string") return (v as any).text;
  return JSON.stringify(v) ?? "";
}

export function scorerName(s: { type: string; name?: string }): string {
  return s.name ?? s.type;
}

export function scoreDeterministic(scorer: DeterministicScorer, output: unknown, expected: unknown): ScoreResult {
  switch (scorer.type) {
    case "exact": {
      const got = getPath(output, scorer.path);
      const want = getPath(expected, scorer.path);
      const ok = deepEqual(got, want) || (typeof want === "string" && asText(got).trim() === want.trim());
      return { value: ok ? 1 : 0, note: ok ? "exact match" : `expected ${trim(JSON.stringify(want))}, got ${trim(JSON.stringify(got))}` };
    }
    case "contains": {
      const hay = asText(getPath(output, scorer.path));
      const ok = scorer.caseSensitive ? hay.includes(scorer.value) : hay.toLowerCase().includes(scorer.value.toLowerCase());
      return { value: ok ? 1 : 0, note: ok ? `contains "${scorer.value}"` : `missing "${scorer.value}"` };
    }
    case "regex": {
      const hay = asText(getPath(output, scorer.path));
      const ok = new RegExp(scorer.pattern, scorer.flags).test(hay);
      return { value: ok ? 1 : 0, note: ok ? `matches /${scorer.pattern}/` : `no match for /${scorer.pattern}/` };
    }
    case "fields": {
      const misses: string[] = [];
      let hits = 0;
      for (const f of scorer.fields) {
        if (deepEqual(getPath(output, f), getPath(expected, f))) hits += 1;
        else misses.push(f);
      }
      return {
        value: hits / scorer.fields.length,
        note: misses.length ? `mismatched: ${misses.join(", ")}` : "all fields match",
      };
    }
  }
}

function trim(s: string | undefined, n = 160): string {
  if (!s) return String(s);
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

export function judgePrompt(args: { rubric: string; input: unknown; output: unknown; expected?: unknown }): string {
  return [
    "You are an evaluator. Score the OUTPUT of an automated workflow against the RUBRIC.",
    "Be strict and consistent: the same output must always get the same score.",
    "",
    "## RUBRIC",
    args.rubric.trim(),
    "",
    "## INPUT",
    "```json",
    JSON.stringify(args.input ?? null, null, 2),
    "```",
    ...(args.expected !== undefined
      ? ["", "## REFERENCE (an example of a good answer)", "```json", JSON.stringify(args.expected, null, 2), "```"]
      : []),
    "",
    "## OUTPUT",
    "```",
    typeof args.output === "string" ? args.output : JSON.stringify(args.output, null, 2),
    "```",
    "",
    'Respond with only a JSON object: {"score": <number from 0 to 1>, "reason": "<one or two sentences>"}',
  ].join("\n");
}

export function parseJudge(json: unknown): ScoreResult {
  const obj = (json ?? {}) as { score?: unknown; reason?: unknown };
  const score = Number(obj.score);
  if (!Number.isFinite(score)) throw new Error("judge returned no numeric score");
  return { value: Math.min(1, Math.max(0, score)), note: String(obj.reason ?? "") };
}
