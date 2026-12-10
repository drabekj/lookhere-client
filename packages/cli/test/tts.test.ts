import { execFile } from "node:child_process";
import { chmodSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { findFfmpeg } from "@lookhere/recorder";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { narrate } from "../src/commands/narrate.js";
import { probeMs } from "../src/narrate/mix.js";
import { spokenIntro } from "../src/narrate/style.js";
import { ELEVEN_MODEL, ELEVEN_PREMADE_VOICE, ELEVEN_VOICE, elevenKey, elevenKeyFile, pickProvider, stripTags } from "../src/narrate/tts.js";

const run = promisify(execFile);
const FFMPEG = findFfmpeg();
const SAMPLE = fileURLToPath(new URL("./sample", import.meta.url));
const KEY = "sk_test_secret_123";

let tmp: string;
let mp3: Buffer;
/** A folder with fake `aws` (logs "<engine> <out>", writes a 1 s clip) and fake `say`. */
let bin: string;
let awsLog: string;

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), "lookhere-tts-"));
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=duration=1", "-ac", "1", join(tmp, "clip.mp3")]);
  mp3 = await readFile(join(tmp, "clip.mp3"));
  bin = join(tmp, "bin");
  awsLog = join(tmp, "aws.log");
  const sine = `exec "${FFMPEG}" -hide_banner -loglevel error -y -f lavfi -i sine=duration=1 -f aiff "$out"\n`;
  await run("mkdir", ["-p", bin]);
  await writeFile(
    join(bin, "aws"),
    `#!/bin/sh\nfor a; do out="$a"; done\ncase "$*" in *"--engine generative"*) e=generative;; *) e=neural;; esac\necho "$e $*" >> "${awsLog}"\n${sine}`,
  );
  await writeFile(join(bin, "say"), `#!/bin/sh\nwhile [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift;; esac; shift; done\n${sine}`);
  chmodSync(join(bin, "aws"), 0o755);
  chmodSync(join(bin, "say"), 0o755);
});
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true });
});

/** Env with no key in it and a key file that does not exist, plus `extra`. */
const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = {
    PATH: `${bin}:/usr/bin:/bin`,
    LOOKHERE_ELEVENLABS_ENV: join(tmp, "none.env"),
    ...extra,
  };
  return e;
};

type Call = {
  url: string;
  headers: Record<string, string>;
  body: { text: string; model_id: string };
};

/** A fake fetch: logs each call; `fail(n)` (1-based call number) gives an error response. */
function fakeFetch(fail: (n: number) => { status: number; body: string } | undefined = () => undefined) {
  const calls: Call[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(url),
      headers: init!.headers as Record<string, string>,
      body: JSON.parse(String(init!.body)) as Call["body"],
    });
    const err = fail(calls.length);
    if (err) return new Response(err.body, { status: err.status });
    return new Response(mp3, {
      status: 200,
      headers: { "content-type": "audio/mpeg" },
    });
  }) as typeof fetch;
  return { f, calls };
}

describe("ElevenLabs key", () => {
  it("ELEVENLABS_API_KEY wins over the file", async () => {
    const file = join(tmp, "k1.env");
    await writeFile(file, "ELEVENLABS_API_KEY=from_file\n");
    expect(
      elevenKey(
        env({
          ELEVENLABS_API_KEY: " from_env ",
          LOOKHERE_ELEVENLABS_ENV: file,
        }),
      ),
    ).toBe("from_env");
  });

  it("reads the key file: export, quotes, comments; empty env var is not a key", async () => {
    const file = join(tmp, "k2.env");
    await writeFile(file, '# my key\nOTHER=x\nexport ELEVENLABS_API_KEY="sk_quoted"\n');
    expect(elevenKey(env({ ELEVENLABS_API_KEY: "", LOOKHERE_ELEVENLABS_ENV: file }))).toBe("sk_quoted");
  });

  it("no env var, no file: undefined; default file is ~/.config/lookhere/elevenlabs.env", () => {
    expect(elevenKey(env())).toBeUndefined();
    expect(elevenKeyFile({})).toMatch(/\.config\/lookhere\/elevenlabs\.env$/);
  });
});

