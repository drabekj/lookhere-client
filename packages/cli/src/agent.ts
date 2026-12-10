import { AgentId, RecordingKind, envVar, INTRO_DEFAULT_MS, defaultIntroText, introBody, type Manifest } from "@lookhere/format";
import { CliError, EXIT } from "./errors.js";

export type { AgentId, RecordingKind };

const AGENTS = AgentId.options;
const KINDS = RecordingKind.options;

/** `--agent` / `$LOOKHERE_AGENT` value to an AgentId. Exit 1 on an unknown id. */
export function parseAgent(v: string): AgentId {
  const id = v.trim().toLowerCase();
  if (!(AGENTS as readonly string[]).includes(id)) throw new CliError(EXIT.usage, `Unknown agent "${v}". Use one of: ${AGENTS.join(", ")}.`);
  return id as AgentId;
}

/** `--kind` value. Exit 1 on an unknown kind. */
export function parseKind(v: string): RecordingKind {
  const k = v.trim().toLowerCase();
  if (!(KINDS as readonly string[]).includes(k)) throw new CliError(EXIT.usage, `Unknown kind "${v}". Use one of: ${KINDS.join(", ")}.`);
  return k as RecordingKind;
}

type Env = Record<string, string | undefined>;
const has = (env: Env, key: string) => !!env[key];
const prefixed = (env: Env, prefix: string, skip?: RegExp) =>
  Object.keys(env).some((k) => k.startsWith(prefix) && !!env[k] && !skip?.test(k));

/** Keys and tokens can be set without the agent running. */
const SECRET = /_(KEY|TOKEN)$/;

/** Env markers set by each agent's CLI, first match wins. */
const MARKERS: [AgentId, (env: Env) => boolean][] = [
  ["claude", (e) => has(e, "CLAUDECODE") || has(e, "CLAUDE_CODE_ENTRYPOINT")],
  ["codex", (e) => prefixed(e, "CODEX_")],
  // Only the CLI sets GEMINI_CLI*. A bare API key or model name is no sign that it runs.
  ["gemini", (e) => prefixed(e, "GEMINI_CLI")],
  ["cursor", (e) => has(e, "CURSOR_TRACE_ID") || has(e, "CURSOR_AGENT")],
  ["copilot", (e) => prefixed(e, "COPILOT_", SECRET) || prefixed(e, "GITHUB_COPILOT_", SECRET)],
];

/** Words in the author name, first match wins. */
const NAMES: [AgentId, RegExp][] = [
  ["claude", /claude|anthropic/i],
  ["codex", /codex|openai|gpt/i],
  ["gemini", /gemini|google/i],
  ["cursor", /cursor/i],
  ["copilot", /copilot/i],
];

/**
 * Which AI agent records. Order: `$LOOKHERE_AGENT` (the CLI puts `--agent` there), env markers,
 * the author name, else "other". A human author gets no agent.
 */
export function detectAgent(env: Env, authorKind: Manifest["author"]["kind"], name: string): AgentId | undefined {
  if (authorKind !== "agent") return undefined;
  const agent = envVar("AGENT", env);
  if (agent) return parseAgent(agent);
  for (const [id, test] of MARKERS) if (test(env)) return id;
  for (const [id, re] of NAMES) if (re.test(name)) return id;
  return "other";
}

/** Intro length before narrate sets the real one. */
export { INTRO_DEFAULT_MS };

/** The stored intro: the user text with the kind prefix (unless it has one). No text: no intro. */
export function introFor(text: string | undefined, kind: RecordingKind | undefined): Manifest["intro"] {
  const t = text?.trim();
  if (!t) return undefined;
  return { text: introBody(t) !== t ? t : defaultIntroText(kind ?? "bug", t), durMs: INTRO_DEFAULT_MS };
}
