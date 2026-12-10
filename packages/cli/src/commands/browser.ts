import { execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { lookhereHome } from "@lookhere/format";
import type { Command } from "commander";
import { CliError, EXIT, oneLine, print } from "../errors.js";

/** Not 9333: other debug Chromes often use that port. */
const DEFAULT_PORT = 9334;
const DEFAULT_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function cdpVersion(port: number): Promise<{ webSocketDebuggerUrl: string } | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1_000) });
    return res.ok ? ((await res.json()) as { webSocketDebuggerUrl: string }) : undefined;
  } catch {
    return undefined;
  }
}

async function until(check: () => Promise<boolean> | boolean, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return true;
    await sleep(100);
  }
  return false;
}

/** True while the process exists (EPERM: it exists, but is not ours). */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * `Browser.close` over CDP: Chrome writes its profile (cookies) and exits. Done when the port
 * does not answer, the profile lock is gone, and the old processes (`pids`, taken before the
 * close) have exited: until then they can still hold the port or the profile.
 */
async function closeGracefully(port: number, wsUrl: string, profile: string, pids: number[]): Promise<void> {
  await new Promise<void>((resolve) => {
    const ws = new WebSocket(wsUrl);
    const done = () => (ws.close(), resolve());
    const timer = setTimeout(done, 3_000);
    ws.addEventListener("open", () => ws.send(JSON.stringify({ id: 1, method: "Browser.close" })));
    ws.addEventListener("message", () => (clearTimeout(timer), done()));
    ws.addEventListener("error", () => (clearTimeout(timer), resolve()));
  });
  const closed = await until(async () => !(await cdpVersion(port)), 10_000);
  // The lock goes away when the old process has released the profile.
  const unlocked = await until(() => !exists(join(profile, "SingletonLock")), 5_000);
  const exited = await until(() => !pids.some(pidAlive), 10_000);
  if (!closed || !unlocked || !exited) throw new CliError(EXIT.chrome, `Chrome on port ${port} did not close. Close it and try again.`);
}

/** `existsSync` follows links; SingletonLock is a dangling symlink. */
function exists(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** lsof / ps can hang (e.g. on a stale network mount): give up after this. */
const PROC_TOOL_TIMEOUT_MS = 5_000;

function runTool(cmd: string, args: string[]): string {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: PROC_TOOL_TIMEOUT_MS });
  } catch {
    return "";
  }
}