describe("provider choice", () => {
  it("auto: ElevenLabs when a key is set, with the LookHere voice and eleven_v3", () => {
    const p = pickProvider("auto", undefined, {
      env: env({ ELEVENLABS_API_KEY: KEY }),
    });
    expect(p).toMatchObject({
      name: "elevenlabs",
      voice: ELEVEN_VOICE,
      model: ELEVEN_MODEL,
    });
    expect(p.engine).toBeUndefined();
    expect(ELEVEN_VOICE).toBe("W9YBaEI5luG5oxGoAkUG");
  });

  it("auto without a key: Polly when aws is on PATH, else say", () => {
    expect(pickProvider("auto", undefined, { env: env() })).toMatchObject({
      name: "polly",
      voice: "Stephen",
    });
    const noAws = join(tmp, "only-say");
    return run("mkdir", ["-p", noAws])
      .then(() => cp(join(bin, "say"), join(noAws, "say")))
      .then(() => expect(pickProvider("auto", undefined, { env: env({ PATH: noAws }) })).toMatchObject({ name: "say", voice: "Samantha" }));
  });

  it("auto with no key, no aws, no say: a clear error", () => {
    expect(() => pickProvider("auto", undefined, { env: env({ PATH: "/nonexistent" }) })).toThrow(/^No voice: set ELEVENLABS_API_KEY/);
  });

  it("--provider elevenlabs without a key: a clear error", () => {
    expect(() => pickProvider("elevenlabs", undefined, { env: env() })).toThrow(/^No ElevenLabs key: set ELEVENLABS_API_KEY or put it in .*none\.env\.$/);
  });

  it("--voice and model override the defaults", () => {
    const p = pickProvider("elevenlabs", "abc", {
      env: env({ ELEVENLABS_API_KEY: KEY }),
      model: "eleven_multilingual_v2",
    });
    expect(p).toMatchObject({
      name: "elevenlabs",
      voice: "abc",
      model: "eleven_multilingual_v2",
    });
  });
});

