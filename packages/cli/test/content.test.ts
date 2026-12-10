import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readRecording, type Skip } from "@lookhere/format";
import { findFfmpeg } from "@lookhere/recorder";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseTime } from "../src/commands/mark.js";
import { withAutoSkips } from "../src/core/write.js";
import { extractFromHtml } from "../src/html.js";
import { lookhere as runCli } from "./helpers.js";

const run = promisify(execFile);
const SAMPLE = fileURLToPath(new URL("./sample", import.meta.url));

async function lookhere(home: string, args: string[], extraEnv?: Record<string, string>) {
  const r = await runCli(home, args, { cwd: home, ...(extraEnv ? { extraEnv } : {}) });
  return { exitCode: r.exitCode, stdout: String(r.stdout), stderr: String(r.stderr).trim() };
}

describe("parseTime", () => {
  it.each([
    ["1500", 1500],
    ["0", 0],
    ["0:03", 3000],
    ["1:05", 65_000],
    ["0:02.5", 2500],
    ["12:00.125", 720_125],
  ])("%s -> %i ms", (v, ms) => expect(parseTime("--from", v)).toBe(ms));
  it.each(["", "1:5", "1:60", "a", "-1", "1.5", "1:00.1234"])("%j is refused", (v) => {
    expect(() => parseTime("--from", v)).toThrow(/--from takes ms or m:ss/);
  });
});

describe("withAutoSkips", () => {
  const agent: Skip = { id: "s1", fromMs: 0, toMs: 1000, source: "agent", author: "Claude" };
  const oldAuto: Skip = { id: "s2", fromMs: 5000, toMs: 9000, source: "auto", reason: "no change on screen", author: "lookhere" };
  it("keeps agent skips, replaces auto skips, sorted by time", () => {
    expect(withAutoSkips([oldAuto, agent], [{ fromMs: 2000, toMs: 4000 }])).toEqual([
      agent,
      { id: "s2", fromMs: 2000, toMs: 4000, source: "auto", reason: "no change on screen", author: "lookhere" },
    ]);
  });
});

