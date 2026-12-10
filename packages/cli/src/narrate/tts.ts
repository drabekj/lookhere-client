import { execFile } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { CliError, EXIT } from "../errors.js";

const run = promisify(execFile);
const TIMEOUT_MS = 60_000;

export type ProviderName = "elevenlabs" | "polly" | "say";

/** Writes `outPath` (any name): an audio file ffmpeg can read (ElevenLabs, Polly: mp3; say: aiff). */
export interface TtsProvider {
  name: ProviderName;
  voice: string;
  /** Polly engine; only for Polly. */
  engine?: Engine;
  /** ElevenLabs model; only for ElevenLabs. */
  model?: string;
  synth(text: string, outPath: string): Promise<void>;
}

export type ProviderOpt = "auto" | ProviderName;
export const PROVIDERS: readonly ProviderOpt[] = ["auto", "elevenlabs", "polly", "say"];

/** Polly engines. `generative` sounds most human; not all voices and regions have it. */
export type Engine = "generative" | "neural" | "standard";
export const ENGINES: readonly Engine[] = ["generative", "neural", "standard"];

/** Default Polly voice per engine (Stephen has no `standard` voice). */
const POLLY_VOICE: Record<Engine, string> = { generative: "Stephen", neural: "Stephen", standard: "Joey" };

/** The LookHere voice: a Voice Design voice that sounds like a developer on a laptop mic. */
export const ELEVEN_VOICE = "W9YBaEI5luG5oxGoAkUG";
/** A premade voice (Eric, conversational): for keys of other accounts, where the LookHere voice is not found. */
export const ELEVEN_PREMADE_VOICE = "cjVigY5qzO86Huf0OWal";
/** `eleven_v3` sounds most natural for this voice and reads audio tags ([sighs], [pause]). */
export const ELEVEN_MODEL = "eleven_v3";
const ELEVEN_URL = "https://api.elevenlabs.io/v1/text-to-speech";

/**
 * `engine` set = use only that Polly engine. Not set = generative, then neural on error.
 * `fetch` is for tests.
 */
export type TtsEnv = { env?: NodeJS.ProcessEnv; warn?: (line: string) => void; engine?: Engine; model?: string; fetch?: typeof fetch };

