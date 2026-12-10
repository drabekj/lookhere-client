import { execFile, execFileSync } from "node:child_process";
import { chmodSync, existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { promisify } from "node:util";
import { FORMAT_VERSION, calm, shiftTime, type Annotation, type Hold, type Mark, type RecordingEvent } from "@lookhere/format";
import { findFfmpeg } from "@lookhere/recorder";
import { sessionsDir, socketPath } from "@lookhere/recorder/ipc";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keptFrames } from "../src/narrate/freeze.js";
import { videoChanges } from "../src/narrate/hold.js";
import { mixClips, probeMs } from "../src/narrate/mix.js";
import { placeClips, type Clip } from "../src/narrate/plan.js";
import { pickProvider } from "../src/narrate/tts.js";
import { toVtt } from "../src/narrate/vtt.js";
import { lookhere as runCli } from "./helpers.js";

const run = promisify(execFile);
const SAMPLE = fileURLToPath(new URL("./sample", import.meta.url));
const FFMPEG = findFfmpeg();
// No real ElevenLabs key in these tests: `auto` must not call the API.
delete process.env.ELEVENLABS_API_KEY;
process.env.LOOKHERE_ELEVENLABS_ENV = "/nonexistent/elevenlabs.env";

const clip = (markId: string, atMs: number, durMs: number): Clip => ({ markId, atMs, durMs, text: `say ${markId}` });

