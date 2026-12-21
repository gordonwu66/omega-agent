import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { env } from "../env.js";

/**
 * Auth for the in-process GPT harness (SYSTEM_DESIGN §5). Two sources:
 *
 *  - `api-key`: `OPENAI_API_KEY`, standard Responses API.
 *  - `chatgpt`: the ChatGPT plan's OAuth tokens the codex CLI stores in
 *    `~/.codex/auth.json`. We reuse them to call the same backend endpoint the
 *    codex CLI uses. Expired access tokens are refreshed and written back so
 *    the codex CLI's own login keeps working.
 *
 * `OMEGA_GPT_AUTH=auto` (default) prefers an API key when one is set.
 */

export type GptAuth =
  | { kind: "api-key"; apiKey: string }
  | { kind: "chatgpt"; accessToken: string; accountId: string | null };

interface CodexTokens {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  account_id?: string;
}

interface CodexAuthFile {
  auth_mode?: string;
  OPENAI_API_KEY?: string | null;
  tokens?: CodexTokens;
  last_refresh?: string;
  [key: string]: unknown;
}

const OAUTH_TOKEN_URL = "https://auth.openai.com/oauth/token";
/** Codex CLI's public OAuth client id. */
const OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";

export function responsesUrl(auth: GptAuth): string {
  return auth.kind === "api-key"
    ? "https://api.openai.com/v1/responses"
    : "https://chatgpt.com/backend-api/codex/responses";
}

/**
 * The ChatGPT backend only serves models in the Codex catalog, so the default
 * follows the auth source: the codex CLI's configured model for a ChatGPT
 * account, a current API model otherwise. `OMEGA_GPT_MODEL` overrides both.
 */
export async function defaultGptModel(auth: GptAuth): Promise<string> {
  if (env.gptModel) return env.gptModel;
  if (auth.kind === "chatgpt") {
    const config = await readFile(path.join(path.dirname(env.codexAuthFile), "config.toml"), "utf8").catch(() => "");
    const match = config.match(/^\s*model\s*=\s*"([^"]+)"/m);
    if (match?.[1]) return match[1];
    return "gpt-5.1-codex";
  }
  return "gpt-5.1";
}

export async function resolveGptAuth(): Promise<GptAuth> {
  const mode = env.gptAuth;
  if (mode === "api-key") {
    if (!env.openaiApiKey) throw new Error("OMEGA_GPT_AUTH=api-key but OPENAI_API_KEY is not set");
    return { kind: "api-key", apiKey: env.openaiApiKey };
  }
  if (mode === "auto" && env.openaiApiKey) {
    return { kind: "api-key", apiKey: env.openaiApiKey };
  }

  const file = await readCodexAuthFile();
  if (file.auth_mode === "apikey" && file.OPENAI_API_KEY) {
    return { kind: "api-key", apiKey: file.OPENAI_API_KEY };
  }

  let tokens = file.tokens ?? {};
  if (!tokens.access_token && !tokens.refresh_token) {
    throw new Error(
      `No GPT credentials: run \`codex login\` (writes ${env.codexAuthFile}) or set OPENAI_API_KEY.`,
    );
  }
  if (tokens.access_token && !isExpired(tokens.access_token)) {
    return chatgptAuth(tokens);
  }
  if (!tokens.refresh_token) {
    throw new Error("ChatGPT access token expired and no refresh token is stored; run `codex login`.");
  }

  const refreshed = await refreshTokens(tokens.refresh_token);
  tokens = { ...tokens, ...refreshed };
  await persistCodexTokens(file, tokens);
  return chatgptAuth(tokens);
}

