import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FORMAT_VERSION,
  type Recording,
  envVar,
  lookhereHome,
  isCompatible,
  newRecordingId,
  readRecording,
  recordingsDir,
  writeRecording,
} from "../src/index.js";

function sample(): Recording {
  return {
    manifest: {
      version: FORMAT_VERSION,
      id: "ex_01jabcdefghjkmnpqrstvwxyz0",
      title: "Required toggle does not save",
      createdAt: "2026-12-03T10:00:00.000Z",
      durationMs: 27000,
      author: { kind: "agent", name: "Claude" },
      env: {
        url: "https://example.test/queues",
        browser: "Chrome 131",
        os: "macOS",
        viewport: { width: 1280, height: 800 },
      },
      links: { jira: ["DEMO-1"] },
      sanitizer: { headers: 2, params: 1, bodyKeys: 0, inputs: 1 },
      files: { video: "video.mp4" },
    },
    events: [
      { t: 0, type: "navigation", url: "https://example.test/queues", kind: "load" },
      { t: 120, type: "console", level: "warn", text: "deprecated", source: { url: "app.js", line: 3 } },
      {
        t: 400,
        type: "network",
        id: "1",
        method: "GET",
        url: "https://example.test/api/schemas",
        status: 200,
        resourceType: "Fetch",
        mimeType: "application/json",
        durationMs: 50,
        reqHeaders: { accept: "application/json" },
        resHeaders: { "content-type": "application/json" },
        resBody: "{\"ok\":true}",
      },
      { t: 900, type: "action", kind: "click", selector: "button#save", text: "Save", x: 10, y: 20 },
      { t: 1000, type: "error", text: "TypeError: x is undefined", stack: "at a.js:1" },
      { t: 1100, type: "info", text: "recording stopped" },
    ],
    marks: [{ id: "m1", atMs: 900, label: "Click save", narration: "Now I click save.", author: "Claude" }],
    annotations: [
      {
        id: "a1",
        fromMs: 800,
        toMs: 1800,
        shape: "box",
        rect: { x: 1, y: 2, w: 30, h: 40 },
        selector: "button#save",
        author: "Claude",
      },
    ],
    comments: [{ id: "c1", atMs: 900, body: "Here it fails.", author: "Jan", createdAt: "2026-12-03T10:05:00.000Z" }],
    skips: [],
  };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "lookhere-format-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("@lookhere/format", () => {
  it("roundtrip: writeRecording then readRecording returns deep-equal data", async () => {
    const ex = sample();
    await writeRecording(dir, ex);
    expect(await readRecording(dir)).toEqual(ex);
  });

  it("missing optional files read as empty arrays", async () => {
    const ex = sample();
    await writeFile(join(dir, "manifest.json"), JSON.stringify(ex.manifest));
    const read = await readRecording(dir);
    expect(read).toEqual({ manifest: ex.manifest, events: [], marks: [], annotations: [], comments: [], skips: [] });
  });

  it('rejects manifest with version "2.0.0"', async () => {
    const ex = sample();
    await writeRecording(dir, ex);
    await writeFile(join(dir, "manifest.json"), JSON.stringify({ ...ex.manifest, version: "2.0.0" }));
    await expect(readRecording(dir)).rejects.toThrow("unsupported version 2.0.0");
  });

  it("reads a 1.0.0 manifest and round-trips narration (1.1.0)", async () => {
    const ex = sample();
    ex.manifest.version = "1.0.0";
    await writeRecording(dir, ex);
    expect((await readRecording(dir)).manifest.version).toBe("1.0.0");
    ex.manifest.version = FORMAT_VERSION;
    ex.manifest.narration = { provider: "say", voice: "Samantha", overflow: [{ markId: "m1", shiftedMs: 400, cut: false }] };
    await writeRecording(dir, ex);
    expect((await readRecording(dir)).manifest.narration).toEqual(ex.manifest.narration);
  });

  it("round-trips 1.2.0 fields: agent, kind, intro, nav cause, mark expected/actual/dull, skips", async () => {
    const ex = sample();
    ex.manifest.author = { kind: "agent", name: "Claude", agent: "claude" };
    ex.manifest.kind = "bug";
    ex.manifest.intro = { text: "Bug report: x.", durMs: 3200 };
    ex.events.push({ t: 5, type: "navigation", url: "https://a.test/", kind: "load", cause: "back" });
    ex.marks.push({ id: "m9", atMs: 10, label: "x", author: "Claude", expected: "e", actual: "a", dull: true });
    ex.skips = [{ id: "s1", fromMs: 100, toMs: 2000, source: "auto", reason: "frozen", author: "lookhere" }];
    await writeRecording(dir, ex);
    const back = await readRecording(dir);
    expect(back.manifest.author.agent).toBe("claude");
    expect(back.manifest.kind).toBe("bug");
    expect(back.manifest.intro).toEqual(ex.manifest.intro);
    expect(back.events.find((e) => e.type === "navigation" && e.cause === "back")).toBeTruthy();
    expect(back.marks.find((m) => m.id === "m9")).toEqual(ex.marks.at(-1));
    expect(back.skips).toEqual(ex.skips);
    expect(FORMAT_VERSION).toBe("1.7.0");
  });

  it("round-trips 1.6.0 env locale + timezone; a manifest without them still reads", async () => {
    const ex = sample();
    await writeRecording(dir, ex);
    expect((await readRecording(dir)).manifest.env.locale).toBeUndefined();
    ex.manifest.env = { ...ex.manifest.env, locale: "de-DE", timezone: "Europe/Berlin" };
    await writeRecording(dir, ex);
    const env = (await readRecording(dir)).manifest.env;
    expect(env.locale).toBe("de-DE");
    expect(env.timezone).toBe("Europe/Berlin");
  });

  it("rejects a non-string env.locale", async () => {
    const ex = sample();
    await writeRecording(dir, ex);
    await writeFile(join(dir, "manifest.json"), JSON.stringify({ ...ex.manifest, env: { ...ex.manifest.env, locale: 5 } }));
    await expect(readRecording(dir)).rejects.toThrow();
  });

  it("round-trips 1.4.0 scroll gesture fields; an old scroll without them still parses", async () => {
    const ex = sample();
    const gesture = { t: 950, type: "action" as const, kind: "scroll" as const, selector: "window", x: 0, y: 900, fromX: 0, fromY: 100, durMs: 420, ticks: [0, 60, 130] };
    ex.events.push(gesture, { t: 1050, type: "action", kind: "scroll", selector: "window", x: 0, y: 40 });
    await writeRecording(dir, ex);
    const back = await readRecording(dir);
    expect(back.events.find((e) => e.t === 950)).toEqual(gesture);
    expect(back.events.find((e) => e.t === 1050)).toEqual({ t: 1050, type: "action", kind: "scroll", selector: "window", x: 0, y: 40 });
  });

  it("round-trips 1.4.1 navigation startT; a navigation without it still parses", async () => {
    const ex = sample();
    const typed = { t: 1400, type: "navigation" as const, url: "https://a.test/x", kind: "load" as const, cause: "typed" as const, startT: 1180 };
    ex.events.push(typed, { t: 1500, type: "navigation", url: "https://a.test/y", kind: "load", cause: "link" });
    await writeRecording(dir, ex);
    const back = await readRecording(dir);
    expect(back.events.find((e) => e.t === 1400)).toEqual(typed);
    expect(back.events.find((e) => e.t === 1500)).not.toHaveProperty("startT");
  });

  it("rejects a scroll with more than 40 ticks or a negative durMs", async () => {
    const ex = sample();
    await writeRecording(dir, ex);
    const bad = (extra: object) =>
      writeFile(join(dir, "events.jsonl"), `${JSON.stringify({ t: 1, type: "action", kind: "scroll", selector: "window", ...extra })}\n`);
    await bad({ ticks: Array.from({ length: 41 }, (_, i) => i) });
    await expect(readRecording(dir)).rejects.toThrow("events.jsonl line 1");
    await bad({ durMs: -1 });
    await expect(readRecording(dir)).rejects.toThrow("events.jsonl line 1");
    await bad({ ticks: [0, 1.5] });
    await expect(readRecording(dir)).rejects.toThrow("events.jsonl line 1");
  });

  it("reads a recording without skips.json as no skips", async () => {
    const ex = sample();
    await writeRecording(dir, ex);
    await rm(join(dir, "skips.json"));
    expect((await readRecording(dir)).skips).toEqual([]);
  });

  it("isCompatible accepts 1.x.x only", () => {
    expect(isCompatible("1.4.2")).toBe(true);
    expect(isCompatible(FORMAT_VERSION)).toBe(true);
    expect(isCompatible("2.0.0")).toBe(false);
    expect(isCompatible("0.9.0")).toBe(false);
    expect(isCompatible("1.0")).toBe(false);
  });

  it("events.jsonl has one JSON object per line, in t order", async () => {
    const ex = sample();
    ex.events.reverse();
    await writeRecording(dir, ex);
    const raw = await readFile(join(dir, "events.jsonl"), "utf8");
    const lines = raw.trimEnd().split("\n");
    expect(lines).toHaveLength(ex.events.length);
    const ts = lines.map((line) => (JSON.parse(line) as { t: number }).t);
    expect(ts).toEqual([0, 120, 400, 900, 1000, 1100]);
  });

  describe("truncated last line in events.jsonl (crash)", () => {
    const good = '{"t":0,"type":"info","text":"a"}\n{"t":5,"type":"info","text":"b"}\n';
    const cut = '{"t":9,"type":"info","te';

    async function write(incomplete: boolean | undefined, events: string) {
      const m = { ...sample().manifest, ...(incomplete === undefined ? {} : { incomplete }) };
      await writeFile(join(dir, "manifest.json"), JSON.stringify(m));
      await writeFile(join(dir, "events.jsonl"), events);
    }

    it("incomplete: true -> the truncated last line is skipped", async () => {
      await write(true, good + cut);
      const ex = await readRecording(dir);
      expect(ex.events.map((e) => e.t)).toEqual([0, 5]);
    });

    it("incomplete: true -> events in arrival order are sorted by t", async () => {
      await write(true, '{"t":7,"type":"info","text":"x"}\n' + good);
      const ex = await readRecording(dir);
      expect(ex.events.map((e) => e.t)).toEqual([0, 5, 7]);
    });

    it("incomplete not set -> throws with the line number", async () => {
      await write(undefined, good + cut);
      await expect(readRecording(dir)).rejects.toThrow(/events\.jsonl line 3/);
    });

    it("incomplete: true, bad line in the middle -> throws with the line number", async () => {
      await write(true, `${good}${cut}\n{"t":12,"type":"info","text":"c"}\n`);
      await expect(readRecording(dir)).rejects.toThrow(/events\.jsonl line 3/);
    });

    it("incomplete: true, schema-invalid last line -> still throws", async () => {
      await write(true, `${good}{"t":-1,"type":"info","text":"c"}\n`);
      await expect(readRecording(dir)).rejects.toThrow(/events\.jsonl line 3/);
    });
  });

  it("newRecordingId() matches /^lh_[0-9a-z]{26}$/", () => {
    const id = newRecordingId();
    expect(id).toMatch(/^lh_[0-9a-z]{26}$/);
    expect(newRecordingId()).not.toBe(id);
  });

  it("lookhereHome() uses $LOOKHERE_HOME, else $EXHIBIT_HOME, else ~/.lookhere", () => {
    expect(lookhereHome({ LOOKHERE_HOME: "/tmp/eh", EXHIBIT_HOME: "/tmp/old" })).toBe("/tmp/eh");
    expect(lookhereHome({ LOOKHERE_HOME: "", EXHIBIT_HOME: "/tmp/old" })).toBe("/tmp/old");
    vi.stubEnv("LOOKHERE_HOME", "/tmp/eh");
    expect(lookhereHome()).toBe("/tmp/eh");
    vi.unstubAllEnvs();
  });

  it("lookhereHome(): ~/.lookhere, else the old ~/.exhibit (with one hint on stderr)", async () => {
    const base = await mkdtemp(join(tmpdir(), "lookhere-base-"));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(lookhereHome({}, base)).toBe(join(base, ".lookhere"));
      await mkdir(join(base, ".exhibit"));
      expect(lookhereHome({}, base)).toBe(join(base, ".exhibit"));
      expect(lookhereHome({}, base)).toBe(join(base, ".exhibit"));
      expect(stderr).toHaveBeenCalledTimes(1);
      expect(String(stderr.mock.calls[0]![0])).toContain("move ~/.exhibit to ~/.lookhere");
      await mkdir(join(base, ".lookhere"));
      expect(lookhereHome({}, base)).toBe(join(base, ".lookhere"));
    } finally {
      stderr.mockRestore();
      await rm(base, { recursive: true, force: true });
    }
  });

  it("recordingsDir(): <home>/recordings, else the old <home>/exhibits", async () => {
    const home = await mkdtemp(join(tmpdir(), "lookhere-dirs-"));
    try {
      expect(recordingsDir(home)).toBe(join(home, "recordings"));
      await mkdir(join(home, "exhibits"));
      expect(recordingsDir(home)).toBe(join(home, "exhibits"));
      await mkdir(join(home, "recordings"));
      expect(recordingsDir(home)).toBe(join(home, "recordings"));
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("envVar(): LOOKHERE_<name>, else the old EXHIBIT_<name>", () => {
    expect(envVar("AUTHOR", { LOOKHERE_AUTHOR: "New", EXHIBIT_AUTHOR: "Old" })).toBe("New");
    expect(envVar("AUTHOR", { EXHIBIT_AUTHOR: "Old" })).toBe("Old");
    expect(envVar("AUTHOR", { LOOKHERE_AUTHOR: "", EXHIBIT_AUTHOR: "Old" })).toBe("Old");
    expect(envVar("AUTHOR", {})).toBeUndefined();
  });

  it("loads an old Exhibit folder (format 1.0.0, ex_ id, no skips.json)", async () => {
    const old = await readRecording(fileURLToPath(new URL("./fixture/exhibit-1.0.0", import.meta.url)));
    expect(old.manifest.version).toBe("1.0.0");
    expect(old.manifest.id).toMatch(/^ex_[0-9a-z]{26}$/);
    expect(old.manifest.title).toBe("Load fails with 500");
    expect(old.events.length).toBeGreaterThan(0);
    expect(old.marks.length).toBe(3);
    expect(old.skips).toEqual([]);
  });
});
