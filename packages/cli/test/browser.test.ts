import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { launchChrome } from "../../recorder/test/chrome.js";
import { chromeArgs, listenerPids, parseSize, pidAlive } from "../src/commands/browser.js";
import { lookhere } from "./helpers.js";

async function freePort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address() as { port: number };
  await new Promise((r) => srv.close(r));
  return port;
}

async function version(port: number): Promise<{ webSocketDebuggerUrl: string } | undefined> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`);
    return (await res.json()) as { webSocketDebuggerUrl: string };
  } catch {
    return undefined;
  }
}

/** Browser.close over CDP. */
async function closeChrome(port: number): Promise<void> {
  const v = await version(port);
  if (!v) return;
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  ws.send(JSON.stringify({ id: 1, method: "Browser.close" }));
  const end = Date.now() + 10_000;
  while (Date.now() < end && (await version(port))) await new Promise((r) => setTimeout(r, 100));
}

describe("lookhere browser --help", () => {
  it("shows the default port 9334 (not 9333)", async () => {
    const r = await lookhere(await mkdtemp(join(tmpdir(), "lookhere-help-")), ["browser", "--help"]);
    expect(String(r.stdout)).toContain('(default: "9334")');
  });
});

describe("lookhere browser: another profile on the port", () => {
  it("a Chrome with another profile on the port -> exit 1, that Chrome keeps running", async () => {
    const other = await launchChrome({ timeoutMs: 30_000 });
    const base = await mkdtemp(join(tmpdir(), "lookhere-browser-"));
    try {
      const r = await lookhere(join(base, "home"), ["browser", "--port", String(other.port), "--profile", join(base, "profile")]);
      expect(r.exitCode).toBe(1);
      expect(String(r.stderr).trim()).toBe(`Port ${other.port} is used by a Chrome with another profile. Pass --port or close it.`);
      expect(await version(other.port)).toBeDefined();
    } finally {
      await other.close();
      await rm(base, { recursive: true, force: true, maxRetries: 3 });
    }
  });
});

describe("lookhere browser (temp port, temp profile; never 9333)", () => {
  let port: number;
  let base: string;

  afterAll(async () => {
    if (port) await closeChrome(port);
    if (base) await rm(base, { recursive: true, force: true, maxRetries: 3 });
  });

  it("starts headless Chrome, prints {port}; a second run replaces the running one", async () => {
    port = await freePort();
    base = await mkdtemp(join(tmpdir(), "lookhere-browser-"));
    const profile = join(base, "profile");
    const home = join(base, "home");

    const r1 = await lookhere(home, ["browser", "--port", String(port), "--profile", profile]);
    expect(r1.exitCode, String(r1.stderr)).toBe(0);
    expect(JSON.parse(String(r1.stdout))).toEqual({ port });
    const first = await version(port);
    expect(first).toBeDefined();

    const oldPids = listenerPids(port);
    expect(oldPids.length).toBeGreaterThan(0);
    const r2 = await lookhere(home, ["browser", "--port", String(port), "--profile", profile]);
    expect(r2.exitCode, String(r2.stderr)).toBe(0);
    // The old Chrome is gone before the new one starts (no flake on a held port or profile).
    expect(oldPids.filter(pidAlive)).toEqual([]);
    const second = await version(port);
    expect(second?.webSocketDebuggerUrl).toBeDefined();
    expect(second!.webSocketDebuggerUrl).not.toBe(first!.webSocketDebuggerUrl);
  });
});

describe("parseSize", () => {
  it("reads WxH and defaults to 1440x900, so video text stays readable", () => {
    expect(parseSize(undefined)).toEqual({ width: 1440, height: 900 });
    expect(parseSize("1280x800")).toEqual({ width: 1280, height: 800 });
    expect(parseSize("1920X1080")).toEqual({ width: 1920, height: 1080 });
  });
  it("rejects bad sizes", () => {
    for (const bad of ["1440", "0x900", "axb", "100000x900"]) expect(() => parseSize(bad)).toThrow(/--size/);
  });
});

describe("chromeArgs (--chrome-arg)", () => {
  it("passes Chrome flags through", () => {
    expect(chromeArgs(undefined)).toEqual([]);
    expect(chromeArgs(["--lang=de-DE", "--host-resolver-rules=MAP shop.test 127.0.0.1:4510"])).toEqual([
      "--lang=de-DE",
      "--host-resolver-rules=MAP shop.test 127.0.0.1:4510",
    ]);
  });
  it("rejects non-flags and the flags LookHere sets", () => {
    expect(() => chromeArgs(["lang=de"])).toThrow(/Chrome flag/);
    expect(() => chromeArgs(["--remote-debugging-port=9333"])).toThrow(/cannot set/);
    expect(() => chromeArgs(["--user-data-dir=/tmp/x"])).toThrow(/cannot set/);
    expect(() => chromeArgs(["--remote-debugging-address=0.0.0.0"])).toThrow(/debug port/);
    expect(() => chromeArgs(["--remote-allow-origins=*"])).toThrow(/debug port/);
    expect(() => chromeArgs(["--remote-debugging-pipe"])).toThrow(/debug port/);
    expect(() => chromeArgs(["--REMOTE-ALLOW-ORIGINS-x"])).toThrow(/debug port/);
  });
});