/** Cheap availability check for the runtime probe — no network. */export async function describeGptAuth(): Promise<{ available: boolean; detail: string; error: string | null }> {
  try {
    if (env.gptAuth === "api-key" || (env.gptAuth === "auto" && env.openaiApiKey)) {
      if (!env.openaiApiKey) throw new Error("OMEGA_GPT_AUTH=api-key but OPENAI_API_KEY is not set");
      return { available: true, detail: "api-key", error: null };
    }
    const file = await readCodexAuthFile();
    if (file.auth_mode === "apikey" && file.OPENAI_API_KEY) return { available: true, detail: "api-key", error: null };
    const tokens = file.tokens ?? {};
    if (!tokens.access_token && !tokens.refresh_token) {
      throw new Error(`no ChatGPT credentials in ${env.codexAuthFile}; run \`codex login\` or set OPENAI_API_KEY`);
    }
    return { available: true, detail: "chatgpt", error: null };
  } catch (err) {
    return {
      available: false,
      detail: "unconfigured",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// ---------------------------------------------------------------------------

async function readCodexAuthFile(): Promise<CodexAuthFile> {
  const raw = await readFile(env.codexAuthFile, "utf8").catch(() => null);
  if (raw === null) return {};
  try {
    return JSON.parse(raw) as CodexAuthFile;
  } catch {
    throw new Error(`${env.codexAuthFile} is not valid JSON; run \`codex login\` to rewrite it`);
  }
}

function chatgptAuth(tokens: CodexTokens): GptAuth {
  if (!tokens.access_token) throw new Error("ChatGPT access token missing; run `codex login`.");
  return {
    kind: "chatgpt",
    accessToken: tokens.access_token,
    accountId: tokens.account_id ?? claimFromIdToken(tokens.id_token, "chatgpt_account_id") ?? null,
  };
}

async function refreshTokens(refreshToken: string): Promise<CodexTokens> {
  const res = await fetch(OAUTH_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_id: OAUTH_CLIENT_ID,
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      scope: "openid profile email",
    }),
  });
  const body = (await res.json().catch(() => null)) as
    | { access_token?: string; refresh_token?: string; id_token?: string; error?: string; error_description?: string }
    | null;
  if (!res.ok || !body?.access_token) {
    const reason = body?.error_description ?? body?.error ?? `HTTP ${res.status}`;
    throw new Error(`ChatGPT token refresh failed (${reason}); run \`codex login\`.`);
  }
  return {
    access_token: body.access_token,
    ...(body.refresh_token ? { refresh_token: body.refresh_token } : {}),
    ...(body.id_token ? { id_token: body.id_token } : {}),
  };
}

/** Best-effort write-back so the codex CLI keeps a valid rotating refresh token. */
async function persistCodexTokens(file: CodexAuthFile, tokens: CodexTokens): Promise<void> {
  const merged: CodexAuthFile = { ...file, tokens: { ...file.tokens, ...tokens }, last_refresh: new Date().toISOString() };
  const tmp = `${env.codexAuthFile}.omega-tmp`;
  try {
    await writeFile(tmp, JSON.stringify(merged, null, 2), { mode: 0o600 });
    await rename(tmp, env.codexAuthFile);
  } catch {
    // Non-fatal: this run already holds a fresh access token.
  }
}

function isExpired(jwt: string): boolean {
  const exp = numericClaim(jwt, "exp");
  if (exp === null) return false; // opaque token: let the API decide
  return exp * 1000 <= Date.now() + 60_000;
}

function claimFromIdToken(jwt: string | undefined, key: string): string | null {
  if (!jwt) return null;
  const payload = decodeJwt(jwt);
  const auth = payload?.["https://api.openai.com/auth"] as Record<string, unknown> | undefined;
  const value = auth?.[key] ?? payload?.[key];
  return typeof value === "string" ? value : null;
}

function numericClaim(jwt: string, key: string): number | null {
  const value = decodeJwt(jwt)?.[key];
  return typeof value === "number" ? value : null;
}

function decodeJwt(jwt: string): Record<string, unknown> | null {
  const part = jwt.split(".")[1];
  if (!part) return null;
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}
