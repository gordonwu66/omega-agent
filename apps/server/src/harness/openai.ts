import type { GptAuth } from "./auth.js";
import { responsesUrl } from "./auth.js";

/**
 * Minimal Responses API client (SYSTEM_DESIGN §5, gpt runtime). Streams SSE so
 * text deltas reach the run event log as they arrive. Works against both the
 * public API (API key) and the ChatGPT backend (codex OAuth tokens); the two
 * differ only in URL and headers.
 */

export interface ResponsesUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export interface ResponsesResult {
  /** Output items to append to the next request's `input` (messages, function calls, reasoning). */
  output: Record<string, unknown>[];
  text: string;
  usage: ResponsesUsage;
}

export interface ResponsesRequest {
  auth: GptAuth;
  model: string;
  /** Reasoning effort (`reasoning.effort`); omitted → the model's default. */
  effort?: string;
  instructions?: string;
  input: unknown[];
  tools: unknown[];
  signal: AbortSignal;
  onTextDelta?: (text: string) => void;
}

export async function createResponse(req: ResponsesRequest): Promise<ResponsesResult> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    authorization: `Bearer ${req.auth.kind === "api-key" ? req.auth.apiKey : req.auth.accessToken}`,
    originator: req.auth.kind === "api-key" ? "omega_harness" : "codex_cli_rs",
  };
  if (req.auth.kind === "chatgpt") {
    if (req.auth.accountId) headers["chatgpt-account-id"] = req.auth.accountId;
    headers["OpenAI-Beta"] = "responses=experimental";
  }

  const body: Record<string, unknown> = {
    model: req.model,
    input: req.input,
    tools: req.tools,
    tool_choice: "auto",
    parallel_tool_calls: true,
    store: false,
    stream: true,
    include: ["reasoning.encrypted_content"],
  };
  if (req.instructions) body.instructions = req.instructions;
  if (req.effort) body.reasoning = { effort: req.effort };

  const res = await fetch(responsesUrl(req.auth), {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: req.signal,
  });

  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    throw new Error(`responses API ${res.status}: ${firstLine(raw) || res.statusText}`);
  }
  if (!res.body) throw new Error("responses API returned no body");

  const items: Record<string, unknown>[] = [];
  const state: { final: Record<string, any> | null; error: string | null } = { final: null, error: null };
  let streamedText = "";

  const handle = (chunk: string): void => {
    for (const line of chunk.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let ev: Record<string, any>;
      try {
        ev = JSON.parse(data);
      } catch {
        continue;
      }
      switch (ev.type) {
        case "response.output_text.delta":
          if (typeof ev.delta === "string") {
            streamedText += ev.delta;
            req.onTextDelta?.(ev.delta);
          }
          break;
        case "response.output_item.done":
          if (ev.item) items.push(ev.item);
          break;
        case "response.completed":
          state.final = ev.response ?? null;
          break;
        case "response.failed":
          state.error = ev.response?.error?.message ?? "response failed";
          break;
        case "error":
          state.error = ev.message ?? "stream error";
          break;
      }
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      handle(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 2);
    }
  }
  if (buffer.trim()) handle(buffer);

  if (state.error) throw new Error(state.error);

  const output = ((state.final?.output as Record<string, unknown>[] | undefined) ?? items).filter(Boolean);
  const usageRaw = (state.final?.usage ?? {}) as Record<string, any>;
  return {
    output,
    text: streamedText || textOf(output),
    usage: {
      inputTokens: Number(usageRaw.input_tokens ?? 0),
      outputTokens: Number(usageRaw.output_tokens ?? 0),
      cacheReadTokens: Number(usageRaw.input_tokens_details?.cached_tokens ?? 0),
    },
  };
}

function textOf(output: Record<string, unknown>[]): string {
  const parts: string[] = [];
  for (const item of output) {
    if (item.type !== "message") continue;
    const content = item.content as { type?: string; text?: string }[] | undefined;
    for (const c of content ?? []) if (typeof c.text === "string") parts.push(c.text);
  }
  return parts.join("");
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim().slice(0, 400) ?? "";
}
