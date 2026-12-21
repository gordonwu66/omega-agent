import { z } from "zod";

/**
 * The normalized run event stream (SYSTEM_DESIGN §5). Every adapter maps its
 * CLI's output into this union; everything downstream — run lifecycle,
 * sockets, UI, spans — sees only these shapes.
 */

export const costSourceSchema = z.enum(["reported", "computed"]);
export type CostSource = z.infer<typeof costSourceSchema>;

export const runCostSourceSchema = z.enum(["reported", "computed", "mixed"]);
export type RunCostSource = z.infer<typeof runCostSourceSchema>;

/**
 * `run.usage` is a **cumulative snapshot** for its scope: the whole turn for a
 * thread run, or one span (keyed by `callId`) inside a workflow run. The
 * latest snapshot per scope wins; run totals are the sum over scopes.
 */
export const usageSchema = z.object({
  model: z.string().nullable(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number().optional(),
  cacheCreationTokens: z.number().optional(),
  costUsd: z.number().optional(),
  costSource: costSourceSchema.optional(),
});
export type Usage = z.infer<typeof usageSchema>;

const spanStatusSchema = z.enum(["completed", "failed", "aborted"]);
export type SpanStatus = z.infer<typeof spanStatusSchema>;

export const runEventBodySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("run.started"), sessionId: z.string().nullable() }),
  z.object({ type: z.literal("message.delta"), text: z.string() }),
  z.object({ type: z.literal("thinking.summary"), text: z.string() }),
  z.object({
    type: z.literal("tool.call"),
    id: z.string().optional(),
    tool: z.string(),
    input: z.unknown(),
  }),
  z.object({
    type: z.literal("tool.result"),
    id: z.string().optional(),
    tool: z.string(),
    output: z.unknown(),
    isError: z.boolean(),
  }),
  usageSchema.extend({ type: z.literal("run.usage") }),
  z.object({ type: z.literal("run.completed"), result: z.unknown() }),
  z.object({ type: z.literal("run.failed"), error: z.string() }),
  z.object({ type: z.literal("run.aborted"), reason: z.string().optional() }),
  // --- user turn echo (threads): the prompt / a steering message ---
  z.object({ type: z.literal("user.message"), text: z.string(), steer: z.boolean().optional() }),
  // --- workflow spans (§2): one agent() call ---
  z.object({
    type: z.literal("span.started"),
    label: z.string().nullable(),
    kind: z.enum(["agent", "group", "judge"]),
    runtime: z.string().nullable(),
    model: z.string().nullable(),
    prompt: z.string().nullable(),
  }),
  z.object({
    type: z.literal("span.ended"),
    status: spanStatusSchema,
    output: z.unknown().optional(),
    error: z.string().optional(),
    runtime: z.string().nullable(),
    model: z.string().nullable(),
    sessionId: z.string().nullable().optional(),
    costUsd: z.number().nullable(),
    costSource: costSourceSchema.nullable(),
    durationMs: z.number(),
  }),
  z.object({ type: z.literal("log"), message: z.string() }),
  z.object({
    type: z.literal("score"),
    source: z.enum(["deterministic", "judge", "human"]),
    scorer: z.string().nullable(),
    evalCase: z.string().nullable(),
    value: z.number(),
    note: z.string().nullable(),
  }),
]);
export type RunEventBody = z.infer<typeof runEventBodySchema>;
export type RunEventType = RunEventBody["type"];

/** What an adapter yields. Span scoping is added by the workflow runner. */
export type RuntimeEvent = Extract<
  RunEventBody,
  {
    type:
      | "run.started"
      | "message.delta"
      | "thinking.summary"
      | "tool.call"
      | "tool.result"
      | "run.usage"
      | "run.completed"
      | "run.failed";
  }
>;

/** A persisted / broadcast event: body plus run identity, sequence, span scope. */
export type RunEvent = RunEventBody & {
  runId: string;
  seq: number;
  callId?: string | null;
  parentCallId?: string | null;
  createdAt?: string;
};

export const TERMINAL_EVENT_TYPES = ["run.completed", "run.failed", "run.aborted"] as const;