describe("ElevenLabs synth (mocked fetch)", () => {
  it("POSTs to the voice with the key header, writes the mp3", async () => {
    const { f, calls } = fakeFetch();
    const p = pickProvider("elevenlabs", undefined, {
      env: env({ ELEVENLABS_API_KEY: KEY }),
      fetch: f,
    });
    const out = join(tmp, "e1.mp3");
    await p.synth("Okay, so... [sighs] nothing happens.", out);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${ELEVEN_VOICE}?output_format=mp3_44100_128`);
    expect(calls[0]!.headers["xi-api-key"]).toBe(KEY);
    // v3 gets the audio tags.
    expect(calls[0]!.body).toEqual({
      text: "Okay, so... [sighs] nothing happens.",
      model_id: "eleven_v3",
    });
    expect(await probeMs(out)).toBeGreaterThan(500);
  });

  it("a model other than v3 gets the text without audio tags", async () => {
    const { f, calls } = fakeFetch();
    const p = pickProvider("elevenlabs", undefined, {
      env: env({ ELEVENLABS_API_KEY: KEY }),
      fetch: f,
      model: "eleven_multilingual_v2",
    });
    await p.synth("Okay, so [pause] I hit Save.", join(tmp, "e2.mp3"));
    expect(calls[0]!.body).toEqual({
      text: "Okay, so I hit Save.",
      model_id: "eleven_multilingual_v2",
    });
  });

  it("an error response: ElevenLabs failed with status + message, never the key", async () => {
    const { f } = fakeFetch(() => ({
      status: 401,
      body: JSON.stringify({
        detail: {
          status: "invalid_api_key",
          message: `Invalid API key ${KEY}`.replace(KEY, ""),
        },
      }),
    }));
    const p = pickProvider("elevenlabs", undefined, {
      env: env({ ELEVENLABS_API_KEY: KEY }),
      fetch: f,
    });
    const err = await p.synth("Hi", join(tmp, "e3.mp3")).catch((e: Error) => e);
    expect((err as Error).message).toBe("ElevenLabs failed: 401 Invalid API key");
    expect((err as Error).message).not.toContain(KEY);
  });

  it("default voice not found (key of another account): one warning, the premade voice from then on", async () => {
    const nf = {
      status: 404,
      body: JSON.stringify({
        detail: {
          code: "voice_not_found",
          message: "A voice with voice_id 'x' was not found.",
        },
      }),
    };
    const { f, calls } = fakeFetch((n) => (n === 1 ? nf : undefined));
    const warns: string[] = [];
    const p = pickProvider("elevenlabs", undefined, {
      env: env({ ELEVENLABS_API_KEY: KEY }),
      fetch: f,
      warn: (l) => warns.push(l),
    });
    await p.synth("One.", join(tmp, "v1.mp3"));
    await p.synth("Two.", join(tmp, "v2.mp3"));
    expect(calls.map((c) => c.url.split("/").pop()!.split("?")[0])).toEqual([ELEVEN_VOICE, ELEVEN_PREMADE_VOICE, ELEVEN_PREMADE_VOICE]);
    expect(p.voice).toBe(ELEVEN_PREMADE_VOICE);
    expect(warns).toHaveLength(1);
    // A voice the user chose: no premade fallback.
    const q = pickProvider("elevenlabs", "mine", {
      env: env({ ELEVENLABS_API_KEY: KEY }),
      fetch: fakeFetch(() => nf).f,
    });
    await expect(q.synth("Hi", join(tmp, "v3.mp3"))).rejects.toThrow(/^ElevenLabs failed: 404 A voice with voice_id/);
  });

  it("a network error: ElevenLabs failed with the cause code", async () => {
    const f = (async () => {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: { code: "ENOTFOUND" },
      });
    }) as unknown as typeof fetch;
    const p = pickProvider("elevenlabs", undefined, {
      env: env({ ELEVENLABS_API_KEY: KEY }),
      fetch: f,
    });
    await expect(p.synth("Hi", join(tmp, "e4.mp3"))).rejects.toThrow(/^ElevenLabs failed: ENOTFOUND$/);
  });

  it("auto: ElevenLabs fails -> one warning, Polly (default voice) from then on", async () => {
    const { f, calls } = fakeFetch(() => ({
      status: 429,
      body: JSON.stringify({ detail: { message: "Too many requests" } }),
    }));
    const warns: string[] = [];
    const p = pickProvider("auto", undefined, {
      env: env({ ELEVENLABS_API_KEY: KEY }),
      fetch: f,
      warn: (l) => warns.push(l),
    });
    await p.synth("One.", join(tmp, "f1.mp3"));
    await p.synth("Two.", join(tmp, "f2.mp3"));
    expect(calls).toHaveLength(1);
    expect(warns).toEqual(["ElevenLabs failed (429 Too many requests); using polly."]);
    expect(p).toMatchObject({
      name: "polly",
      voice: "Stephen",
      engine: "generative",
    });
    expect(p.model).toBeUndefined();
  });
});

describe("audio tags and the spoken intro", () => {
  it("stripTags drops [tags] and fixes the spaces", () => {
    expect(stripTags("Okay, so [pause] I hit Save. [sighs] Nothing.")).toBe("Okay, so I hit Save. Nothing.");
    expect(stripTags("And, uh [short pause], nothing.")).toBe("And, uh, nothing.");
    expect(stripTags("No tags here.")).toBe("No tags here.");
  });

  it("casual intro: the kind prefix becomes a casual lead; plain keeps the text", () => {
    expect(spokenIntro("Bug report: Save fails.", "casual")).toBe("Okay, so, here's a bug. Save fails.");
    expect(spokenIntro("Feature idea: Dark mode.", "casual")).toBe("Okay, so, quick idea. Dark mode.");
    expect(spokenIntro("Demo: The new filter.", "casual")).toBe("Okay, so, quick demo. The new filter.");
    expect(spokenIntro("Bug report: Okay so Save does nothing.", "casual")).toBe("Okay so Save does nothing.");
    expect(spokenIntro("My own words.", "casual")).toBe("My own words.");
    expect(spokenIntro("Bug report: Save fails.", "plain")).toBe("Bug report: Save fails.");
  });
});

describe("narrate with ElevenLabs (mocked fetch)", () => {
  let home: string;
  let dir: string;
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-tts-home-"));
    dir = join(home, "rec");
    await cp(SAMPLE, dir, { recursive: true });
  });
  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("all clips by ElevenLabs: provider, voice, model in the manifest; captions without tags", async () => {
    const marks = JSON.parse(await readFile(join(dir, "marks.json"), "utf8")) as { narration?: string }[];
    marks[0]!.narration = "Okay, so [pause] I click Load.";
    await writeFile(join(dir, "marks.json"), JSON.stringify(marks));
    const { f, calls } = fakeFetch();
    const r = await narrate(home, dir, {
      provider: "auto",
      tts: { env: env({ ELEVENLABS_API_KEY: KEY }), fetch: f },
    });
    expect(r).toMatchObject({
      provider: "elevenlabs",
      voice: ELEVEN_VOICE,
      model: "eleven_v3",
    });
    expect(r.engine).toBeUndefined();
    expect(calls.map((c) => c.body.text)).toContain("Okay, so [pause] I click Load.");
    expect(calls[0]!.body.text).toBe("Okay, so, here's a bug. Load fails with 500.");
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(manifest.narration).toMatchObject({
      provider: "elevenlabs",
      voice: ELEVEN_VOICE,
      model: "eleven_v3",
    });
    // The card keeps the manifest text.
    expect(manifest.intro.text).toBe("Bug report: Load fails with 500.");
    const vtt = await readFile(join(dir, "captions.vtt"), "utf8");
    expect(vtt).toContain("Okay, so I click Load.");
    expect(vtt).not.toContain("[pause]");
  });

  it("ElevenLabs fails at clip 3: all clips are made again with Polly (one voice)", async () => {
    await writeFile(awsLog, "");
    const { f, calls } = fakeFetch((n) => (n >= 3 ? { status: 500, body: "Internal error" } : undefined));
    const warns: string[] = [];
    const r = await narrate(home, dir, {
      provider: "auto",
      tts: {
        env: env({ ELEVENLABS_API_KEY: KEY }),
        fetch: f,
        warn: (l) => warns.push(l),
      },
    });
    expect(calls).toHaveLength(3);
    expect(warns).toEqual(["ElevenLabs failed (500 Internal error); using polly."]);
    expect(r).toMatchObject({
      provider: "polly",
      voice: "Stephen",
      engine: "generative",
    });
    // Polly made every clip (4: the intro + 3 marks), the 2 ElevenLabs clips again too.
    const outs = new Set(
      (await readFile(awsLog, "utf8"))
        .trim()
        .split("\n")
        .map((l) => l.split(" ").pop()!.replace(/.*\//, "")),
    );
    expect(outs.size).toBe(4);
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
    expect(manifest.narration.provider).toBe("polly");
    expect(manifest.narration.model).toBeUndefined();
  });
});