/** A sine wave of `ms` length. */
async function sine(path: string, ms: number, freq = 440): Promise<void> {
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=${freq}:duration=${ms / 1000}`, "-ac", "1", path]);
}

function hasCommand(cmd: string): boolean {
  try {
    execFileSync("/bin/sh", ["-c", `command -v ${cmd}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function awsWorks(): boolean {
  try {
    execFileSync("aws", ["sts", "get-caller-identity"], { stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

describe("placeClips", () => {
  const none = { frames: [], points: [] };

  it("room after each clip: no hold, clips at 1x at their mark", () => {
    const r = placeClips([clip("m1", 1000, 1500), clip("m2", 4000, 1000)], none, 10_000);
    expect(r.holds).toEqual([]);
    expect(r.placed).toEqual([
      { markId: "m1", startMs: 1000, tempo: 1, endMs: 2500, text: "say m1", shiftedMs: 0, cut: false },
      { markId: "m2", startMs: 4000, tempo: 1, endMs: 5000, text: "say m2", shiftedMs: 0, cut: false },
    ]);
  });

  it("overlap with the next mark: hold E + calm - nextMark at the next mark; later clips move", () => {
    // m1 ends at 6000, calm(5000) = 1000: m2 at 3000 needs 4000 ms more.
    const r = placeClips([clip("m1", 1000, 5000), clip("m2", 3000, 1000), clip("m3", 9000, 500)], none, 20_000);
    expect(r.holds).toEqual([{ atMs: 3000, addMs: 4000, markId: "m1" }]);
    expect(r.placed.map((p) => [p.startMs, p.endMs, p.tempo])).toEqual([
      [1000, 6000, 1],
      [7000, 8000, 1],
      [13_000, 13_500, 1],
    ]);
  });

  it("a new change right after the clip gets a hold; a change after the calm does not", () => {
    // m1 ends at 2000, calm 700: a click at 2300 is 400 ms short.
    expect(placeClips([clip("m1", 1000, 1000)], { frames: [], points: [2300] }, 10_000).holds).toEqual([{ atMs: 2300, addMs: 400, markId: "m1" }]);
    expect(placeClips([clip("m1", 1000, 1000)], { frames: [], points: [2700] }, 10_000).holds).toEqual([]);
  });

  it("an animation that runs at the clip end does not count; the next new one does", () => {
    // Frames every 40 ms from 1800 to 2400 (it runs at 2000), then a new burst at 2650 (gap 250 ms).
    const frames = [...Array.from({ length: 16 }, (_, i) => 1800 + i * 40), 2650, 2690];
    expect(placeClips([clip("m1", 1000, 1000)], { frames, points: [] }, 10_000).holds).toEqual([{ atMs: 2650, addMs: 50, markId: "m1" }]);
  });

  it("the video end counts: the last clip gets frozen frames at the end", () => {
    const r = placeClips([clip("m1", 8000, 2500)], none, 10_000);
    expect(r.holds).toEqual([{ atMs: 10_000, addMs: 1200, markId: "m1" }]);
    expect(r.placed[0]).toMatchObject({ startMs: 8000, endMs: 10_500, cut: false });
  });

  it("frame grid: hold at the frame start before the change, length rounded up to whole frames", () => {
    const r = placeClips([clip("m1", 1000, 1000), clip("m2", 2010, 500)], none, 10_000, 40);
    // Needs 2700 - 2010 = 690 ms at 2010 -> at 2000, 720 ms (whole frames).
    expect(r.holds).toEqual([{ atMs: 2000, addMs: 720, markId: "m1" }]);
    expect(r.placed[1]!.startMs).toBe(2730);
  });

  it("an intro clip at 0 that runs past the first mark holds at the mark", () => {
    const r = placeClips([{ markId: "intro", atMs: 0, durMs: 3000, text: "Bug report: x." }, clip("m1", 1000, 500)], none, 10_000);
    expect(r.holds).toEqual([{ atMs: 1000, addMs: 2700, markId: "intro" }]);
    expect(r.placed[1]).toMatchObject({ markId: "m1", startMs: 3700, tempo: 1 });
  });

  it("sorts by time", () => {
    expect(placeClips([clip("m2", 3000, 100), clip("m1", 1000, 100)], none, 5000).placed.map((c) => c.markId)).toEqual(["m1", "m2"]);
  });
});

describe("toVtt", () => {
  it("one cue per mark, HH:MM:SS.mmm", () => {
    const vtt = toVtt([
      { markId: "m1", startMs: 1019, tempo: 1, endMs: 3500, text: "Click Load.", shiftedMs: 0, cut: false },
      { markId: "m2", startMs: 3_723_004, tempo: 1.1, endMs: 3_725_000, text: "Type <b> & go\nnow", shiftedMs: 0, cut: false },
    ]);
    expect(vtt).toBe(
      [
        "WEBVTT",
        "",
        "m1",
        "00:00:01.019 --> 00:00:03.500",
        "Click Load.",
        "",
        "m2",
        "01:02:03.004 --> 01:02:05.000",
        "Type &lt;b&gt; &amp; go now",
        "",
      ].join("\n"),
    );
  });
});

describe("mixClips", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-mix-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("output is AAC mono 48 kHz, exactly the video length", async () => {
    const a = join(dir, "a.wav");
    const b = join(dir, "b.wav");
    await Promise.all([sine(a, 1000), sine(b, 1500, 660)]);
    const placed = placeClips(
      [
        { markId: "m1", atMs: 500, durMs: await probeMs(a), text: "a" },
        { markId: "m2", atMs: 2300, durMs: await probeMs(b), text: "b" },
      ],
      { frames: [], points: [] },
      4500,
    ).placed;
    const out = join(dir, "audio.m4a");
    await mixClips([a, b], placed, 4000, out);
    expect(Math.abs((await probeMs(out)) - 4000)).toBeLessThanOrEqual(50);
    const ffprobe = join(FFMPEG.replace(/[^/]*$/, ""), "ffprobe");
    const { stdout } = await run(ffprobe.startsWith("/") ? ffprobe : "ffprobe", [
      "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,channels,sample_rate", "-of", "csv=p=0", out,
    ]);
    expect(stdout.trim()).toBe("aac,48000,1");
    // Sound starts at each clip start: 500 ms and 2300 ms.
    const sd = await run(FFMPEG, ["-hide_banner", "-i", out, "-af", "silencedetect=n=-40dB:d=0.1", "-f", "null", "-"]);
    const ends = [...sd.stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]) * 1000);
    expect(ends[0]).toBeCloseTo(500, -2);
    expect(ends[1]).toBeCloseTo(2300, -2);
  });
});

describe("providers", () => {
  let bin: string;
  beforeAll(async () => {
    bin = await mkdtemp(join(tmpdir(), "lookhere-bin-"));
    await writeFile(join(bin, "aws"), "#!/bin/sh\necho 'Unable to locate credentials' >&2\nexit 255\n");
    chmodSync(join(bin, "aws"), 0o755);
  });
  afterAll(async () => {
    await rm(bin, { recursive: true, force: true });
  });

  it("--provider polly with failing aws throws Polly failed", async () => {
    const p = pickProvider("polly", undefined, { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
    await expect(p.synth("Hi", join(bin, "x.mp3"))).rejects.toThrow(/^Polly failed: Unable to locate credentials/);
  });

  it("aws not installed: polly throws Polly failed", async () => {
    const p = pickProvider("polly", undefined, { env: { ...process.env, PATH: "/nonexistent" } });
    await expect(p.synth("Hi", join(bin, "x.mp3"))).rejects.toThrow(/^Polly failed: aws CLI not found/);
  });

  /** Fake `aws`: logs its args; fails for `--engine generative`, else writes a 1 s clip to the last arg. */
  async function engineBin(): Promise<{ dir: string; log: string; env: NodeJS.ProcessEnv }> {
    const dir = await mkdtemp(join(tmpdir(), "lookhere-bin-"));
    const log = join(dir, "args.log");
    await writeFile(
      join(dir, "aws"),
      `#!/bin/sh\necho "$*" >> "${log}"\nfor a; do out="$a"; done\n` +
        `case "$*" in *"--engine generative"*) echo 'An error occurred (ValidationException): This voice does not support the selected engine: generative' >&2; exit 254;; esac\n` +
        `exec "${FFMPEG}" -hide_banner -loglevel error -y -f lavfi -i sine=duration=1 -f aiff "$out"\n`,
    );
    chmodSync(join(dir, "aws"), 0o755);
    return { dir, log, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } };
  }

  it("polly defaults: generative engine, voice Stephen", () => {
    expect(pickProvider("polly")).toMatchObject({ name: "polly", voice: "Stephen", engine: "generative" });
    expect(pickProvider("auto", undefined, { env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })).toMatchObject({ name: "polly", voice: "Stephen", engine: "generative" });
    expect(pickProvider("polly", undefined, { engine: "standard" })).toMatchObject({ voice: "Joey", engine: "standard" });
    expect(pickProvider("say").engine).toBeUndefined();
  });

  it("default engine: generative fails -> one warning, neural from then on", async () => {
    const b = await engineBin();
    const warns: string[] = [];
    const p = pickProvider("polly", undefined, { env: b.env, warn: (l) => warns.push(l) });
    await p.synth("One.", join(b.dir, "1.mp3"));
    await p.synth("Two.", join(b.dir, "2.mp3"));
    expect(p).toMatchObject({ name: "polly", voice: "Stephen", engine: "neural" });
    expect(warns).toEqual(["Polly generative failed (An error occurred (ValidationException): This voice does not support the selected engine: generative); using neural."]);
    const calls = (await readFile(b.log, "utf8")).trim().split("\n");
    expect(calls.map((c) => c.match(/--engine (\w+)/)![1])).toEqual(["generative", "neural", "neural"]);
    expect(calls[0]).toContain("--voice-id Stephen");
    expect(calls[0]).toContain("--text=One.");
    expect(await probeMs(join(b.dir, "2.mp3"))).toBeGreaterThan(500);
    await rm(b.dir, { recursive: true, force: true });
  });

  it("explicit engine: no fallback", async () => {
    const b = await engineBin();
    const p = pickProvider("polly", "Danielle", { env: b.env, engine: "generative" });
    await expect(p.synth("Hi", join(b.dir, "x.mp3"))).rejects.toThrow(/^Polly failed: .*selected engine: generative/);
    const q = pickProvider("polly", undefined, { env: b.env, engine: "standard" });
    await q.synth("Hi", join(b.dir, "y.mp3"));
    expect(await readFile(b.log, "utf8")).toMatch(/--engine standard --voice-id Joey/);
    await rm(b.dir, { recursive: true, force: true });
  });

  it.skipIf(!hasCommand("say"))("real say writes an audio clip", async () => {
    const p = pickProvider("say");
    expect(p).toMatchObject({ name: "say", voice: "Samantha" });
    const out = join(bin, "say.aiff");
    await p.synth("Hello there.", out);
    expect(await probeMs(out)).toBeGreaterThan(200);
  });

  it.skipIf(!hasCommand("aws") || !awsWorks())("real Polly writes an mp3 clip", async () => {
    const p = pickProvider("polly");
    expect(p).toMatchObject({ name: "polly", voice: "Stephen", engine: "generative" });
    const out = join(bin, "polly.mp3");
    await p.synth("Hello there.", out);
    expect(await probeMs(out)).toBeGreaterThan(200);
  });
});

describe("lookhere narrate", () => {
  let home: string;
  let bin: string;
  let id: string;
  let dir: string;
  let PATH: string;

  /** Fake `say` (sine clip of 1 s to the -o path) and a failing `aws`. */
  beforeAll(async () => {
    [home, bin] = await Promise.all([mkdtemp(join(tmpdir(), "lookhere-narrate-")), mkdtemp(join(tmpdir(), "lookhere-bin-"))]);
    await writeFile(join(bin, "aws"), "#!/bin/sh\necho 'The security token included in the request is expired' >&2\nexit 255\n");
    await writeFile(
      join(bin, "say"),
      `#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; esac; shift; done\n` +
        `exec "${FFMPEG}" -hide_banner -loglevel error -y -f lavfi -i sine=duration=1 -f aiff "$out"\n`,
    );
    chmodSync(join(bin, "aws"), 0o755);
    chmodSync(join(bin, "say"), 0o755);
    PATH = `${bin}:${process.env.PATH}`;
    id = (JSON.parse(await readFile(join(SAMPLE, "manifest.json"), "utf8")) as { id: string }).id;
    dir = join(home, "recordings", id);
    await cp(SAMPLE, dir, { recursive: true });
  });
  afterAll(async () => {
    await Promise.all([rm(home, { recursive: true, force: true }), rm(bin, { recursive: true, force: true })]);
  });

  const narrate = async (args: string[]) => {
    const r = await runCli(home, ["narrate", ...args], { extraEnv: { PATH } });
    return { exitCode: r.exitCode, stdout: String(r.stdout), stderr: String(r.stderr) };
  };

  it("auto falls back to say with one warning, writes audio + captions + manifest", async () => {
    const r = await narrate([id, "--json"]);
    expect(r.stderr, r.stderr).toMatch(
      /^Polly generative failed \(The security token included in the request is expired\); using neural\.\nPolly failed \(The security token included in the request is expired\); using say\./,
    );
    expect(r.stderr.match(/Polly failed/g)).toHaveLength(1);
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout) as { provider: string; voice: string; clips: unknown[] };
    expect(out).toMatchObject({ provider: "say", voice: "Samantha" });
    // The intro clip first, then one per mark.
    expect(out.clips).toHaveLength(4);
    expect(out.clips[0]).toMatchObject({ markId: "intro", startMs: 0, text: "Okay, so, here's a bug. Load fails with 500." });

    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(manifest.files).toMatchObject({ video: "video.mp4", audio: "audio.m4a", captions: "captions.vtt" });
    expect(manifest.narration).toMatchObject({ provider: "say", voice: "Samantha", overflow: [] });
    // The intro (1 s) runs past m1 (1019 ms): a hold at m1 gives it its calm.
    expect(manifest.narration.holds[0]).toEqual({ atMs: 1000, addMs: 720 });
    // 1 s clip + 400 ms, at least 2 s.
    expect(manifest.intro).toEqual({ text: "Bug report: Load fails with 500.", durMs: 2000 });
    expect(manifest.version).toBe(FORMAT_VERSION);
    expect(existsSync(join(dir, "manifest.json.tmp"))).toBe(false);

    const vtt = await readFile(join(dir, "captions.vtt"), "utf8");
    expect(vtt).toContain("m1\n00:00:01.739 --> 00:00:02.739\nClick Load. The second request fails with 500.");
    expect(vtt).toContain("intro\n00:00:00.000 --> 00:00:01.000\nOkay, so, here's a bug. Load fails with 500.");
    expect(vtt.match(/-->/g)).toHaveLength(4);
    // The sample video has no still part; only the holds can be frozen long enough for auto skips.
    expect((JSON.parse(await readFile(join(dir, "skips.json"), "utf8")) as { source: string }[]).every((k) => k.source === "auto")).toBe(true);
    const videoMs = await probeMs(join(dir, "video.mp4"));
    expect(Math.abs((await probeMs(join(dir, "audio.m4a"))) - videoMs)).toBeLessThanOrEqual(50);
    // The video without holds stays next to it.
    expect(await probeMs(join(dir, "video.raw.mp4"))).toBe(4480);
  });

  it("re-running replaces both files", async () => {
    const r = await narrate([id, "--provider", "say"]);
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toBe("");
    expect(r.stdout).toMatch(/intro \+ 3 clips/);
    expect((await readFile(join(dir, "captions.vtt"), "utf8")).match(/-->/g)).toHaveLength(4);
  });

  it("uses manifest.intro.text; keeps agent skips, drops old auto skips", async () => {
    const m = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    m.intro = { text: "Feature idea: own words.", durMs: 3500 };
    await writeFile(join(dir, "manifest.json"), JSON.stringify(m));
    // An agent skip stays when narrate replaces the auto skips.
    await writeFile(
      join(dir, "skips.json"),
      JSON.stringify([
        { id: "s1", fromMs: 0, toMs: 500, source: "agent", author: "Claude" },
        { id: "s2", fromMs: 1000, toMs: 3000, source: "auto", reason: "no change on screen", author: "lookhere" },
      ]),
    );
    const r = await narrate([id, "--provider", "say", "--json"]);
    expect(r.exitCode, r.stderr).toBe(0);
    const after = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(after.intro.text).toBe("Feature idea: own words.");
    const skips = JSON.parse(await readFile(join(dir, "skips.json"), "utf8")) as { id: string; source: string; fromMs: number }[];
    expect(skips.filter((k) => k.source === "agent")).toEqual([{ id: "s1", fromMs: 0, toMs: 500, source: "agent", author: "Claude" }]);
    // The old auto skip (1000..3000) is gone; new ones come only from the holds.
    expect(skips.some((k) => k.source === "auto" && k.fromMs === 1000)).toBe(false);
  });

  it("--provider polly fails with a clear error", async () => {
    const r = await narrate([id, "--provider", "polly"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/^Polly generative failed \(.*\); using neural\.\nPolly failed: The security token included in the request is expired/);
  });

  it("no marks with narration: only the intro is spoken", async () => {
    const other = join(home, "recordings", "ex_empty");
    await cp(SAMPLE, other, { recursive: true });
    await writeFile(join(other, "marks.json"), JSON.stringify([{ id: "m1", atMs: 10, label: "x", narration: "  ", author: "a" }]));
    const r = await narrate([other, "--provider", "say", "--json"]);
    expect(r.exitCode, r.stderr).toBe(0);
    const out = JSON.parse(r.stdout) as { clips: { markId: string }[] };
    expect(out.clips.map((c) => c.markId)).toEqual(["intro"]);
    const vtt = await readFile(join(other, "captions.vtt"), "utf8");
    expect(vtt.match(/-->/g)).toHaveLength(1);
    expect(JSON.parse(await readFile(join(other, "manifest.json"), "utf8")).intro.text).toBe("Bug report: Load fails with 500.");
  });

  it("refuses an .html export", async () => {
    const r = await narrate([join(home, "x.lookhere.html")]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr.trim()).toBe("HTML exports are read-only; use the recording folder or id.");
  });

  it("refuses a recording that is still recording", async () => {
    // A fake session socket that answers ping, for this recording id.
    const session = "feedbeef";
    await mkdir(sessionsDir(home), { recursive: true });
    await writeFile(
      join(sessionsDir(home), `${session}.json`),
      JSON.stringify({ session, id, dir, pid: process.pid, title: "t", cdp: "", startedAt: new Date().toISOString() }),
    );
    const server = createServer((c) => c.once("data", () => c.end(`${JSON.stringify({ ok: true })}\n`)));
    await new Promise<void>((res) => server.listen(socketPath(session, home), res));
    try {
      const r = await narrate([id]);
      expect(r.exitCode).toBe(1);
      expect(r.stderr.trim()).toBe("Stop the recording first.");
    } finally {
      await new Promise((res) => server.close(res));
      await rm(join(sessionsDir(home), `${session}.json`), { force: true });
    }
  });

  it("Polly generative fails: neural for all clips, engine in manifest", async () => {
    const b = join(home, "bin-engine");
    await mkdir(b, { recursive: true });
    await writeFile(
      join(b, "aws"),
      `#!/bin/sh\nfor a; do out="$a"; done\n` +
        `case "$*" in *"--engine generative"*) echo 'Rate exceeded' >&2; exit 254;; esac\n` +
        `exec "${FFMPEG}" -hide_banner -loglevel error -y -f lavfi -i sine=duration=1 -f aiff "$out"\n`,
    );
    chmodSync(join(b, "aws"), 0o755);
    const r = await runCli(home, ["narrate", id, "--json"], { extraEnv: { PATH: `${b}:${PATH}` } });
    expect(r.exitCode, String(r.stderr)).toBe(0);
    expect(String(r.stderr).trim()).toBe("Polly generative failed (Rate exceeded); using neural.");
    expect(JSON.parse(String(r.stdout))).toMatchObject({ provider: "polly", voice: "Stephen", engine: "neural" });
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(manifest.narration).toMatchObject({ provider: "polly", voice: "Stephen", engine: "neural", overflow: [] });
  });

  /**
   * Fake `aws` + `say` that log "<engine> <out>" per call. Generative fails from call `genFail`
   * on; neural fails from neural call `neuFail` on (0 = never).
   */
  async function flakyBin(name: string, genFail: number, neuFail: number): Promise<{ path: string; log: string }> {
    const b = join(home, name);
    await mkdir(b, { recursive: true });
    const log = join(b, "calls.log");
    const sine = `exec "${FFMPEG}" -hide_banner -loglevel error -y -f lavfi -i sine=duration=1 -f aiff "$out"\n`;
    await writeFile(
      join(b, "aws"),
      `#!/bin/sh\nfor a; do out="$a"; done\ncase "$*" in *"--engine generative"*) e=generative;; *) e=neural;; esac\n` +
        `echo "$e $out" >> "${log}"\nn=$(grep -c "^$e " "${log}")\n` +
        `if [ "$e" = generative ] && [ "$n" -ge ${genFail} ]; then echo 'Rate exceeded' >&2; exit 254; fi\n` +
        `if [ "$e" = neural ] && [ ${neuFail} -gt 0 ] && [ "$n" -ge ${neuFail} ]; then echo 'Rate exceeded' >&2; exit 254; fi\n` +
        sine,
    );
    await writeFile(join(b, "say"), `#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; esac; shift; done\necho "say $out" >> "${log}"\n` + sine);
    chmodSync(join(b, "aws"), 0o755);
    chmodSync(join(b, "say"), 0o755);
    return { path: `${b}:${PATH}`, log };
  }

  /** Last good maker per clip file (a failed call is followed by a retry on the same file). */
  async function lastMaker(log: string): Promise<Record<string, string>> {
    const by: Record<string, string> = {};
    for (const line of (await readFile(log, "utf8")).trim().split("\n")) {
      const [who, out] = line.split(" ");
      by[out!.replace(/.*\//, "")] = who!;
    }
    return by;
  }

  it("generative fails from clip 3 on: all clips are made again with neural", async () => {
    const b = await flakyBin("bin-flaky1", 3, 0);
    const r = await runCli(home, ["narrate", id, "--json"], { extraEnv: { PATH: b.path } });
    expect(r.exitCode, String(r.stderr)).toBe(0);
    expect(JSON.parse(String(r.stdout))).toMatchObject({ provider: "polly", engine: "neural" });
    const by = await lastMaker(b.log);
    expect(Object.keys(by)).toHaveLength(4);
    expect(new Set(Object.values(by))).toEqual(new Set(["neural"]));
  });

  it("neural fails during the re-make: all clips end with say", async () => {
    // gen 1, 2 ok; gen 3 fails; neural 3, 4 ok; re-make: neural 1 ok, neural 2 fails -> say for all.
    const b = await flakyBin("bin-flaky2", 3, 4);
    const r = await runCli(home, ["narrate", id, "--json"], { extraEnv: { PATH: b.path } });
    expect(r.exitCode, String(r.stderr)).toBe(0);
    expect(JSON.parse(String(r.stdout))).toMatchObject({ provider: "say", voice: "Samantha" });
    const by = await lastMaker(b.log);
    expect(Object.keys(by)).toHaveLength(4);
    expect(new Set(Object.values(by))).toEqual(new Set(["say"]));
  });

  it("bad --engine: usage error", async () => {
    const r = await narrate([id, "--engine", "turbo"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/--engine takes generative, neural, standard/);
  });

  it("--engine with --provider say: usage error", async () => {
    const r = await narrate([id, "--provider", "say", "--engine", "neural"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/--engine is for Polly/);
  });

  it("bad --provider: usage error", async () => {
    const r = await narrate([id, "--provider", "openai"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toMatch(/--provider/);
  });
});

/** WebVTT cues -> start/end ms. */
function cues(vtt: string): { id: string; startMs: number; endMs: number }[] {
  const ms = (s: string) => {
    const [h, m, rest] = s.split(":");
    return (Number(h) * 3600 + Number(m) * 60) * 1000 + Math.round(Number(rest) * 1000);
  };
  return [...vtt.matchAll(/^(\S+)\n(\S+) --> (\S+)$/gm)].map((m) => ({ id: m[1]!, startMs: ms(m[2]!), endMs: ms(m[3]!) }));
}

/** True for a time (video with holds) in the repeated frames of a hold: [hold start, hold start + addMs). */
function holdSpans(holds: Hold[]): (t: number) => boolean {
  let offset = 0;
  const spans = [...holds]
    .sort((a, b) => a.atMs - b.atMs)
    .map((h) => {
      const from = h.atMs + offset;
      offset += h.addMs;
      return [from, from + h.addMs] as const;
    });
  return (t) => spans.some(([from, to]) => t >= from && t < to);
}

const readJsonl = async (path: string) =>
  (await readFile(path, "utf8"))
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, unknown> & { t: number });
const readJson = async <T = Record<string, unknown>[]>(path: string) => JSON.parse(await readFile(path, "utf8")) as T;

describe("holdSpans (test helper)", () => {
  it("the repeated frames of each hold, on the clock with holds", () => {
    // Holds at 1000 (+500) and 2000 (+300): repeats at [1000, 1500) and [2500, 2800).
    const inHold = holdSpans([{ atMs: 2000, addMs: 300 }, { atMs: 1000, addMs: 500 }]);
    expect([960, 1000, 1460, 1500, 2460, 2500, 2760, 2800].map(inHold)).toEqual([false, true, true, false, false, true, true, false]);
  });
});

describe("lookhere narrate pacing (holds)", () => {
  let home: string;
  let bin: string;
  let dir: string;
  let PATH: string;
  /** Box annotation on m1 that ends long before the m1 clip ends: narrate makes it longer. */
  const BOX = { id: "a1", fromMs: 1100, toMs: 1500, shape: "box", rect: { x: 1, y: 2, w: 30, h: 40 }, author: "make-sample" };
  /** Box of the m1 step that ends inside the m2 clip: it is not m2's box, so it must not grow. */
  const BOX2 = { id: "a2", fromMs: 1200, toMs: 2650, shape: "box", rect: { x: 1, y: 2, w: 30, h: 40 }, author: "make-sample" };

  /** Fake `say`: a sine clip of 250 ms per word of the text file. */
  beforeAll(async () => {
    [home, bin] = await Promise.all([mkdtemp(join(tmpdir(), "lookhere-pace-")), mkdtemp(join(tmpdir(), "lookhere-pacebin-"))]);
    await writeFile(
      join(bin, "say"),
      `#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; -f) txt="$2"; shift;; esac; shift; done\n` +
        `d=$(awk -v w="$(wc -w < "$txt")" 'BEGIN{print w*0.25}')\n` +
        `exec "${FFMPEG}" -hide_banner -loglevel error -y -f lavfi -i sine=duration=$d -f aiff "$out"\n`,
    );
    chmodSync(join(bin, "say"), 0o755);
    PATH = `${bin}:${process.env.PATH}`;
    dir = join(home, "recordings", "ex_pace");
    await cp(SAMPLE, dir, { recursive: true });
    await writeFile(join(dir, "annotations.json"), JSON.stringify([BOX, BOX2]));
    await writeFile(join(dir, "comments.json"), JSON.stringify([{ id: "c1", atMs: 3000, body: "x", author: "a", createdAt: "2026-12-07T10:00:00.000Z" }]));
    await writeFile(join(dir, "skips.json"), JSON.stringify([{ id: "s1", fromMs: 2700, toMs: 3300, source: "agent", author: "Claude" }]));
  });
  afterAll(async () => {
    await Promise.all([rm(home, { recursive: true, force: true }), rm(bin, { recursive: true, force: true })]);
  });

  const narrate = async () => {
    const r = await runCli(home, ["narrate", dir, "--provider", "say", "--json"], { extraEnv: { PATH } });
    expect(r.exitCode, String(r.stderr)).toBe(0);
    return { out: JSON.parse(String(r.stdout)) as { holds: Hold[] }, stderr: String(r.stderr) };
  };
  const holdsOf = async () => (await readJson<{ narration: { holds: Hold[] } }>(join(dir, "manifest.json"))).narration.holds;
  const sum = (hs: Hold[]) => hs.reduce((n, h) => n + h.addMs, 0);

  it("timing: after each clip, at least the calm before the next visible change (output video frames and events)", async () => {
    const { stderr } = await narrate();
    // 10 words = 2.5 s for m2, but m3 comes 830 ms after m2: a long hold, so a warning.
    expect(stderr).toMatch(/Mark m2: shorten the narration\./);
    const video = join(dir, "video.mp4");
    const videoMs = await probeMs(video);
    const kept = await keptFrames(video);
    expect(kept && kept.length).toBeGreaterThan(10);
    // A hold repeats one frame, but x264 can still put a tiny refinement in a repeat (seen with the
    // x86 build of Ubuntu ffmpeg 8.0.1: one chroma block, max 3 levels). That is not a visible
    // change: kept frames inside a hold do not count.
    const inHold = holdSpans(await holdsOf());
    const events = (await readJsonl(join(dir, "events.jsonl"))) as unknown as RecordingEvent[];
    const changes = videoChanges({
      kept: kept!.filter((f) => !inHold(f)),
      events,
      annotations: await readJson<Annotation[]>(join(dir, "annotations.json")),
      marks: await readJson<Mark[]>(join(dir, "marks.json")),
    });
    const cs = cues(await readFile(join(dir, "captions.vtt"), "utf8"));
    expect(cs.map((c) => c.id)).toEqual(["intro", "m1", "m2", "m3"]);
    for (const [i, c] of cs.entries()) {
      // Same rule as the spec, measured on the output: a frame counts when the frame before it is >= 200 ms earlier.
      const frame = changes.frames.find((f, j) => f >= c.endMs && (j === 0 || f - changes.frames[j - 1]! >= 200)) ?? Infinity;
      const point = changes.points.find((p) => p >= c.endMs) ?? Infinity;
      const next = Math.min(cs[i + 1]?.startMs ?? Infinity, frame, point, videoMs);
      expect(next - c.endMs, `gap after ${c.id}`).toBeGreaterThanOrEqual(calm(c.endMs - c.startMs));
      expect(next - c.endMs).toBeGreaterThanOrEqual(700);
    }
  });

  it("shift: all times move by the holds; durationMs and the video = old + sum of holds", async () => {
    const holds = await holdsOf();
    expect(holds.length).toBeGreaterThanOrEqual(3);
    const sh = (t: number) => shiftTime(t, holds);
    const rawEvents = await readJsonl(join(SAMPLE, "events.jsonl"));
    expect((await readJsonl(join(dir, "events.jsonl"))).map((e) => e.t)).toEqual(rawEvents.map((e) => sh(e.t)));
    const rawMarks = await readJson<Mark[]>(join(SAMPLE, "marks.json"));
    expect((await readJson<Mark[]>(join(dir, "marks.json"))).map((m) => m.atMs)).toEqual(rawMarks.map((m) => sh(m.atMs)));
    expect((await readJson<{ atMs: number }[]>(join(dir, "comments.json")))[0]!.atMs).toBe(sh(3000));
    const skips = await readJson<{ id: string; fromMs: number; toMs: number }[]>(join(dir, "skips.json"));
    expect(skips.find((k) => k.id === "s1")).toMatchObject({ fromMs: sh(2700), toMs: sh(3300) });
    const m = await readJson<{ durationMs: number; narration: { grown: unknown } }>(join(dir, "manifest.json"));
    expect(m.durationMs).toBe(4480 + sum(holds));
    expect(await probeMs(join(dir, "video.mp4"))).toBe(4480 + sum(holds));
    expect(Math.abs((await probeMs(join(dir, "audio.m4a"))) - m.durationMs)).toBeLessThanOrEqual(50);
    // The m1 box ended before the m1 clip: it now lasts to the clip end + calm.
    const m1 = cues(await readFile(join(dir, "captions.vtt"), "utf8")).find((c) => c.id === "m1")!;
    const [box, box2] = await readJson<Annotation[]>(join(dir, "annotations.json"));
    expect(box).toMatchObject({ fromMs: sh(1100), toMs: m1.endMs + calm(m1.endMs - m1.startMs) });
    expect(box2).toMatchObject({ fromMs: sh(1200), toMs: sh(2650) });
    expect(m.narration.grown).toEqual([{ id: "a1", toMs: 1500 }]);
  });

  it("re-run with shorter text: holds shrink, no double shift; the raw video stays", async () => {
    const before = await holdsOf();
    const marks = await readJson<Mark[]>(join(dir, "marks.json"));
    await writeFile(join(dir, "marks.json"), JSON.stringify(marks.map((m) => ({ ...m, narration: "Short." }))));
    await narrate();
    const holds = await holdsOf();
    expect(sum(holds)).toBeLessThan(sum(before));
    const sh = (t: number) => shiftTime(t, holds);
    const rawEvents = await readJsonl(join(SAMPLE, "events.jsonl"));
    expect((await readJsonl(join(dir, "events.jsonl"))).map((e) => e.t)).toEqual(rawEvents.map((e) => sh(e.t)));
    const rawMarks = await readJson<Mark[]>(join(SAMPLE, "marks.json"));
    expect((await readJson<Mark[]>(join(dir, "marks.json"))).map((m) => m.atMs)).toEqual(rawMarks.map((m) => sh(m.atMs)));
    expect(await probeMs(join(dir, "video.raw.mp4"))).toBe(4480);
    expect(await probeMs(join(dir, "video.mp4"))).toBe(4480 + sum(holds));
    expect((await readJson<{ durationMs: number }>(join(dir, "manifest.json"))).durationMs).toBe(4480 + sum(holds));
    // The box end came back from the raw value, then grew again for the new m1 clip.
    const m1 = cues(await readFile(join(dir, "captions.vtt"), "utf8")).find((c) => c.id === "m1")!;
    const [box] = await readJson<Annotation[]>(join(dir, "annotations.json"));
    expect(box!.fromMs).toBe(sh(1100));
    expect(box!.toMs).toBe(Math.max(sh(1500), m1.endMs + calm(m1.endMs - m1.startMs)));
  });
  it("a crash part way through the file writes: the next run finishes it, no double shift", async () => {
    const holdsBefore = await holdsOf();
    // Stop the run after 2 of its file renames (events and marks are new, the manifest is old).
    const r = await runCli(home, ["narrate", dir, "--provider", "say", "--json"], { extraEnv: { PATH, LOOKHERE_TEST_CRASH_AFTER: "2" } });
    expect(r.exitCode).not.toBe(0);
    expect(existsSync(join(dir, "narrate.commit.json"))).toBe(true);
    expect(await holdsOf()).toEqual(holdsBefore);
    // The next run finishes the old one first, then narrates as usual.
    const marks = await readJson<Mark[]>(join(dir, "marks.json"));
    await writeFile(join(dir, "marks.json"), JSON.stringify(marks.map((m) => ({ ...m, narration: "A bit longer text here." }))));
    await narrate();
    expect(existsSync(join(dir, "narrate.commit.json"))).toBe(false);
    const holds = await holdsOf();
    const sh = (t: number) => shiftTime(t, holds);
    const rawEvents = await readJsonl(join(SAMPLE, "events.jsonl"));
    expect((await readJsonl(join(dir, "events.jsonl"))).map((e) => e.t)).toEqual(rawEvents.map((e) => sh(e.t)));
    const rawMarks = await readJson<Mark[]>(join(SAMPLE, "marks.json"));
    expect((await readJson<Mark[]>(join(dir, "marks.json"))).map((m) => m.atMs)).toEqual(rawMarks.map((m) => sh(m.atMs)));
    expect(await probeMs(join(dir, "video.mp4"))).toBe(4480 + sum(holds));
    expect(await probeMs(join(dir, "video.raw.mp4"))).toBe(4480);
  });
});
