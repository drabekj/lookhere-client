import { fork, spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { envVar, lookhereHome, readRecording } from "@lookhere/format";
import type { Manifest } from "@lookhere/format";
import type { StopResult } from "@lookhere/recorder";
import { ipcRequest, sessionsDir, socketPath } from "@lookhere/recorder/ipc";
import type { Command } from "commander";
import { detectAgent, introFor, parseAgent, parseKind } from "../agent.js";
import type { DaemonConfig, DaemonMessage } from "../daemon.js";
import { CliError, EXIT, clock, oneLine, print } from "../errors.js";
import { logFile, newSessionId, pickSession } from "../sessions.js";

export type Started = { session: string; id: string; dir: string; warnings: string[] };
type StartOpts = {
  cdp: string;
  title: string;
  url?: string;
  bodies: boolean;
  keepPage?: boolean;
  author?: Manifest["author"];
  kind?: Manifest["kind"];
  intro?: Manifest["intro"];
  hideIdentity?: false;
};
/** Raw commander options of `record start` / `run`. */
type RawOpts = { cdp: string; title: string; url?: string; bodies: boolean; hideIdentity?: boolean; keepPage?: boolean; author?: string; agent?: string; kind?: string; intro?: string };

/** `record run` with an intro (or kind) waits this long after the video starts, before the cmd. */
export const INTRO_HOLD_MS = 3000;

/** The intro hold; `$LOOKHERE_INTRO_HOLD_MS` overrides it (tests). */
export function introHoldMs(env: Record<string, string | undefined> = process.env): number {
  const n = Number(envVar("INTRO_HOLD_MS", env));
  return envVar("INTRO_HOLD_MS", env) !== undefined && Number.isInteger(n) && n >= 0 ? n : INTRO_HOLD_MS;
}

/** Covers `startRecording` (connect + a 30 s `goto`). */
const START_TIMEOUT_MS = 90_000;
const DAEMON = fileURLToPath(new URL("./daemon.js", import.meta.url));

/** Forks the detached daemon and waits until its socket answers ping. Exit 2 on a start error. */
/** macOS `sun_path` is 104 bytes, with the closing NUL (Linux: 108). */
const MAX_SOCKET_PATH_BYTES = 103;

export async function startSession(home: string, o: StartOpts): Promise<Started> {
  // Session ids are 8 chars, so any id gives the real length. Check before any file is made.
  const probe = socketPath("00000000", home);
  const bytes = Buffer.byteLength(probe);
  if (bytes > MAX_SOCKET_PATH_BYTES) {
    throw new CliError(
      EXIT.usage,
      `The session socket path is too long (${bytes} bytes, max ${MAX_SOCKET_PATH_BYTES}): ${probe}. Set LOOKHERE_HOME to a shorter folder.`,
    );
  }
  mkdirSync(sessionsDir(home), { recursive: true });
  const session = newSessionId(home);
  const log = logFile(session, home);
  const fd = openSync(log, "a");
  const child = fork(DAEMON, [], {
    detached: true,
    stdio: ["ignore", fd, fd, "ipc"],
    env: { ...process.env, LOOKHERE_HOME: home },
  });
  closeSync(fd);
  const cfg: DaemonConfig = { session, home, cwd: process.cwd(), cdp: o.cdp, title: o.title, bodies: o.bodies, ...(o.keepPage ? { keepPage: true } : {}), ...(o.url ? { url: o.url } : {}), ...(o.author ? { author: o.author } : {}), ...(o.kind ? { kind: o.kind } : {}), ...(o.intro ? { intro: o.intro } : {}), ...(o.hideIdentity === false ? { hideIdentity: false as const } : {}) };
  child.send(cfg);

  try {
    const msg = await new Promise<DaemonMessage>((resolve, reject) => {
      const timer = setTimeout(() => reject(new CliError(EXIT.chrome, `The recorder did not start within ${START_TIMEOUT_MS / 1000} s. Log: ${log}`)), START_TIMEOUT_MS);
      child.once("message", (m: DaemonMessage) => (clearTimeout(timer), resolve(m)));
      child.once("exit", (code) => (clearTimeout(timer), reject(new CliError(EXIT.chrome, `The recorder stopped at start (code ${code}). Log: ${log}`))));
      child.once("error", (err) => (clearTimeout(timer), reject(new CliError(EXIT.chrome, `Could not start the recorder: ${oneLine(err)}`))));
    });
    if (msg.type === "error") throw new CliError(EXIT.chrome, msg.message);
    const ping = await ipcRequest(session, { op: "ping" }, { home, timeoutMs: 5_000 }).catch(() => undefined);
    if (!ping?.ok) throw new CliError(EXIT.chrome, `The recorder does not answer. Log: ${log}`);
    // One line each on stderr (stdout stays JSON), e.g. "2 tabs open; recording the first one: <url>".
    for (const w of msg.warnings) process.stderr.write(`Warning: ${w}\n`);
    return { session, id: msg.id, dir: msg.dir, warnings: msg.warnings };
  } catch (err) {
    if (child.exitCode === null) child.kill("SIGTERM");
    throw err;
  } finally {
    child.removeAllListeners();
    if (child.connected) child.disconnect();
    child.unref();
  }
}

export async function stopSession(home: string, session: string): Promise<StopResult> {
  let res;
  try {
    res = await ipcRequest(session, { op: "stop" }, { home });
  } catch (err) {
    throw new CliError(EXIT.chrome, `Session ${session} did not stop: ${oneLine(err)}. Log: ${logFile(session, home)}`);
  }
  if (!res.ok) throw new CliError(EXIT.chrome, `Session ${session} did not stop: ${res.error}`);
  return res.result;
}

/** A StopResult from the folder, for a session that ended by itself (its daemon is gone). */
export async function resultFromDir(dir: string): Promise<StopResult> {
  const ex = await readRecording(dir);
  const n = (t: string) => ex.events.filter((e) => e.type === t).length;
  return {
    id: ex.manifest.id,
    dir,
    durationMs: ex.manifest.durationMs,
    incomplete: ex.manifest.incomplete ?? false,
    counts: { console: n("console"), network: n("network"), actions: n("action"), navigations: n("navigation"), exceptions: n("error"), marks: ex.marks.length },
  };
}

function stopText(r: StopResult): string {
  const c = r.counts;
  const note = r.incomplete ? " Incomplete: the recording did not end cleanly." : "";
  return `Saved ${r.id} (${clock(r.durationMs)}, ${c.network} network, ${c.console} console, ${c.marks} marks) in ${r.dir}.${note}`;
}

const SIGNAL_NUMBERS: Partial<Record<NodeJS.Signals, number>> = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

/** Exit code of a finished child: its code, or 128 + signal number. */
function exitCodeOf(code: number | null, signal: NodeJS.Signals | null): number {
  if (code !== null) return code;
  return 128 + (signal ? (SIGNAL_NUMBERS[signal] ?? 0) : 0);
}

/**
 * Keeps `record run` alive on SIGTERM, SIGHUP and SIGINT, so it can stop the session before it
 * exits (else the daemon records on). The first signal goes on to the cmd (Ctrl-C reaches it
 * from the terminal anyway); a second one kills the cmd. Returns the first signal seen.
 */
function trapSignals(): { child(c: ChildProcess | undefined): void; signal(): NodeJS.Signals | undefined; release(): void } {
  let child: ChildProcess | undefined;
  let first: NodeJS.Signals | undefined;
  let count = 0;
  const on = (sig: NodeJS.Signals) => {
    first ??= sig;
    count++;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    if (count > 1) child.kill("SIGKILL");
    else if (sig !== "SIGINT") child.kill(sig);
  };
  const sigs = ["SIGTERM", "SIGHUP", "SIGINT"] as const;
  for (const s of sigs) process.on(s, on);
  return {
    child: (c) => (child = c),
    signal: () => first,
    release: () => sigs.forEach((s) => process.off(s, on)),
  };
}

/** Waits `ms`, or less when a signal comes. */
function holdFor(ms: number, trap: ReturnType<typeof trapSignals>): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || trap.signal()) return resolve();
    const timer = setTimeout(done, ms);
    const poll = setInterval(() => trap.signal() && done(), 100);
    function done() {
      clearTimeout(timer);
      clearInterval(poll);
      resolve();
    }
  });
}

