import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRecording } from "@lookhere/format";
import type { StopResult } from "@lookhere/recorder";
import { ipcRequest } from "@lookhere/recorder/ipc";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { launchChrome, type LaunchedChrome } from "../../recorder/test/chrome.js";
import { startFixture, type Fixture } from "../../recorder/test/fixture/server.js";
import { INTRO_HOLD_MS, introHoldMs } from "../src/commands/record.js";
import { DEFAULT_MAX_MS, maxMs } from "../src/sessions.js";
import { cleanupSessions, lookhere } from "./helpers.js";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const DRIVE = fileURLToPath(new URL("./fixture/drive.mjs", import.meta.url));

type Started = { session: string; id: string; dir: string };

describe("lookhere record / mark / list", () => {
  let fixture: Fixture;
  let home: string;
  const chromes: LaunchedChrome[] = [];

  beforeAll(async () => {
    [fixture, home] = await Promise.all([startFixture(), mkdtemp(join(tmpdir(), "lookhere-cli-"))]);
  });

  afterEach(async () => {
    await cleanupSessions(home);
    await Promise.all(chromes.splice(0).map((c) => c.close()));
  }, 90_000);

  afterAll(async () => {
    await cleanupSessions(home);
    await fixture?.close();
    if (home) await rm(home, { recursive: true, force: true });
  }, 90_000);

  async function sessionFiles(): Promise<string[]> {
    return (await readdir(join(home, "sessions"))).filter((x) => !x.endsWith(".log"));
  }

  /** Waits for the only session's .json (the daemon writes it once recording). */
  async function runningInfo(): Promise<{ id: string; pid: number }> {
    const dir = join(home, "sessions");
    let found: { id: string; pid: number } | undefined;
    await expect
      .poll(
        async () => {
          const f = existsSync(dir) ? (await readdir(dir)).find((x) => x.endsWith(".json")) : undefined;
          found = f ? (JSON.parse(await readFile(join(dir, f), "utf8")) as { id: string; pid: number }) : undefined;
          return !!found;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    return found!;
  }

  async function chrome(): Promise<LaunchedChrome> {
    const c = await launchChrome({ timeoutMs: 30_000 });
    chromes.push(c);
    return c;
  }

  async function start(c: LaunchedChrome, title = "Load button"): Promise<Started> {
    const r = await lookhere(home, ["record", "start", "--cdp", String(c.port), "--title", title, "--url", fixture.url, "--json"]);
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    return JSON.parse(String(r.stdout)) as Started;
  }

  it("record start/stop round trip prints valid JSON and creates the folder", async () => {
    const c = await chrome();
    const s = await start(c);
    expect(s.session).toMatch(/^[0-9a-f]{8}$/);
    expect(s.id).toMatch(/^lh_[0-9a-z]{26}$/);
    expect(s.dir).toBe(join(home, "recordings", s.id));
    expect(existsSync(join(s.dir, "manifest.json"))).toBe(true);
    expect(existsSync(join(home, "sessions", `${s.session}.sock`))).toBe(true);
    const bad = await ipcRequest(s.session, { op: "mark", label: 5 as unknown as string }, { home });
    expect(bad).toEqual({ ok: false, error: "Bad request: label must be a non-empty string" });
    const ann = await ipcRequest(s.session, { op: "annotate", shape: "box", forMs: 1000, selector: "#load" }, { home });
    expect(ann).toMatchObject({ ok: true, annotation: { id: "a1", selector: "#load", shape: "box" } });
    const noMatch = await ipcRequest(s.session, { op: "annotate", shape: "box", forMs: 1000, selector: "#nope" }, { home });
    expect(noMatch).toEqual({ ok: false, error: 'No element matches "#nope".' });

    const r = await lookhere(home, ["record", "stop", s.session, "--json"]);
    expect(r.exitCode).toBe(0);
    const res = JSON.parse(String(r.stdout)) as StopResult;
    expect(res).toMatchObject({ id: s.id, dir: s.dir, incomplete: false });
    expect(res.durationMs).toBeGreaterThan(0);
    const ex = await readRecording(s.dir);
    expect(ex.manifest.incomplete).toBe(false);
    expect(existsSync(join(s.dir, "video.mp4"))).toBe(true);

    // The daemon removes its socket and session file when it exits.
    await expect.poll(() => readdir(join(home, "sessions")).then((f) => f.filter((x) => !x.endsWith(".log"))), { timeout: 5000 }).toEqual([]);
  });

  it('record run -- node drive.mjs (clicks #load, calls mark("step")) -> exit 0, 1 mark, network >= 2', async () => {
    const c = await chrome();
    const r = await lookhere(
      home,
      ["record", "run", "--cdp", String(c.port), "--title", "Driven", "--url", fixture.url, "--", process.execPath, DRIVE],
      { extraEnv: { CDP_PORT: String(c.port) } },
    );
    expect(r.exitCode, String(r.stderr)).toBe(0);
    // The cmd's stdout goes to stderr; stdout is only the StopResult JSON.
    expect(String(r.stderr)).toContain("drive done");
    const res = JSON.parse(String(r.stdout)) as StopResult;
    expect(res.counts.marks).toBe(1);
    expect(res.counts.network).toBeGreaterThanOrEqual(2);
    const ex = await readRecording(res.dir);
    expect(ex.marks).toMatchObject([{ label: "step", narration: "Click Load." }]);
    // Main-frame loads get a cause from the browser history.
    const loads = ex.events.filter((e) => e.type === "navigation" && e.kind === "load");
    expect(loads.length).toBeGreaterThan(0);
    expect(loads.map((e) => e.type === "navigation" && e.cause)).not.toContain(undefined);
  });

  it("record run --author Jan -> manifest author is Jan", async () => {
    const c = await chrome();
    const r = await lookhere(home, [
      "record", "run", "--cdp", String(c.port), "--title", "Authored", "--author", "Jan", "--",
      process.execPath, "-e", "",
    ]);
    expect(r.exitCode, String(r.stderr)).toBe(0);
    const res = JSON.parse(String(r.stdout)) as StopResult;
    // The agent comes from the env (this test may run under an agent CLI): only check the name.
    expect((await readRecording(res.dir)).manifest.author).toMatchObject({ kind: "agent", name: "Jan" });
  });

  it("record run --agent codex --kind feature --intro: manifest agent, kind, intro; cmd waits for the intro hold", async () => {
    const c = await chrome();
    const r = await lookhere(
      home,
      [
        "record", "run", "--cdp", String(c.port), "--title", "Intro", "--agent", "codex", "--kind", "feature", "--intro", "Dark mode",
        "--", process.execPath, "-e", "console.log('spawned ' + Date.now())",
      ],
      { extraEnv: { LOOKHERE_INTRO_HOLD_MS: "1500" } },
    );
    expect(r.exitCode, String(r.stderr)).toBe(0);
    const res = JSON.parse(String(r.stdout)) as StopResult;
    const m = (await readRecording(res.dir)).manifest;
    expect(m.author.agent).toBe("codex");
    expect(m.kind).toBe("feature");
    expect(m.intro).toEqual({ text: "Feature idea: Dark mode.", durMs: 3500 });
    // The cmd spawns at least the hold after the recording clock starts (createdAt).
    const spawned = Number(/spawned (\d+)/.exec(String(r.stderr))?.[1]);
    expect(spawned - Date.parse(m.createdAt)).toBeGreaterThanOrEqual(1400);
  });

  it("record start with LOOKHERE_AGENT and --kind demo; bad --agent / --kind", async () => {
    const c = await chrome();
    const r = await lookhere(home, ["record", "start", "--cdp", String(c.port), "--title", "A", "--kind", "demo", "--json"], {
      extraEnv: { LOOKHERE_AGENT: "gemini" },
    });
    expect(r.exitCode, String(r.stderr)).toBe(0);
    const s = JSON.parse(String(r.stdout)) as Started;
    await lookhere(home, ["record", "stop", s.session, "--json"]);
    const m = (await readRecording(s.dir)).manifest;
    expect(m.author.agent).toBe("gemini");
    expect(m.kind).toBe("demo");
    expect(m.intro).toBeUndefined();

    const bad = await lookhere(home, ["record", "start", "--cdp", "1", "--title", "x", "--agent", "bard"]);
    expect(bad.exitCode).toBe(1);
    expect(String(bad.stderr).trim()).toBe('Unknown agent "bard". Use one of: claude, codex, gemini, cursor, copilot, other.');
    const badEnv = await lookhere(home, ["record", "start", "--cdp", "1", "--title", "x"], { extraEnv: { LOOKHERE_AGENT: "bard" } });
    expect(badEnv.exitCode).toBe(1);
    expect(String(badEnv.stderr).trim()).toBe('Unknown agent "bard". Use one of: claude, codex, gemini, cursor, copilot, other.');
    const badKind = await lookhere(home, ["record", "run", "--cdp", "1", "--title", "x", "--kind", "story", "--", "true"]);
    expect(badKind.exitCode).toBe(1);
    expect(String(badKind.stderr).trim()).toBe('Unknown kind "story". Use one of: bug, feature, demo.');
  });

  it("introHoldMs: default 3000, env override, bad values", () => {
    expect(INTRO_HOLD_MS).toBe(3000);
    expect(introHoldMs({})).toBe(3000);
    expect(introHoldMs({ LOOKHERE_INTRO_HOLD_MS: "20" })).toBe(20);
    expect(introHoldMs({ LOOKHERE_INTRO_HOLD_MS: "0" })).toBe(0);
    expect(introHoldMs({ LOOKHERE_INTRO_HOLD_MS: "x" })).toBe(3000);
  });

  it("record run propagates exit code 3 from the cmd", async () => {
    const c = await chrome();
    const r = await lookhere(home, [
      "record", "run", "--cdp", String(c.port), "--title", "Fails", "--",
      process.execPath, "-e", "console.log('out'); process.exit(3)",
    ]);
    expect(r.exitCode).toBe(3);
    expect(String(r.stderr)).toContain("out");
    const res = JSON.parse(String(r.stdout)) as StopResult;
    expect(res.id).toMatch(/^lh_/);
    expect(existsSync(join(res.dir, "manifest.json"))).toBe(true);
  });

  it('mark without a session -> exit 1, stderr "No recording is running. Start one with: lookhere record start"', async () => {
    const r = await lookhere(home, ["mark", "hello"]);
    expect(r.exitCode).toBe(1);
    expect(String(r.stderr).trim()).toBe("No recording is running. Start one with: lookhere record start");
  });

  it('two sessions + stop without id -> exit 1 with the "2 sessions running" message', async () => {
    const [c1, c2] = await Promise.all([chrome(), chrome()]);
    const [a, b] = await Promise.all([start(c1, "A"), start(c2, "B")]);
    const r = await lookhere(home, ["record", "stop"]);
    expect(r.exitCode).toBe(1);
    const ids = [a.session, b.session].sort().join(", ");
    expect(String(r.stderr).trim()).toBe(`2 sessions running: ${ids}. Pass one.`);

    // mark with the only session picks it; with two it needs --session.
    const m = await lookhere(home, ["mark", "two", "--session", a.session, "--json"]);
    expect(m.exitCode, String(m.stderr)).toBe(0);
    expect(JSON.parse(String(m.stdout))).toMatchObject({ label: "two" });
  });

  it("mark --recording <id> --at <ms> writes to a finished recording", async () => {
    const c = await chrome();
    const s = await start(c);
    const only = await lookhere(home, ["mark", "live"]);
    expect(only.exitCode, String(only.stderr)).toBe(0);
    await lookhere(home, ["record", "stop", "--json"]);
    const r = await lookhere(home, ["mark", "--recording", s.id, "--at", "10", "later"], { extraEnv: { LOOKHERE_AUTHOR: "Other" } });
    expect(r.exitCode, String(r.stderr)).toBe(0);
    const ex = await readRecording(s.dir);
    // The player matches agent marks by manifest author name.
    expect(ex.marks.find((m) => m.label === "later")?.author).toBe(ex.manifest.author.name);
    expect(ex.marks.map((m) => [m.label, m.atMs >= 0])).toEqual([["later", true], ["live", true]]);
    expect(ex.marks.find((m) => m.label === "later")?.atMs).toBe(10);

    const missing = await lookhere(home, ["mark", "--recording", "ex_nope", "--at", "1", "x"]);
    expect(missing.exitCode).toBe(3);
    // marks.json is written with temp file + rename: no temp file left.
    expect((await readdir(s.dir)).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("mark --recording <file>.lookhere.html -> exit 1, HTML exports are read-only", async () => {
    const r = await lookhere(home, ["mark", "--recording", join(home, "x.lookhere.html"), "--at", "1", "x"]);
    expect(r.exitCode).toBe(1);
    expect(String(r.stderr).trim()).toBe("HTML exports are read-only; mark the recording folder or id.");
  });

  it("list --json contains the new id first", async () => {
    const c = await chrome();
    const s = await start(c, "Newest");
    await lookhere(home, ["record", "stop", s.session, "--json"]);
    const r = await lookhere(home, ["list", "--json"]);
    expect(r.exitCode).toBe(0);
    const list = JSON.parse(String(r.stdout)) as { id: string; title: string; createdAt: string; durationMs: number }[];
    expect(list.length).toBeGreaterThanOrEqual(2);
    expect(list[0]).toMatchObject({ id: s.id, title: "Newest" });
    expect(list[0]!.durationMs).toBeGreaterThan(0);
  });

  it("stop of an unknown session -> exit 3; bad --cdp -> exit 2", async () => {
    const r = await lookhere(home, ["record", "stop", "deadbeef"]);
    expect(r.exitCode).toBe(3);
    const bad = await lookhere(home, ["record", "start", "--cdp", "1", "--title", "x"]);
    expect(bad.exitCode).toBe(2);
    expect(String(bad.stderr).trim().split("\n")).toHaveLength(1);
  });

  it("a stale .sock (ping fails, no daemon) is removed; a starting session (.json, live pid) is kept", async () => {
    const dir = join(home, "sessions");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "0badf00d.sock"), "");
    const starting = { session: "5ca1ab1e", id: "ex_x", dir: "/x", pid: process.pid, title: "t", cdp: "1", startedAt: "" };
    await writeFile(join(dir, "5ca1ab1e.json"), JSON.stringify(starting));
    try {
      const r = await lookhere(home, ["mark", "x"]);
      expect(r.exitCode).toBe(1);
      expect(existsSync(join(dir, "0badf00d.sock"))).toBe(false);
      expect(existsSync(join(dir, "5ca1ab1e.json"))).toBe(true);
    } finally {
      // Its pid is this test process: cleanupSessions must not see it.
      await rm(join(dir, "5ca1ab1e.json"), { force: true });
    }
  });

  it("SIGTERM to record run mid-cmd -> the cmd gets it, session finalized, no daemon left", async () => {
    const c = await chrome();
    const marker = join(home, `cmd-${Date.now()}`);
    // The cmd writes "started" once it runs, and "sigterm" when the forwarded signal reaches it.
    const script = [
      "const fs = require('node:fs');",
      `const m = ${JSON.stringify(marker)};`,
      "process.on('SIGTERM', () => { fs.writeFileSync(m + '.sigterm', ''); process.exit(143); });",
      "fs.writeFileSync(m + '.started', '');",
      "setTimeout(() => {}, 20000);",
    ].join(" ");
    const sub = lookhere(home, ["record", "run", "--cdp", String(c.port), "--title", "Killed", "--", process.execPath, "-e", script]);
    const info = await runningInfo();
    await expect.poll(() => existsSync(`${marker}.started`), { timeout: 30_000 }).toBe(true);
    sub.kill("SIGTERM");
    const r = await sub;
    expect(existsSync(`${marker}.sigterm`), "the cmd did not get SIGTERM: the start path ran, not the cmd path").toBe(true);
    expect(r.exitCode, String(r.stderr)).toBe(143);
    const res = JSON.parse(String(r.stdout)) as StopResult;
    expect(res.id, JSON.stringify(res)).toBe(info.id);
    expect((await readRecording(res.dir)).manifest.durationMs).toBe(res.durationMs);
    await expect.poll(() => alive(info.pid), { timeout: 10_000 }).toBe(false);
    expect(await sessionFiles()).toEqual([]);
  });

  it("LOOKHERE_MAX_MS: a session nobody stops finalizes by itself", async () => {
    const c = await chrome();
    const r = await lookhere(home, ["record", "start", "--cdp", String(c.port), "--title", "Forgot", "--json"], {
      extraEnv: { LOOKHERE_MAX_MS: "4000" },
    });
    expect(r.exitCode, String(r.stderr)).toBe(0);
    const s = JSON.parse(String(r.stdout)) as Started;
    const info = await runningInfo();
    await expect.poll(() => alive(info.pid), { timeout: 20_000 }).toBe(false);
    expect(await sessionFiles()).toEqual([]);
    const ex = await readRecording(s.dir);
    expect(ex.manifest.incomplete).toBe(false);
    // The timer starts after "ready", so the recording lasts at least the limit.
    expect(ex.manifest.durationMs).toBeGreaterThanOrEqual(3500);
  });

  it("maxMs: default, clamp to 2**31-1, bad values", () => {
    expect(maxMs(undefined)).toBe(DEFAULT_MAX_MS);
    expect(maxMs("4000")).toBe(4000);
    expect(maxMs(String(2 ** 40))).toBe(2 ** 31 - 1);
    expect(maxMs("0")).toBe(DEFAULT_MAX_MS);
    expect(maxMs("1.5")).toBe(DEFAULT_MAX_MS);
  });

  it("2 tabs open -> record start warns on stderr (one line), JSON on stdout has the warning", async () => {
    const c = await chrome();
    const res = await fetch(`http://127.0.0.1:${c.port}/json/new?${encodeURIComponent(`${fixture.url}/page2`)}`, { method: "PUT" });
    expect(res.ok).toBe(true);
    const r = await lookhere(home, ["record", "start", "--cdp", String(c.port), "--title", "Tabs", "--json"]);
    expect(r.exitCode, String(r.stderr)).toBe(0);
    const lines = String(r.stderr).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^Warning: 2 tabs open; recording the first one: \S+$/);
    const s = JSON.parse(String(r.stdout)) as Started & { warnings: string[] };
    expect(s.warnings).toHaveLength(1);
    await lookhere(home, ["record", "stop", s.session, "--json"]);
  });

  it("a too long socket path -> exit 1 with a clear message, no folder made", async () => {
    const long = join(tmpdir(), `lookhere-long-${"x".repeat(100)}`);
    await rm(long, { recursive: true, force: true });
    const r = await lookhere(long, ["record", "start", "--cdp", "1", "--title", "x"]);
    expect(r.exitCode).toBe(1);
    expect(String(r.stderr).trim()).toMatch(/^The session socket path is too long \(\d+ bytes, max 103\): .*Set LOOKHERE_HOME to a shorter folder\.$/);
    expect(existsSync(long)).toBe(false);
  });

  it("--version prints the package version", async () => {
    const r = await lookhere(home, ["--version"]);
    expect(String(r.stdout).trim()).toBe(pkg.version);
  });
});
