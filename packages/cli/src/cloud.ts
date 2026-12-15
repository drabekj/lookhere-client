import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { envVar } from "@lookhere/format";
import { CliError, EXIT } from "./errors.js";

/** The LookHere cloud: API base URL and the API key from `lookhere login`. */

export const DEFAULT_API_URL = "https://api.lookhere.dev";
/** Share links on this origin may get the API key too (org-only links need it). */
export const DEFAULT_SHARE_ORIGIN = "https://lookhere.dev";

/** `email`: the key owner, saved at login so recordings can hide it. */
export type CloudConfig = { apiUrl: string; apiKey?: string; email?: string };

export function cloudFile(home: string): string {
  return join(home, "cloud.json");
}

/** `$LOOKHERE_API_URL` / `$LOOKHERE_API_KEY` first, then `<home>/cloud.json`, then the default URL. */
export function readCloud(home: string, env: NodeJS.ProcessEnv = process.env): CloudConfig {
  let saved: Partial<CloudConfig> = {};
  const file = cloudFile(home);
  if (existsSync(file)) {
    try {
      saved = JSON.parse(readFileSync(file, "utf8")) as Partial<CloudConfig>;
    } catch {
      throw new CliError(EXIT.usage, `${file} is not valid JSON. Run lookhere login again.`);
    }
  }
  const apiUrl = (envVar("API_URL", env) ?? saved.apiUrl ?? DEFAULT_API_URL).replace(/\/+$/, "");
  const apiKey = envVar("API_KEY", env) ?? saved.apiKey;
  return { apiUrl, ...(apiKey ? { apiKey } : {}) };
}

/** Saves the config with mode 600 (the file holds a secret). */
export function writeCloud(home: string, config: CloudConfig): void {
  mkdirSync(home, { recursive: true });
  const file = cloudFile(home);
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

export function removeCloud(home: string): boolean {
  const file = cloudFile(home);
  if (!existsSync(file)) return false;
  rmSync(file);
  return true;
}

/** True if the API key may go to `url`: the API origin or the share origin. Never to another host. */
export function trusted(url: string, config: CloudConfig, env: NodeJS.ProcessEnv = process.env): boolean {
  const origin = new URL(url).origin;
  const share = envVar("SHARE_ORIGIN", env) ?? DEFAULT_SHARE_ORIGIN;
  return origin === new URL(config.apiUrl).origin || origin === new URL(share).origin;
}

export type ApiError = { code?: string; message?: string; upgrade_url?: string; agent_hint?: string };

/** Adds "." at the end of an API message, but not when it already ends with ".", "!" or "?". */
export function endSentence(s: string): string {
  return /[.!?]$/.test(s.trimEnd()) ? s.trimEnd() : `${s.trimEnd()}.`;
}

/** The web app is served at `<apiUrl>/app`. */
export function appUrlOf(config: CloudConfig): string {
  return `${config.apiUrl}/app`;
}

/** `fetch` with the API key (only to a trusted origin). Non-2xx throws a CliError with the API message. */
export async function cloudFetch(url: string, config: CloudConfig, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (config.apiKey && trusted(url, config)) headers.set("Authorization", `Bearer ${config.apiKey}`);
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers });
  } catch (err) {
    throw new CliError(EXIT.usage, `Cannot reach ${new URL(url).origin}: ${(err as Error).message}`);
  }
  if (!res.ok) {
    let body: ApiError = {};
    try {
      body = (await res.json()) as ApiError;
    } catch {
      // not JSON
    }
    if (body.code === "plan_limit") {
      const parts = [`${res.status} plan_limit: ${endSentence(body.message ?? "Plan limit reached")}`];
      if (body.upgrade_url) parts.push(`Upgrade: ${body.upgrade_url}.`);
      if (body.agent_hint) parts.push(body.agent_hint);
      throw new CliError(EXIT.usage, parts.join(" "), "plan_limit", body.upgrade_url);
    }
    const code = res.status === 404 ? EXIT.notFound : EXIT.usage;
    const hint = res.status === 401 ? " Run lookhere login --api-key <key>." : "";
    throw new CliError(code, `${res.status} ${body.code ?? res.statusText}: ${endSentence(body.message ?? "request failed")}${hint}`, body.code);
  }
  return res;
}