function runCmd(cmd: string[], session: string, trap: ReturnType<typeof trapSignals>): Promise<number> {
  const [file, ...args] = cmd;
  return new Promise<number>((resolve) => {
    const child = spawn(file!, args, { stdio: ["inherit", process.stderr, "inherit"], env: { ...process.env, LOOKHERE_SESSION: session, LOOKHERE_HOME: lookhereHome() } });
    trap.child(child);
    child.once("error", (err) => {
      process.stderr.write(`Could not run ${file}: ${oneLine(err)}\n`);
      resolve(127);
    });
    child.once("exit", (code, signal) => resolve(exitCodeOf(code, signal)));
  });
}

/** Checks the options and fills the author (with its agent), kind and intro. */
function parseStart(o: RawOpts): StartOpts {
  const env = { ...process.env, ...(o.agent !== undefined ? { LOOKHERE_AGENT: o.agent } : {}) };
  if (o.agent !== undefined) parseAgent(o.agent);
  const kind = o.kind !== undefined ? parseKind(o.kind) : undefined;
  const name = o.author || envVar("AUTHOR") || "Claude";
  const agent = detectAgent(env, "agent", name);
  const intro = introFor(o.intro, kind);
  return {
    cdp: o.cdp,
    title: o.title,
    bodies: o.bodies,
    ...(o.hideIdentity === false ? { hideIdentity: false as const } : {}),
    ...(o.keepPage ? { keepPage: true } : {}),
    ...(o.url ? { url: o.url } : {}),
    author: { kind: "agent", name, ...(agent ? { agent } : {}) },
    ...(kind ? { kind } : {}),
    ...(intro ? { intro } : {}),
  };
}

