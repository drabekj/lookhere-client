import { copyFileSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FORMAT_VERSION,
  calm,
  introText,
  shiftTime,
  unshiftTime,
  type Annotation,
  type Hold,
  type Manifest,
  type Mark,
  type RecordingEvent,
  type Skip,
} from "@lookhere/format";
import type { Command } from "commander";
import { withAutoSkips } from "../core/write.js";
import { JOURNAL, NEXT, commit, recover, type Rename } from "../narrate/commit.js";
import { CliError, EXIT, print } from "../errors.js";
import { detectFrozen, keptFrames } from "../narrate/freeze.js";
import { FRAME_MS, holdVideo, retime, videoChanges, type Timed } from "../narrate/hold.js";
import { mixClips, probeMs } from "../narrate/mix.js";
import { placeClips, type Clip, type Placed, type PlannedHold } from "../narrate/plan.js";
import { STYLES, spokenIntro, type Style } from "../narrate/style.js";
import { ENGINES, PROVIDERS, pickProvider, stripTags, type Engine, type ProviderName, type ProviderOpt, type TtsEnv } from "../narrate/tts.js";
import { toVtt } from "../narrate/vtt.js";
import { runningSessions } from "../sessions.js";
import { loadSource } from "../source.js";

type NarrateOpts = { provider: string; voice?: string; engine?: string; model?: string; style: string; json?: boolean };

export type NarrateOptions = {
  provider: ProviderOpt;
  voice?: string;
  engine?: Engine;
  /** ElevenLabs model. */
  model?: string;
  /** How the CLI words the spoken intro (default `casual`). */
  style?: Style;
  /** For tests: env, warn and fetch of the TTS. */
  tts?: TtsEnv;
};

const AUDIO = "audio.m4a";
const CAPTIONS = "captions.vtt";
/** Clip id of the intro (also its VTT cue id and its overflow `markId`). */
export const INTRO_ID = "intro";
/** Intro card length = intro clip + pad, kept in 2..5 s. */
const INTRO_PAD_MS = 400;
const INTRO_MIN_MS = 2000;
const INTRO_MAX_MS = 5000;

export type NarrateResult = {
  id: string;
  provider: ProviderName;
  voice: string;
  /** Polly engine used; only for Polly. */
  engine?: Engine;
  /** ElevenLabs model used; only for ElevenLabs. */
  model?: string;
  audio: string;
  captions: string;
  intro: NonNullable<Manifest["intro"]>;
  /** The intro clip (markId `intro`) first, then one per mark with narration. Times on the video with holds. */
  clips: Placed[];
  overflow: NonNullable<Manifest["narration"]>["overflow"];
  /** Frozen frames put in the video (raw clock), with the clip that needs each one. */
  holds: PlannedHold[];
  /** Video length with the holds. */
  durationMs: number;
};

/** A hold longer than this gets a warning: the narration is too long for its step. */
export const LONG_HOLD_MS = 2000;
const RAW_VIDEO = "video.raw.mp4";

type Json = Record<string, unknown>;

function readJsonFile(path: string): Json[] {
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Json[]) : [];
}

/** The time data of the folder as raw JSON. A cut last line (crash) is left out, as `readRecording` does. */
function readTimed(dir: string): Timed {
  const file = join(dir, "events.jsonl");
  const events: Json[] = [];
  for (const line of existsSync(file) ? readFileSync(file, "utf8").split("\n") : []) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line) as Json);
    } catch {
      // Only possible for the last line of an incomplete recording.
    }
  }
  const read = (name: string) => readJsonFile(join(dir, name));
  return { events, marks: read("marks.json"), annotations: read("annotations.json"), comments: read("comments.json"), skips: read("skips.json") };
}

/**
 * TTS for the intro and per mark with narration -> `audio.m4a` + `captions.vtt` in the recording
 * folder, and the manifest updated. When a clip needs more time than its step gives, the video
 * gets frozen frames (holds, docs/specs/2026-12-07-narration-pacing.md) and all later times move.
 * The video without holds stays as `video.raw.mp4`; a re-run undoes the old holds first.
 */
