import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const DEFAULT_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

export type LaunchedChrome = {
  port: number;
  /** Sends `signal` to the Chrome process and waits until it exits (crash tests). */
  kill(signal?: NodeJS.Signals): Promise<void>;
  close(): Promise<void>;
};

/** Headless Chrome with a temp profile. Use `http://127.0.0.1:<port>` for `connectOverCDP`. */
export async function launchChrome(opts: { timeoutMs?: number } = {}): Promise<LaunchedChrome> {
  const exe = process.env.CHROME_PATH ?? DEFAULT_CHROME;
  if (!existsSync(exe)) throw new Error(`Chrome not found at ${exe} (set CHROME_PATH)`);
  const userDataDir = await mkdtemp(join(tmpdir(), "lookhere-chrome-"));
  const proc = spawn(
    exe,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${userDataDir}`,
      "--window-size=1920,1080",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const exited = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
  let spawnError: Error | undefined;
  proc.once("error", (err) => (spawnError = err));

  const close = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill("SIGTERM");
      const killed = await Promise.race([exited.then(() => true), delay(3000).then(() => false)]);
      if (!killed) {
        proc.kill("SIGKILL");
        await exited;
      }
    }
    await rm(userDataDir, { recursive: true, force: true, maxRetries: 3 });
  };

  try {
    const port = await readPort(userDataDir, opts.timeoutMs ?? 30_000, () => {
      if (spawnError) throw spawnError;
      if (proc.exitCode !== null) throw new Error(`Chrome exited early (code ${proc.exitCode})`);
    });
    const kill = async (signal: NodeJS.Signals = "SIGKILL") => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill(signal);
      await exited;
    };
    return { port, kill, close };
  } catch (err) {
    await close();
    throw err;
  }
}

/** Chrome writes `<port>\n<browser path>` to DevToolsActivePort once the debug server is up. */
async function readPort(dir: string, timeoutMs: number, check: () => void): Promise<number> {
  const file = join(dir, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    check();
    const text = await readFile(file, "utf8").catch(() => "");
    const port = Number(text.split("\n")[0]);
    if (Number.isInteger(port) && port > 0) return port;
    await delay(50);
  }
  throw new Error(`Chrome did not write DevToolsActivePort within ${timeoutMs} ms`);
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