/** Shared options of `record start` and `record run`. */
function startOptions(c: Command): Command {
  return c
    .requiredOption("--cdp <port|ws>", "Chrome debug port or endpoint URL")
    .requiredOption("--title <t>", "Recording title")
    .option("--url <u>", "Open this URL in the recorded tab")
    .option("--no-bodies", "Do not capture fetch/XHR bodies")
    .option("--no-hide-identity", "Keep your name and email in the text data (default: replaced with [name] / [email]; see lookhere hide list)")
    .option("--keep-page", "Record the page the tab shows now (default: start from a blank tab, so an earlier page never leaks in)")
    .option("--author <name>", "Author name (default: $LOOKHERE_AUTHOR, else Claude)")
    .option("--agent <id>", "Agent that records: claude, codex, gemini, cursor, copilot, other (default: $LOOKHERE_AGENT, else detected)")
    .option("--kind <kind>", "What it is: bug, feature, demo (intro default: bug)")
    .option("--intro <text>", 'Intro text at the video start, e.g. "Save fails on step 2"');
}

export function recordCommand(program: Command, home: () => string): void {
  const record = program.command("record").description("Record a browser tab (video, console, network, actions)").enablePositionalOptions();

  startOptions(record.command("start").description("Start a recording in the background"))
    .option("--json", "Print JSON")
    .action(async (o: RawOpts & { json?: boolean }) => {
      const s = await startSession(home(), parseStart(o));
      print(o.json, s, `Recording ${s.id} (session ${s.session}) in ${s.dir}\nStop with: lookhere record stop ${s.session}`);
    });

  record
    .command("stop")
    .description("Stop a recording and save it")
    .argument("[session]", "Session id (default: the only running one)")
    .option("--json", "Print JSON")
    .action(async (session: string | undefined, o: { json?: boolean }) => {
      const s = await pickSession(home(), session);
      const r = await stopSession(home(), s.session);
      print(o.json, r, stopText(r));
    });

  startOptions(record.command("run").description("Start a recording, run <cmd> with $LOOKHERE_SESSION set, then stop. Prints the result JSON"))
    .argument("<cmd...>", "Command to run (put it after --)")
    .passThroughOptions()
    .action(async (cmd: string[], raw: RawOpts) => {
      const h = home();
      const o = parseStart(raw);
      // Trap from the start: a signal while the daemon starts skips the cmd, then stops.
      const trap = trapSignals();
      try {
        const s = await startSession(h, o);
        // The intro card covers the start page only: hold before the cmd changes it.
        if (o.intro || o.kind) await holdFor(introHoldMs(), trap);
        // A signal before the cmd spawns: skip the cmd, still stop.
        const code = trap.signal() ? 128 + (SIGNAL_NUMBERS[trap.signal()!] ?? 0) : await runCmd(cmd, s.session, trap);
        let r: StopResult;
        try {
          r = await stopSession(h, s.session);
        } catch (err) {
          // The recording ended by itself during the cmd (e.g. Chrome closed): read the folder.
          if (!existsSync(s.dir)) throw err;
          r = await resultFromDir(s.dir);
        }
        print(true, r, "");
        const sig = trap.signal();
        process.exitCode = sig && sig !== "SIGINT" ? 128 + (SIGNAL_NUMBERS[sig] ?? 0) : code;
      } finally {
        trap.release();
      }
    });
}
