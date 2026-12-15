import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa, type Options } from "execa";

export const MAIN = fileURLToPath(new URL("../dist/main.js", import.meta.url));

/** Env for the CLI: a temp home, and no session from the outer shell. */
export function cliEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  // No git / OS name of the machine: only the `hide` list of the temp home is hidden.
  const env: NodeJS.ProcessEnv = { ...process.env, LOOKHERE_HOME: home, LOOKHERE_IDENTITY_AUTO: "0", ...extra };
  if (!("LOOKHERE_SESSION" in extra)) delete env.LOOKHERE_SESSION;
  // Old names (read as a fallback): an outer shell must not leak them in.
  for (const k of ["EXHIBIT_HOME", "EXHIBIT_SESSION"]) if (!(k in extra)) delete env[k];
  // No real ElevenLabs key: `narrate --provider auto` must not call the API in tests.
  if (!("ELEVENLABS_API_KEY" in extra)) delete env.ELEVENLABS_API_KEY;
  if (!("LOOKHERE_ELEVENLABS_ENV" in extra)) env.LOOKHERE_ELEVENLABS_ENV = "/nonexistent/elevenlabs.env";
  return env;
}

/** Runs the built `lookhere` command. Never throws on a non-zero exit. */
export function lookhere(home: string, args: string[], opts: Options & { extraEnv?: Record<string, string> } = {}) {
  const { extraEnv, ...rest } = opts;
  return execa(process.execPath, [MAIN, ...args], {
    env: cliEnv(home, extraEnv),
    extendEnv: false,
    reject: false,
    timeout: 120_000,
    ...rest,
  });
}

/** Stops every session in `home`, then kills any daemon that is still alive. */
export async function cleanupSessions(home: string): Promise<void> {
  const dir = join(home, "sessions");
  const sessions = (() => {
    try {
      return readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
      return [];
    }
  })();
  const pids: number[] = [];
  for (const f of sessions) {
    try {
      const s = JSON.parse(readFileSync(join(dir, f), "utf8")) as { pid?: number };
      if (s.pid) pids.push(s.pid);
    } catch {
      // ignore
    }
  }
  await Promise.all(sessions.map((f) => lookhere(home, ["record", "stop", f.slice(0, -5), "--json"], { timeout: 60_000 })));
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}
