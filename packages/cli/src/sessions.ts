import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { envVar } from "@lookhere/format";
import { ipcRequest, sessionsDir, socketPath } from "@lookhere/recorder/ipc";
import { CliError, EXIT } from "./errors.js";

/** `<home>/sessions/<session>.json`, written by the daemon once its socket is up. */
export type SessionInfo = {
  session: string;
  id: string;
  dir: string;
  pid: number;
  title: string;
  cdp: string;
  startedAt: string;
};

export const NO_SESSION = "No recording is running. Start one with: lookhere record start";

export const sessionFile = (session: string, home: string) => join(sessionsDir(home), `${session}.json`);
export const logFile = (session: string, home: string) => join(sessionsDir(home), `${session}.log`);

/** 8 lower-case hex chars, not in use. */
export function newSessionId(home: string): string {
  for (;;) {
    const id = randomBytes(4).toString("hex");
    if (!existsSync(sessionFile(id, home)) && !existsSync(socketPath(id, home))) return id;
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function readInfo(path: string): SessionInfo | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as SessionInfo;
  } catch {
    return undefined;
  }
}

async function answers(session: string, home: string): Promise<boolean> {
  return ipcRequest(session, { op: "ping" }, { home }).then(
    (r) => r.ok,
    () => false,
  );
}

/**
 * Sessions whose socket answers ping. A session whose ping fails and whose daemon is gone is
 * stale: its `.sock` and `.json` are removed.
 */
export async function runningSessions(home: string): Promise<SessionInfo[]> {
  let files: string[];
  try {
    files = readdirSync(sessionsDir(home));
  } catch {
    return [];
  }
  const names = new Set(files.filter((f) => /\.(json|sock)$/.test(f)).map((f) => f.replace(/\.(json|sock)$/, "")));
  const found = await Promise.all(
    [...names].map(async (session) => {
      const info = readInfo(sessionFile(session, home));
      const up = await answers(session, home);
      if (info && up) return info;
      // A daemon writes its .json before it opens its socket, so a .json with a live pid is a
      // session that is starting or stopping: keep it.
      if (!up && (!info || !alive(info.pid))) {
        rmSync(socketPath(session, home), { force: true });
        rmSync(sessionFile(session, home), { force: true });
      }
      return undefined;
    }),
  );
  return found.filter((s): s is SessionInfo => !!s).sort((a, b) => a.session.localeCompare(b.session));
}

/** The named session (exit 3 if it is not running), else the only running one (exit 1 if 0 or 2+). */
export async function pickSession(home: string, explicit?: string): Promise<SessionInfo> {
  const running = await runningSessions(home);
  if (explicit) {
    const s = running.find((r) => r.session === explicit);
    if (!s) throw new CliError(EXIT.notFound, `Session ${explicit} is not running.`);
    return s;
  }
  if (running.length === 0) throw new CliError(EXIT.usage, NO_SESSION);
  if (running.length > 1) {
    throw new CliError(EXIT.usage, `${running.length} sessions running: ${running.map((s) => s.session).join(", ")}. Pass one.`);
  }
  return running[0]!;
}

/** Default 30 min. A recording that nobody stops finalizes by itself after this. */
export const DEFAULT_MAX_MS = 30 * 60_000;
/** setTimeout fires at once for a delay above 2**31-1 ms (about 24.8 days). */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Session max duration from `LOOKHERE_MAX_MS` (positive integer ms), clamped to the timer limit. */
export function maxMs(raw = envVar("MAX_MS")): number {
  const v = Number(raw);
  return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_TIMER_MS) : DEFAULT_MAX_MS;
}