export async function narrate(home: string, src: string, o: NarrateOptions): Promise<NarrateResult> {
  if (/\.html?$/i.test(src)) throw new CliError(EXIT.usage, "HTML exports are read-only; use the recording folder or id.");
  const first = await loadSource(src);
  if (!first.dir) throw new CliError(EXIT.usage, "HTML exports are read-only; use the recording folder or id.");
  const id = first.recording.manifest.id;
  if ((await runningSessions(home)).some((s) => s.id === id)) throw new CliError(EXIT.usage, "Stop the recording first.");
  // A narrate that stopped part way: finish it first, then read the folder again.
  const { recording, videoPath } = recover(first.dir) ? await loadSource(first.dir) : first;
  const dir = first.dir;

  // Undo the holds of an earlier run: back to the raw video and the raw clock.
  const mfile = join(dir, "manifest.json");
  const raw = JSON.parse(readFileSync(mfile, "utf8")) as Record<string, unknown> & { files: Record<string, unknown>; durationMs: number };
  const old = recording.manifest.narration;
  const oldHolds: Hold[] = old?.holds ?? [];
  const rawVideo = join(dir, RAW_VIDEO);
  if (oldHolds.length && !existsSync(rawVideo)) throw new CliError(EXIT.usage, `${RAW_VIDEO} is missing: cannot undo the holds of the last narrate.`);
  // `video.raw.mp4`, when there, is always the video without holds.
  const srcVideo = existsSync(rawVideo) ? rawVideo : videoPath;
  const oldSum = oldHolds.reduce((n, h) => n + h.addMs, 0);
  const grownBefore = new Map((old?.grown ?? []).map((g) => [g.id, g.toMs]));
  const timed = retime(readTimed(dir), (t) => unshiftTime(t, oldHolds), grownBefore);
  const rawMarks = timed.marks as unknown as Mark[];

  // No mark with narration is fine: then only the intro is spoken.
  const marks = rawMarks.filter((m) => m.narration?.trim());
  const hasVideo = existsSync(srcVideo);
  const videoMs = hasVideo ? await probeMs(srcVideo) : recording.manifest.durationMs - oldSum;
  if (videoMs <= 0) throw new CliError(EXIT.usage, "This recording has no video (no video.mp4).");

  // The intro is spoken first, at t=0 (spec section 2); `placeClips` holds the video when needed.
  // The card keeps the manifest text; the voice and the caption say it in the style.
  const intro = introText(recording.manifest);
  const spoken = [spokenIntro(intro, o.style ?? "casual"), ...marks.map((m) => m.narration!.trim())];
  // Captions without audio tags ("[sighs]"): only the voice acts on them.
  const lines = [{ markId: INTRO_ID, atMs: 0 }, ...marks.map((m) => ({ markId: m.id, atMs: m.atMs }))].map((l, i) => ({ ...l, text: stripTags(spoken[i]!) }));

  const work = mkdtempSync(join(tmpdir(), "lookhere-narrate-"));
  try {
    const tts = pickProvider(o.provider, o.voice, { ...o.tts, ...(o.engine && { engine: o.engine }), ...(o.model && { model: o.model }) });
    const by = () => `${tts.name}/${tts.engine ?? ""}/${tts.model ?? ""}/${tts.voice}`;
    const files = lines.map((_, i) => join(work, `clip-${i + 1}`));
    const madeBy: string[] = [];
    for (const i of lines.keys()) {
      await tts.synth(spoken[i]!, files[i]!);
      madeBy.push(by());
    }
    // A fallback part way (ElevenLabs to Polly, generative to neural, Polly to say): make the other clips again, so one voice speaks all.
    // A re-make can fall back again: repeat until all match (fallback goes one way only, so this ends).
    for (let i = madeBy.findIndex((m) => m !== by()); i >= 0; i = madeBy.findIndex((m) => m !== by())) {
      await tts.synth(spoken[i]!, files[i]!);
      madeBy[i] = by();
    }

    const clips: Clip[] = [];
    for (const [i, l] of lines.entries()) clips.push({ ...l, durMs: await probeMs(files[i]!) });
    const kept = hasVideo ? ((await keptFrames(srcVideo)) ?? []) : [];
    const changes = videoChanges({
      kept,
      events: timed.events as unknown as RecordingEvent[],
      annotations: timed.annotations as unknown as Annotation[],
      marks: rawMarks,
    });
    const { placed, holds } = placeClips(clips, changes, videoMs, FRAME_MS);
    const addSum = holds.reduce((n, h) => n + h.addMs, 0);
    const outMs = videoMs + addSum;
    const byMark = new Map(placed.map((p) => [p.markId, p]));
    const ordered = clips.map((c) => byMark.get(c.markId)!);
    const introClip = byMark.get(INTRO_ID)!;
    const introMs = Math.min(INTRO_MAX_MS, Math.max(INTRO_MIN_MS, introClip.endMs - introClip.startMs + INTRO_PAD_MS));

    // New files go to `<name>.next`; `commit` then renames them all (see commit.ts).
    const next = (name: string) => join(dir, `${name}${NEXT}`);
    const ops: Rename[] = [];
    // The video: keep the raw one; video.mp4 = raw + holds (or the raw one again when no hold is needed).
    if (hasVideo) {
      if (holds.length) {
        if (!existsSync(rawVideo)) {
          // A copy, not a move: video.mp4 stays whole until the commit.
          copyFileSync(videoPath, `${rawVideo}.tmp`);
          renameSync(`${rawVideo}.tmp`, rawVideo);
        }
        await holdVideo(rawVideo, next("video.mp4"), holds);
        ops.push([`video.mp4${NEXT}`, "video.mp4"]);
      } else if (existsSync(rawVideo)) ops.push([RAW_VIDEO, "video.mp4"]);
    }
    const newVideo = hasVideo ? (holds.length ? next("video.mp4") : srcVideo) : undefined;

    // All times to the clock of the new video. Annotations of a clip's own step (from its mark to
    // the next mark) that end before its calm ends last to the calm end.
    const shifted = retime(timed, (t) => shiftTime(t, holds));
    const stepStarts = [0, ...(shifted.marks as unknown as Mark[]).map((m) => m.atMs)].sort((a, b) => a - b);
    const stepEnd = (startMs: number) => stepStarts.find((t) => t > startMs) ?? Infinity;
    const grown: { id: string; toMs: number }[] = [];
    for (const [i, a] of shifted.annotations.entries()) {
      const [from, to] = [a.fromMs as number, a.toMs as number];
      const clip = placed.find((p) => from >= p.startMs && from < stepEnd(p.startMs) && to < p.endMs + calm(p.endMs - p.startMs));
      if (!clip) continue;
      grown.push({ id: String(a.id), toMs: timed.annotations[i]!.toMs as number });
      a.toMs = clip.endMs + calm(clip.endMs - clip.startMs);
    }
    // Auto skips (frozen video, holds too), when ffmpeg can find them; agent skips stay.
    const frozen = newVideo ? await detectFrozen(newVideo, outMs) : undefined;
    if (frozen) shifted.skips = withAutoSkips(shifted.skips as unknown as Skip[], frozen) as unknown as Json[];

    const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
    const byT = [...shifted.events].sort((a, b) => (a.t as number) - (b.t as number));
    const texts: [string, string][] = [
      ["events.jsonl", byT.map((e) => `${JSON.stringify(e)}\n`).join("")],
      ["marks.json", json(shifted.marks)],
      ["annotations.json", json(shifted.annotations)],
      ["comments.json", json(shifted.comments)],
      ["skips.json", json(shifted.skips)],
      [CAPTIONS, toVtt(placed)],
    ];
    await mixClips(files, ordered, outMs, next(AUDIO));
    ops.push([`${AUDIO}${NEXT}`, AUDIO]);

    // Clips now start at their mark and are never cut: no overflow (the field stays for old readers).
    const overflow: NarrateResult["overflow"] = [];
    const narration = { provider: tts.name, voice: tts.voice, ...(tts.engine && { engine: tts.engine }), ...(tts.model && { model: tts.model }), overflow };
    const stored = { ...narration, holds: holds.map((h) => ({ atMs: h.atMs, addMs: h.addMs })), grown };
    // Raw JSON, so fields this version does not know stay as they are.
    raw.version = FORMAT_VERSION;
    raw.durationMs = raw.durationMs - oldSum + addSum;
    raw.files = { ...raw.files, audio: AUDIO, captions: CAPTIONS };
    raw.narration = stored;
    raw.intro = { text: intro, durMs: introMs };
    texts.push(["manifest.json", json(raw)]);
    for (const [name, text] of texts) {
      writeFileSync(next(name), text);
      ops.push([`${name}${NEXT}`, name]);
    }
    commit(dir, ops);

    return {
      id,
      ...narration,
      intro: { text: intro, durMs: introMs },
      audio: join(dir, AUDIO),
      captions: join(dir, CAPTIONS),
      clips: placed,
      holds,
      durationMs: raw.durationMs,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
    // An error before the commit: drop the half-made `.next` files (the old state is whole).
    if (!existsSync(join(dir, JOURNAL))) recover(dir);
  }
}

export function narrateCommand(program: Command, home: () => string): void {
  program
    .command("narrate")
    .description("Make a voiceover and captions: the intro, then the marks' narration text")
    .argument("<id>", "Recording id or folder")
    .option("--provider <p>", "auto, elevenlabs, polly or say (auto: ElevenLabs when a key is set, else Polly, else say)", "auto")
    .option("--voice <v>", "Voice (default: the LookHere voice for ElevenLabs, Stephen for Polly, Joey for Polly standard, Samantha for say)")
    .option("--engine <e>", "Polly engine: generative, neural or standard (default: generative, else neural)")
    .option("--model <m>", "ElevenLabs model (default: eleven_v3; eleven_multilingual_v2 is steadier, no audio tags)")
    .option("--style <s>", 'How the spoken intro sounds: casual ("Okay, so, here\'s a bug.") or plain ("Bug report: ...")', "casual")
    .option("--json", "Print JSON")
    .action(async (src: string, o: NarrateOpts) => {
      if (!PROVIDERS.includes(o.provider as ProviderOpt)) {
        throw new CliError(EXIT.usage, `--provider takes ${PROVIDERS.join(", ")}, not "${o.provider}".`);
      }
      if (o.engine !== undefined && !ENGINES.includes(o.engine as Engine)) {
        throw new CliError(EXIT.usage, `--engine takes ${ENGINES.join(", ")}, not "${o.engine}".`);
      }
      if (o.engine !== undefined && (o.provider === "say" || o.provider === "elevenlabs")) {
        throw new CliError(EXIT.usage, `--engine is for Polly, not ${o.provider}.`);
      }
      if (o.model !== undefined && (o.provider === "say" || o.provider === "polly")) {
        throw new CliError(EXIT.usage, `--model is for ElevenLabs, not ${o.provider}.`);
      }
      if (!STYLES.includes(o.style as Style)) throw new CliError(EXIT.usage, `--style takes ${STYLES.join(", ")}, not "${o.style}".`);
      const r = await narrate(home(), src, {
        provider: o.provider as ProviderOpt,
        ...(o.voice !== undefined && { voice: o.voice }),
        ...(o.engine !== undefined && { engine: o.engine as Engine }),
        ...(o.model !== undefined && { model: o.model }),
        style: o.style as Style,
      });
      for (const h of r.holds) {
        if (h.addMs > LONG_HOLD_MS) process.stderr.write(`${h.markId === INTRO_ID ? "Intro" : `Mark ${h.markId}`}: shorten the narration.\n`);
      }
      const added = r.holds.reduce((n, h) => n + h.addMs, 0);
      const text = [
        `Narration: intro + ${r.clips.length - 1} clips, ${r.provider} (${(r.engine ?? r.model) ? `${r.engine ?? r.model} ` : ""}${r.voice}).`,
        `Intro: ${r.clips[0]?.text ?? r.intro.text}`,
        ...(r.holds.length ? [`${r.holds.length} holds (+${(added / 1000).toFixed(1)} s frozen video), so each clip has a calm after it.`] : []),
        `Wrote ${r.audio}`,
        `Wrote ${r.captions}`,
      ].join("\n");
      print(o.json, r, text);
    });
}
