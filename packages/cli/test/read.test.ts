import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentText, readRecording, type RecordingEvent } from "@lookhere/format";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { extractFromHtml } from "../src/html.js";
import { lookhere as runCli } from "./helpers.js";

const SAMPLE = fileURLToPath(new URL("./sample", import.meta.url));

/** The built CLI, with stdout/stderr as strings. */
async function lookhere(home: string, args: string[], extraEnv?: Record<string, string>) {
  const r = await runCli(home, args, extraEnv ? { extraEnv } : {});
  return { exitCode: r.exitCode, stdout: String(r.stdout), stderr: String(r.stderr) };
}

describe("lookhere read", () => {
  let home: string;
  let out: string;
  let id: string;

  beforeAll(async () => {
    [home, out] = await Promise.all([mkdtemp(join(tmpdir(), "lookhere-read-")), mkdtemp(join(tmpdir(), "lookhere-frames-"))]);
    id = (JSON.parse(await readFile(join(SAMPLE, "manifest.json"), "utf8")) as { id: string }).id;
    await cp(SAMPLE, join(home, "recordings", id), { recursive: true });
  });

  afterAll(async () => {
    await Promise.all([rm(home, { recursive: true, force: true }), rm(out, { recursive: true, force: true })]);
  });

  it("summary: the failed request, the mark labels and the times", async () => {
    const r = await lookhere(home, ["read", "summary", SAMPLE]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("/api/fail → 500");
    for (const label of ["1. Load data", "2. Fill login", "3. Crash"]) expect(r.stdout).toContain(label);
    expect(r.stdout).toContain("Load fails with 500");
    expect(r.stdout).toContain("https://example.atlassian.net/browse/DEMO-1");
    expect(r.stdout).toMatch(/^\[\d:\d\d m1\] 1\. Load data - Click Load/m);
  });

  it("summary --json: an object; the id and the folder give the same result", async () => {
    const a = await lookhere(home, ["read", "summary", SAMPLE, "--json"]);
    const b = await lookhere(home, ["read", "summary", id, "--json"]);
    expect(a.exitCode).toBe(0);
    expect(b.stdout).toBe(a.stdout);
    const s = JSON.parse(a.stdout) as { id: string; counts: Record<string, number>; errors: RecordingEvent[]; marks: unknown[] };
    expect(s.id).toBe(id);
    expect(s.marks).toHaveLength(3);
    expect(s.errors.length).toBeGreaterThan(0);
    expect(s.errors.length).toBeLessThanOrEqual(5);
    expect(s.counts.network).toBeGreaterThanOrEqual(2);
    // No duplicate "Failed to load resource" lines for requests already listed.
    expect(s.counts.errors).toBe(5);
    expect(s.errors.some((e) => e.type === "console" && e.text.startsWith("Failed to load resource"))).toBe(false);
    expect(s.errors.some((e) => e.type === "network" && (e.resBody !== undefined || e.reqBody !== undefined))).toBe(false);
  });

  it("network --status 5xx --json: exactly the /api/fail event", async () => {
    const r = await lookhere(home, ["read", "network", SAMPLE, "--status", "5xx", "--json"]);
    expect(r.exitCode).toBe(0);
    const evs = JSON.parse(r.stdout) as Extract<RecordingEvent, { type: "network" }>[];
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ type: "network", method: "GET", status: 500 });
    expect(new URL(evs[0]!.url).pathname).toBe("/api/fail");
    expect(evs[0]!.resBody).toBeUndefined(); // bodies only with --bodies
  });

  it("network text: one line per request; --bodies adds the body", async () => {
    const r = await lookhere(home, ["read", "network", SAMPLE, "--host", "127.0.0.1", "--method", "get"]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toMatch(/^\[\d:\d\d #\d+\] GET http:\/\/127\.0\.0\.1:4173\/api\/fail → 500 \(Fetch, \d+ms\)$/m);
    const b = await lookhere(home, ["read", "network", SAMPLE, "--status", "404", "--method", "POST", "--bodies"]);
    expect(b.stdout).toContain("/api/save → 404");
    expect(b.stdout).toContain('{"draft":true}');
    expect(b.stdout).toContain("not found");
    const none = await lookhere(home, ["read", "network", SAMPLE, "--host", "example.com", "--json"]);
    expect(JSON.parse(none.stdout)).toEqual([]);
  });

  it("console --level error: only error-level lines", async () => {
    const r = await lookhere(home, ["read", "console", SAMPLE, "--level", "error", "--json"]);
    expect(r.exitCode).toBe(0);
    const evs = JSON.parse(r.stdout) as RecordingEvent[];
    expect(evs.length).toBeGreaterThan(0);
    for (const e of evs) expect(e.type === "error" || (e.type === "console" && e.level === "error")).toBe(true);
    const text = await lookhere(home, ["read", "console", SAMPLE, "--level", "error"]);
    const lines = text.stdout.trim().split("\n");
    expect(lines).toHaveLength(evs.length);
    expect(text.stdout).not.toContain("fixture warn");
    const after = await lookhere(home, ["read", "console", SAMPLE, "--after", "3000", "--limit", "1", "--json"]);
    const a = JSON.parse(after.stdout) as RecordingEvent[];
    expect(a).toHaveLength(1);
    expect(a[0]!.t).toBeGreaterThanOrEqual(3000);
  });

  it("actions, marks, annotations", async () => {
    const actions = JSON.parse((await lookhere(home, ["read", "actions", SAMPLE, "--json"])).stdout) as RecordingEvent[];
    expect(actions.length).toBeGreaterThanOrEqual(3);
    expect(actions.every((e) => e.type === "action")).toBe(true);
    const text = (await lookhere(home, ["read", "actions", SAMPLE])).stdout;
    expect(text).toContain("click #load");
    expect(text).not.toContain("hunter2");
    const marks = await lookhere(home, ["read", "marks", SAMPLE]);
    expect(marks.stdout.trim().split("\n")).toHaveLength(3);
    const ann = await lookhere(home, ["read", "annotations", SAMPLE, "--json"]);
    expect(JSON.parse(ann.stdout)).toEqual([]);
  });

  it("frames --overview writes a JPG grid", async () => {
    const r = await lookhere(home, ["read", "frames", SAMPLE, "--overview", "--out", out]);
    expect(r.exitCode).toBe(0);
    const path = r.stdout.trim().split("\n")[0]!.split("  tiles")[0]!;
    expect(path.endsWith(".jpg")).toBe(true);
    expect(existsSync(path)).toBe(true);
    const width = Number(
      execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width", "-of", "csv=p=0", path], {
        encoding: "utf8",
      }).trim(),
    );
    expect(width).toBe(1920); // 3 tiles x 640 px
    // Text mode always names the tile times (labels may not be drawn).
    expect(r.stdout).toMatch(/tiles \(left to right, top to bottom\): (\d:\d\d ){8}\d:\d\d/);
    expect(r.stdout).toContain("0:00 0:00 0:01");
  });

  it("frames --at writes one JPG per time", async () => {
    const r = await lookhere(home, ["read", "frames", SAMPLE, "--at", "1000,4000", "--out", out, "--json"]);
    expect(r.exitCode).toBe(0);
    const files = JSON.parse(r.stdout) as { path: string; times: number[] }[];
    expect(files.map((f) => f.times)).toEqual([[1000], [4000]]);
    for (const f of files) expect(existsSync(f.path)).toBe(true);
  });

  it("frames burns in the blur annotations (as export does); --raw does not", async () => {
    const dir = join(home, "blurred");
    await cp(SAMPLE, dir, { recursive: true });
    const rect = { x: 0, y: 10, w: 220, h: 50 }; // the "Exhibit fixture" title
    const blurs = [
      { id: "b1", fromMs: 0, toMs: 3000, shape: "blur", rect, author: "test" },
      { id: "b2", fromMs: 3500, toMs: 4000, shape: "blur", rect: { x: 600, y: 600, w: 50, h: 50 }, author: "test" },
    ];
    await writeFile(join(dir, "annotations.json"), JSON.stringify(blurs));
    const at = async (args: string[]) => {
      const o = await mkdtemp(join(tmpdir(), "lookhere-frames-b-"));
      const r = await lookhere(home, ["read", "frames", dir, "--at", "1000", "--out", o, "--json", ...args]);
      expect(r.stderr).toBe("");
      const [f] = JSON.parse(r.stdout) as { path: string; blurred?: number }[];
      const gray = execFileSync(
        "ffmpeg",
        ["-hide_banner", "-loglevel", "error", "-i", f!.path, "-vf", `crop=${rect.w - 8}:${rect.h - 8}:${rect.x + 4}:${rect.y + 4}`, "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"],
        { maxBuffer: 16 * 1024 * 1024 },
      );
      return { f: f!, gray };
    };
    const blurred = await at([]);
    const raw = await at(["--raw"]);
    expect(blurred.f.blurred).toBe(1); // only b1 is on screen at 1000 ms
    expect(raw.f.blurred).toBeUndefined();
    // Blur smooths the rect: less change between neighbour pixels than in the raw frame.
    const edges = (b: Buffer) => b.reduce((sum, v, i) => (i > 0 ? sum + Math.abs(v - b[i - 1]!) : sum), 0);
    expect(edges(blurred.gray)).toBeLessThan(edges(raw.gray) * 0.8);
    const text = await lookhere(home, ["read", "frames", dir, "--overview", "--out", out]);
    expect(text.exitCode).toBe(0);
    expect(text.stdout).toMatch(/\(1 blur box burned in\)|\(2 blur boxes burned in\)/);
  });

  it("frames: no video gives exit 1; no mode gives exit 1", async () => {
    const dir = join(home, "novideo");
    await cp(SAMPLE, dir, { recursive: true });
    await rm(join(dir, "video.mp4"));
    const r = await lookhere(home, ["read", "frames", dir, "--overview"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/no video/i);
    expect((await lookhere(home, ["read", "frames", SAMPLE])).exitCode).toBe(1);
  });

  it("not found: exit 3", async () => {
    const r = await lookhere(home, ["read", "summary", "ex_nope"]);
    expect(r.exitCode).toBe(3);
    expect(r.stderr).toContain("ex_nope");
    expect((await lookhere(home, ["read", "console", join(home, "missing.lookhere.html")])).exitCode).toBe(3);
  });

  it("a .lookhere.html file: extractFromHtml reads the data slot", async () => {
    const ex = await readRecording(SAMPLE);
    ex.events.push({ t: 1, type: "console", level: "log", text: "</script><b>x</b>" });
    const payload = JSON.stringify({ recording: ex, media: { video: "AAAA" } }).replaceAll("</script", "<\\/script");
    const html = `<!doctype html><html><body><script id="lookhere-data" type="application/json">${payload}</script><script>1</script></body></html>`;
    const got = extractFromHtml(html);
    expect(got.recording).toEqual(ex);
    expect(got.media.video).toBe("AAAA");
    expect(() => extractFromHtml("<html></html>")).toThrow(/lookhere-data/);
  });

  it("read summary <sample>.lookhere.html (a real export) gives the same output as the folder; the temp folder is gone after exit", async () => {
    const file = join(home, "sample.lookhere.html");
    const exp = await lookhere(home, ["export", SAMPLE, "--out", file]);
    expect(exp.exitCode).toBe(0);
    const tmp = await mkdtemp(join(tmpdir(), "lookhere-tmp-"));
    try {
      const env = { TMPDIR: tmp };
      const html = await lookhere(home, ["read", "summary", file], env);
      const folder = await lookhere(home, ["read", "summary", SAMPLE]);
      expect(html.stderr).toBe("");
      expect(html.exitCode).toBe(0);
      // The export adds auto skips (frozen video); the rest is the same.
      expect(html.stdout.replace(/^Skips: .*\n/m, "")).toBe(folder.stdout);
      // frames needs the decoded video, so it proves the temp file worked.
      const frames = await lookhere(home, ["read", "frames", file, "--at", "1000", "--out", out], env);
      expect(frames.exitCode).toBe(0);
      expect(await readdir(tmp)).toEqual([]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("an old .exhibit.html (before the rename: exhibit-data slot, exhibit key) reads the same", async () => {
    const file = join(home, "new.lookhere.html");
    expect((await lookhere(home, ["export", SAMPLE, "--out", file])).exitCode).toBe(0);
    const html = await readFile(file, "utf8");
    const slot = '<script id="lookhere-data" type="application/json">{"recording":';
    expect(html).toContain(slot);
    const old = join(home, "old.exhibit.html");
    await writeFile(old, html.replace(slot, '<script id="exhibit-data" type="application/json">{"exhibit":'));
    expect(extractFromHtml(await readFile(old, "utf8")).recording).toEqual(extractFromHtml(html).recording);
    const a = await lookhere(home, ["read", "summary", old]);
    expect(a.exitCode).toBe(0);
    expect(a.stdout).toBe((await lookhere(home, ["read", "summary", file])).stdout);
  });

  it("an old home ($EXHIBIT_HOME, <home>/exhibits/<id>) still reads by id", async () => {
    const old = await mkdtemp(join(tmpdir(), "lookhere-oldhome-"));
    try {
      await cp(SAMPLE, join(old, "exhibits", id), { recursive: true });
      const r = await lookhere(home, ["read", "summary", id], { LOOKHERE_HOME: "", EXHIBIT_HOME: old });
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe((await lookhere(home, ["read", "summary", id])).stdout);
    } finally {
      await rm(old, { recursive: true, force: true });
    }
  });

  it("agentText(sample) snapshot", async () => {
    const text = agentText(await readRecording(SAMPLE));
    expect(text).toContain("/api/fail → 500");
    expect(text).toContain('{"draft":true}');
    expect(text).toContain("Response body:");
    expect(text).toContain("Response content-type: application/json");
    expect(text).not.toContain("Failed to load resource");
    expect(text).toMatchSnapshot();
  });
});