/** Audio tags like `[sighs]` or `[short pause]`: only ElevenLabs v3 acts on them; others would read them aloud. */
const TAG = /\s*\[[a-z][a-z' -]{0,30}\]\s*/gi;

/** The text without audio tags (for captions and for voices that do not know them). */
export function stripTags(text: string): string {
  return text
    .replace(TAG, " ")
    .replace(/\s+([,.!?])/g, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** The key file: `$LOOKHERE_ELEVENLABS_ENV`, else `~/.config/lookhere/elevenlabs.env`. */
export function elevenKeyFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.LOOKHERE_ELEVENLABS_ENV || join(homedir(), ".config", "lookhere", "elevenlabs.env");
}

/** `$ELEVENLABS_API_KEY`, else `ELEVENLABS_API_KEY=...` in the key file. Undefined when neither has one. */
export function elevenKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const fromEnv = env.ELEVENLABS_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  let text: string;
  try {
    text = readFileSync(elevenKeyFile(env), "utf8");
  } catch {
    return undefined;
  }
  for (const line of text.split("\n")) {
    const m = /^\s*(?:export\s+)?ELEVENLABS_API_KEY\s*=\s*(.*?)\s*$/.exec(line);
    const v = m?.[1]?.replace(/^(["'])(.*)\1$/, "$2").trim();
    if (v) return v;
  }
  return undefined;
}

function why(err: unknown, cmd: string): string {
  if ((err as NodeJS.ErrnoException).code === "ENOENT") return `${cmd} CLI not found.`;
  const stderr = (err as { stderr?: string }).stderr?.trim();
  return (stderr || (err as Error).message).split("\n").find((l) => l.trim())?.trim() ?? "unknown error";
}

/** True when `cmd` is a file in a folder of PATH. */
function onPath(cmd: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.PATH ?? "").split(delimiter).some((d) => d && existsSync(join(d, cmd)));
}

/**
 * ElevenLabs REST API (no SDK). The key goes only in the `xi-api-key` header, never in a message.
 * `premade` set: when the API does not find `voice` (the LookHere voice is in one account only),
 * one warning, then that voice from then on.
 */
type Premade = { voice: string; warn: (line: string) => void };
function elevenlabs(key: string, voice: string, model: string, f: typeof fetch = fetch, premade?: Premade): TtsProvider {
  const p: TtsProvider = {
    name: "elevenlabs",
    voice,
    model,
    async synth(text, outPath) {
      try {
        await once(p.voice, text, outPath);
      } catch (err) {
        if (!premade || p.voice === premade.voice || !(err as { notFound?: boolean }).notFound) throw err;
        premade.warn(`ElevenLabs voice ${p.voice} not found for this key; using the premade voice ${premade.voice}.`);
        p.voice = premade.voice;
        await once(p.voice, text, outPath);
      }
    },
  };
  return p;

  async function once(voice: string, text: string, outPath: string): Promise<void> {
    const url = `${ELEVEN_URL}/${encodeURIComponent(voice)}?output_format=mp3_44100_128`;
    const body = JSON.stringify({ text: model === "eleven_v3" ? text : stripTags(text), model_id: model });
    let res: Response;
    try {
      res = await f(url, {
        method: "POST",
        headers: { "xi-api-key": key, "content-type": "application/json", accept: "audio/mpeg" },
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const cause = (err as { cause?: { code?: string; message?: string } }).cause;
      throw new CliError(EXIT.usage, `ElevenLabs failed: ${cause?.code ?? cause?.message ?? (err as Error).message}`);
    }
    if (!res.ok) {
      const msg = await errorText(res);
      const err = new CliError(EXIT.usage, `ElevenLabs failed: ${res.status} ${msg.text}`);
      throw Object.assign(err, { notFound: res.status === 404 && msg.code === "voice_not_found" });
    }
    const audio = Buffer.from(await res.arrayBuffer());
    if (!audio.length) throw new CliError(EXIT.usage, "ElevenLabs failed: empty audio");
    writeFileSync(outPath, audio);
  }
}

/** The error of an ElevenLabs error body: `detail.message` (or `detail`), short, and `detail.code`. */
async function errorText(res: Response): Promise<{ text: string; code?: string }> {
  const body = await res.text().catch(() => "");
  let msg = body;
  let code: string | undefined;
  try {
    const d = (JSON.parse(body) as { detail?: unknown }).detail as string | { message?: unknown; code?: unknown; status?: unknown } | undefined;
    if (typeof d === "string") msg = d;
    else if (d) {
      if (typeof d.message === "string") msg = d.message;
      const c = d.code ?? d.status;
      if (typeof c === "string") code = c;
    }
  } catch {
    // Not JSON: use the text.
  }
  return { text: (msg || res.statusText).replace(/\s+/g, " ").trim().slice(0, 200), ...(code && { code }) };
}

/** AWS Polly via the AWS CLI (no SDK). Uses the user's AWS config as is; never logs in. */
function polly(voice: string, engine: Engine, env?: NodeJS.ProcessEnv): TtsProvider {
  return {
    name: "polly",
    voice,
    engine,
    async synth(text, outPath) {
      const plain = stripTags(text);
      // The AWS CLI reads a value that starts with file:// from that file: a space stops that.
      const t = /^\s*fileb?:\/\//i.test(plain) ? ` ${plain}` : plain;
      const args = ["polly", "synthesize-speech", "--engine", engine, "--voice-id", voice, "--output-format", "mp3", `--text=${t}`, outPath];
      try {
        await run("aws", args, { env, timeout: TIMEOUT_MS });
      } catch (err) {
        throw new CliError(EXIT.usage, `Polly failed: ${why(err, "aws")}`);
      }
    },
  };
}

/** macOS `say`. The text goes in a file, so a text that starts with `-` is not read as an option. */
function say(voice: string, env?: NodeJS.ProcessEnv): TtsProvider {
  return {
    name: "say",
    voice,
    async synth(text, outPath) {
      const txt = `${outPath}.txt`;
      writeFileSync(txt, stripTags(text));
      try {
        await run("say", ["-v", voice, "--file-format=AIFF", "-o", outPath, "-f", txt], { env, timeout: TIMEOUT_MS });
      } catch (err) {
        throw new CliError(EXIT.usage, `say failed: ${why(err, "say")}`);
      } finally {
        rmSync(txt, { force: true });
      }
    },
  };
}

const reason = (err: unknown): string => (err as Error).message.replace(/^\w+ failed: /, "").replace(/\.$/, "");
const LABEL: Record<ProviderName, string> = { elevenlabs: "ElevenLabs", polly: "Polly", say: "say" };

/**
 * `first`; on its first error: one warning, then `next()` from then on (`name`, `voice`, `engine`,
 * `model` then show `next`). `label` names the failed step in the warning, `to` the next (default: its name).
 */
function fallback(first: TtsProvider, label: string, next: () => TtsProvider, warn: (line: string) => void, to?: string): TtsProvider {
  let cur = first;
  let fell = false;
  return {
    get name() {
      return cur.name;
    },
    get voice() {
      return cur.voice;
    },
    get engine() {
      return cur.engine;
    },
    get model() {
      return cur.model;
    },
    async synth(text, outPath) {
      if (!fell) {
        try {
          return await cur.synth(text, outPath);
        } catch (err) {
          cur = next();
          fell = true;
          warn(`${label} failed (${reason(err)}); using ${to ?? cur.name}.`);
        }
      }
      return cur.synth(text, outPath);
    },
  };
}

/** Polly without an explicit engine: generative, then neural (same voice). With an engine: that engine only. */
function pollyChain(voice: string | undefined, o: TtsEnv, warn: (line: string) => void): TtsProvider {
  if (o.engine) return polly(voice ?? POLLY_VOICE[o.engine], o.engine, o.env);
  const v = voice ?? POLLY_VOICE.generative;
  return fallback(polly(v, "generative", o.env), "Polly generative", () => polly(v, "neural", o.env), warn, "neural");
}

/**
 * `auto` = ElevenLabs when a key is set, then Polly (when the `aws` CLI is on PATH), then `say`.
 * A step that fails prints one warning and the next step is used from then on. `voice` (and
 * `engine`, `model`) are for the first step; fallbacks use their defaults (`say`: Samantha).
 */
export function pickProvider(opt: ProviderOpt, voice?: string, o: TtsEnv = {}): TtsProvider {
  const warn = o.warn ?? ((line: string) => process.stderr.write(`${line}\n`));
  const env = o.env ?? process.env;
  const eleven = (v?: string): TtsProvider => {
    const key = elevenKey(env);
    if (!key) throw new CliError(EXIT.usage, `No ElevenLabs key: set ELEVENLABS_API_KEY or put it in ${elevenKeyFile(env)}.`);
    // Only the default voice falls back to the premade one; a voice the user chose fails as it is.
    return elevenlabs(key, v ?? ELEVEN_VOICE, o.model ?? ELEVEN_MODEL, o.fetch, v ? undefined : { voice: ELEVEN_PREMADE_VOICE, warn });
  };
  if (opt === "elevenlabs") return eleven(voice);
  if (opt === "polly") return pollyChain(voice, o, warn);
  if (opt === "say") return say(voice ?? "Samantha", o.env);

  const sayDefault = () => say("Samantha", o.env);
  const hasKey = elevenKey(env) !== undefined;
  const hasAws = onPath("aws", env);
  const pollyThenSay = (v?: string) => (hasAws ? fallback(pollyChain(v, o, warn), LABEL.polly, sayDefault, warn) : sayDefault());
  if (hasKey) return fallback(eleven(voice), LABEL.elevenlabs, () => pollyThenSay(), warn);
  if (hasAws) return pollyThenSay(voice);
  if (!onPath("say", env)) {
    throw new CliError(EXIT.usage, `No voice: set ELEVENLABS_API_KEY (or put it in ${elevenKeyFile(env)}), or set up the aws CLI for Polly.`);
  }
  return say(voice ?? "Samantha", o.env);
}