describe("skip, intro, mark --expected/--actual/--dull on a finished recording", () => {
  let home: string;
  let id: string;
  let dir: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-content-"));
    id = (JSON.parse(await readFile(join(SAMPLE, "manifest.json"), "utf8")) as { id: string }).id;
    dir = join(home, "recordings", id);
    await cp(SAMPLE, dir, { recursive: true });
    // A synthetic video: 1 s moving, then 3.48 s still (the sample video has no still part).
    await run(findFfmpeg(), [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=1",
      "-f", "lavfi", "-i", "color=c=blue:size=320x240:rate=25:duration=3.48",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]", "-map", "[v]", "-pix_fmt", "yuv420p", join(dir, "video.mp4"),
    ]);
  });
  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("skip --from m:ss --to ms --reason writes an agent skip (author $LOOKHERE_AUTHOR)", async () => {
    const r = await lookhere(home, ["skip", id, "--from", "0:01", "--to", "2500", "--reason", "loading", "--json"], { LOOKHERE_AUTHOR: "Codex" });
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    const skip = { id: "s1", fromMs: 1000, toMs: 2500, source: "agent", reason: "loading", author: "Codex" };
    expect(JSON.parse(r.stdout)).toEqual(skip);
    expect((await readRecording(dir)).skips).toEqual([skip]);
  });

  it("skip: default author Claude, text output", async () => {
    const r = await lookhere(home, ["skip", id, "--from", "3000", "--to", "0:04"]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("Skip s2 0:03-0:04 (plays fast)");
    expect((await readRecording(dir)).skips?.[1]).toMatchObject({ id: "s2", author: "Claude", source: "agent" });
  });

  it("skip: --to before --from, or after the end, is refused", async () => {
    expect((await lookhere(home, ["skip", id, "--from", "2000", "--to", "1000"])).stderr).toBe("--to must be after --from.");
    expect((await lookhere(home, ["skip", id, "--from", "0", "--to", "9:00"])).stderr).toBe("--to 540000 is after the end of the recording (4480 ms).");
    expect((await lookhere(home, ["skip", id, "--from", "x", "--to", "1000"])).stderr).toMatch(/^--from takes ms or m:ss/);
  });

  it("intro sets manifest.intro (3500 ms) and kind, with the kind prefix", async () => {
    const r = await lookhere(home, ["intro", id, "Saving fails with 500", "--kind", "feature", "--json"]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ kind: "feature", intro: { text: "Feature idea: Saving fails with 500.", durMs: 3500 } });
    const m = (await readRecording(dir)).manifest;
    expect(m.kind).toBe("feature");
    expect(m.intro).toEqual({ text: "Feature idea: Saving fails with 500.", durMs: 3500 });
    expect(m.version).toBe("1.7.0");
  });

  it("intro: a prefix (any case) sets the kind when --kind is not given", async () => {
    await lookhere(home, ["intro", id, "demo: The upload flow."]);
    const m = (await readRecording(dir)).manifest;
    expect(m.intro?.text).toBe("Demo: The upload flow.");
    expect(m.kind).toBe("demo");
  });

  it("intro: --kind wins over a different prefix and replaces it", async () => {
    const r = await lookhere(home, ["intro", id, "Bug report: Dark mode", "--kind", "feature"]);
    expect(r.stdout.trim()).toBe("Intro (feature): Feature idea: Dark mode.");
  });

  it("intro: no text = kind + title; bad kind refused", async () => {
    const r = await lookhere(home, ["intro", id, "--kind", "bug"]);
    expect(r.stdout.trim()).toBe("Intro (bug): Bug report: Load fails with 500.");
    expect((await lookhere(home, ["intro", id, "x", "--kind", "idea"])).stderr).toBe('--kind takes bug, feature, demo, not "idea".');
  });

  it("mark --expected --actual --dull on a finished recording", async () => {
    const r = await lookhere(home, ["mark", "4. Save", "--recording", id, "--at", "4000", "--expected", "Saved", "--actual", "500 error", "--dull", "--json"]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ id: "m4", atMs: 4000, expected: "Saved", actual: "500 error", dull: true });
    expect((await readRecording(dir)).marks[3]).toMatchObject({ expected: "Saved", actual: "500 error", dull: true });
  });

  it("read summary shows kind, intro, skips and the mark story", async () => {
    const r = await lookhere(home, ["read", "summary", id]);
    expect(r.stdout).toContain("Kind: bug");
    expect(r.stdout).toContain("Intro: Bug report: Load fails with 500. (0:00-0:03)");
    expect(r.stdout).toContain("Skips: 2 (2 agent, 0 auto)");
    expect(r.stdout).toContain("[0:04 m4] 4. Save (expected: Saved; actual: 500 error) [dull]");
    const j = JSON.parse((await lookhere(home, ["read", "summary", id, "--json"])).stdout);
    expect(j).toMatchObject({ kind: "bug", intro: { durMs: 3500 }, skips: { agent: 2, auto: 0 } });
  });

  it("export adds auto skips (frozen video) to the export, keeps agent skips, does not write the folder", async () => {
    // An old auto skip in the folder: replaced in the export.
    const ex = await readRecording(dir);
    const old: Skip = { id: "s9", fromMs: 100, toMs: 200, source: "auto", reason: "no change on screen", author: "lookhere" };
    await writeFile(join(dir, "skips.json"), JSON.stringify([...ex.skips!, old]));
    const out = join(home, "e.lookhere.html");
    const r = await lookhere(home, ["export", id, "--out", out]);
    expect(r.exitCode, r.stderr).toBe(0);
    const skips = extractFromHtml(await readFile(out, "utf8")).recording.skips!;
    expect(skips.filter((s) => s.source === "agent").map((s) => s.id)).toEqual(["s1", "s2"]);
    // The old auto skip is replaced by the still part of the video (1 s to the end).
    const auto = skips.filter((s) => s.source === "auto");
    expect(auto).toHaveLength(1);
    expect(auto[0]).toMatchObject({ toMs: 4480, reason: "no change on screen", author: "lookhere" });
    expect(auto[0]!.fromMs).toBeGreaterThanOrEqual(900);
    expect(auto[0]!.fromMs).toBeLessThanOrEqual(1100);
    // The folder is not changed by export.
    expect((await readRecording(dir)).skips).toContainEqual(old);
  });

  it("export with no ffmpeg: no error, old skips kept", async () => {
    const out = join(home, "f.lookhere.html");
    const r = await lookhere(home, ["export", id, "--out", out], { LOOKHERE_FFMPEG: "/nonexistent/ffmpeg" });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(extractFromHtml(await readFile(out, "utf8")).recording.skips!.find((s) => s.id === "s9")).toBeDefined();
  });
});