/** Pids of the processes that listen on `port` (lsof). Empty if none is found. */
export function listenerPids(port: number): number[] {
  const out = runTool("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"]);
  return [...new Set(out.split(/\s+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
}

/** Command lines of the processes that listen on `port` (lsof + ps). Empty if none is found. */
function listenerCommands(port: number): string[] {
  return listenerPids(port).map((pid) => runTool("ps", ["-o", "command=", "-p", String(pid)]).trim()).filter(Boolean);
}

/** True when a process on `port` runs with `--user-data-dir=<profile>`. */
export function usesProfile(port: number, profile: string): boolean {
  const flag = `--user-data-dir=${profile}`;
  return listenerCommands(port).some((cmd) => {
    const at = cmd.indexOf(flag);
    if (at < 0) return false;
    const next = cmd[at + flag.length];
    return next === undefined || next === " ";
  });
}

/** Window size for `--size WxH`. Default 1440x900: smaller than 1920 px, so text in the video stays readable. */
export function parseSize(raw: string | undefined): { width: number; height: number } {
  if (raw === undefined) return { width: 1440, height: 900 };
  const m = /^(\d+)[xX](\d+)$/.exec(raw.trim());
  const [width, height] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
  if (width < 200 || height < 200 || width > 7680 || height > 4320) {
    throw new CliError(EXIT.usage, `--size needs WIDTHxHEIGHT, like 1440x900, not "${raw}".`);
  }
  return { width, height };
}

/** Flags that LookHere sets itself: `--chrome-arg` cannot change them. */
const OWN_FLAGS = ["--remote-debugging-port", "--user-data-dir", "--headless", "--window-size"];
/** Flags that would open the debug port to others: never allowed (prefix match). */
const BLOCKED_PREFIXES = ["--remote-debugging-address", "--remote-allow-origins", "--remote-debugging-pipe"];

/** Checks the extra Chrome flags of `--chrome-arg` (e.g. `--lang=de-DE`, `--host-resolver-rules=...`). */
export function chromeArgs(raw: string[] | undefined): string[] {
  const out = raw ?? [];
  for (const a of out) {
    if (!/^--[a-z0-9][a-z0-9-]*(=.*)?$/i.test(a)) throw new CliError(EXIT.usage, `--chrome-arg needs a Chrome flag like --lang=de-DE, not "${a}".`);
    const name = a.split("=")[0]!.toLowerCase();
    const blocked = BLOCKED_PREFIXES.find((p) => name.startsWith(p));
    if (blocked) throw new CliError(EXIT.usage, `--chrome-arg cannot set ${blocked}: it changes who can reach the debug port.`);
    if (OWN_FLAGS.includes(name)) throw new CliError(EXIT.usage, `--chrome-arg cannot set ${name}: LookHere sets it. Use --port, --profile, --size or --login.`);
  }
  return out;
}

export async function startBrowser(o: {
  port: number;
  profile: string;
  login: boolean;
  size?: { width: number; height: number };
  /** Extra Chrome flags (checked with `chromeArgs`). */
  extraArgs?: string[];
}): Promise<{ port: number }> {
  const size = o.size ?? parseSize(undefined);
  const exe = process.env.CHROME_PATH ?? DEFAULT_CHROME;
  if (!existsSync(exe)) throw new CliError(EXIT.chrome, `Chrome not found at ${exe}. Set CHROME_PATH.`);
  const running = await cdpVersion(o.port);
  if (running) {
    // Close only our own Chrome: never one that another tool runs with its own profile.
    if (!usesProfile(o.port, o.profile)) {
      throw new CliError(EXIT.usage, `Port ${o.port} is used by a Chrome with another profile. Pass --port or close it.`);
    }
    await closeGracefully(o.port, running.webSocketDebuggerUrl, o.profile, listenerPids(o.port));
  }

  mkdirSync(o.profile, { recursive: true });
  const args = [
    `--remote-debugging-port=${o.port}`,
    `--user-data-dir=${o.profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    `--window-size=${size.width},${size.height}`,
    ...(o.login ? [] : ["--headless=new"]),
    ...(o.extraArgs ?? []),
    "about:blank",
  ];
  const child = spawn(exe, args, { detached: true, stdio: "ignore" });
  let failed: string | undefined;
  child.once("error", (err) => (failed = oneLine(err)));
  child.once("exit", (code) => (failed ??= `Chrome exited at start (code ${code})`));
  child.unref();

  const up = await until(async () => !!failed || !!(await cdpVersion(o.port)), 15_000);
  if (failed) throw new CliError(EXIT.chrome, `Could not start Chrome: ${failed}`);
  if (!up) throw new CliError(EXIT.chrome, `Chrome did not open port ${o.port} within 15 s.`);
  child.removeAllListeners();
  return { port: o.port };
}

export function browserCommand(program: Command): void {
  program
    .command("browser")
    .description("Start Chrome for recording (headless; visible with --login). Closes a running one on the port first, keeping cookies")
    .option("--login", "Visible window, to log in by hand")
    .option("--port <port>", "Debug port", String(DEFAULT_PORT))
    .option("--profile <dir>", "Profile folder (default: <lookhere home>/chrome-profile)")
    .option("--size <WxH>", "Window size (default 1440x900)")
    .option(
      "--chrome-arg <flag>",
      "Extra Chrome flag, repeatable (e.g. --chrome-arg=--lang=de-DE)",
      (v: string, prev: string[] = []) => [...prev, v],
    )
    .action(async (o: { login?: boolean; port: string; profile?: string; size?: string; chromeArg?: string[] }) => {
      const port = Number(o.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new CliError(EXIT.usage, `--port needs a port number, not "${o.port}".`);
      const raw = o.profile ?? join(lookhereHome(), "chrome-profile");
      const profile = resolve(raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw);
      const size = parseSize(o.size);
      const extraArgs = chromeArgs(o.chromeArg);
      const r = await startBrowser({ port, profile, login: !!o.login, size, extraArgs });
      print(true, r, "");
    });
}
