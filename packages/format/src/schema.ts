import { z } from "zod";

export const FORMAT_VERSION = "1.7.0";

const Ms = z.number().int().nonnegative();
const Headers = z.record(z.string());

export const AgentId = z.enum(["claude", "codex", "gemini", "cursor", "copilot", "other"]);
export type AgentId = z.infer<typeof AgentId>;

export const RecordingKind = z.enum(["bug", "feature", "demo"]);
export type RecordingKind = z.infer<typeof RecordingKind>;

export const Manifest = z.object({
  version: z.string(),
  id: z.string(),
  title: z.string(),
  createdAt: z.string().datetime(),
  durationMs: Ms,
  incomplete: z.boolean().optional(),
  author: z.object({
    kind: z.enum(["agent", "human"]),
    name: z.string(),
    /** Which AI agent recorded it (1.2.0). Not set for a human. */
    agent: AgentId.optional(),
  }),
  /** What the recording is (1.2.0). The player and intro use it. */
  kind: RecordingKind.optional(),
  /** Short intro at the video start (1.2.0). `durMs` = how long the intro card shows from t=0. */
  intro: z.object({ text: z.string(), durMs: Ms }).optional(),
  env: z.object({
    url: z.string(),
    browser: z.string(),
    os: z.string(),
    /** (1.6.0) The page language, `navigator.language` at start (e.g. "de-DE"). */
    locale: z.string().optional(),
    /** (1.6.0) The page time zone, IANA name at start (e.g. "Europe/Berlin"). */
    timezone: z.string().optional(),
    viewport: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  }),
  links: z.object({ jira: z.array(z.string()) }),
  sanitizer: z.object({
    headers: z.number().int().nonnegative(),
    params: z.number().int().nonnegative(),
    bodyKeys: z.number().int().nonnegative(),
    inputs: z.number().int().nonnegative(),
    /** Optional. Name and email hits replaced with `[name]` / `[email]`. Missing: hiding was off (or an older recorder). */
    identity: z.number().int().nonnegative().optional(),
  }),
  files: z.object({
    video: z.literal("video.mp4"),
    audio: z.string().optional(),
    captions: z.string().optional(),
  }),
  /** Set by `lookhere narrate` (1.1.0). `overflow` lists clips that were shifted later or cut at the end. */
  narration: z
    .object({
      /** (1.7.0) `elevenlabs` added. */
      provider: z.enum(["elevenlabs", "polly", "say"]),
      /** Voice name (Polly, say) or voice id (ElevenLabs). */
      voice: z.string(),
      /** Polly engine used (only Polly; not set by older versions). */
      engine: z.enum(["generative", "neural", "standard"]).optional(),
      /** (1.7.0) ElevenLabs model used (only ElevenLabs), e.g. `eleven_v3`. */
      model: z.string().optional(),
      overflow: z.array(z.object({ markId: z.string(), shiftedMs: z.number().int().nonnegative(), cut: z.boolean() })),
      /**
       * (1.5.0) Frozen frames that narrate put in the video, so each clip has a calm after it
       * (see `Hold`). `atMs` is on the clock of `video.raw.mp4`, the video without holds.
       */
      holds: z.array(z.object({ atMs: Ms, addMs: Ms })).optional(),
      /** (1.5.0) Annotations that narrate made longer (to the calm end): id and the old `toMs`, on the raw clock. */
      grown: z.array(z.object({ id: z.string(), toMs: Ms })).optional(),
    })
    .optional(),
});
export type Manifest = z.infer<typeof Manifest>;

export const ConsoleEvent = z.object({
  t: Ms,
  type: z.literal("console"),
  level: z.enum(["log", "info", "warn", "error", "debug"]),
  text: z.string(),
  source: z.object({ url: z.string(), line: z.number().int() }).optional(),
});

export const ErrorEvent = z.object({
  t: Ms,
  type: z.literal("error"),
  text: z.string(),
  stack: z.string().optional(),
});

export const NetworkEvent = z.object({
  t: Ms,
  type: z.literal("network"),
  id: z.string(),
  method: z.string(),
  url: z.string(),
  status: z.number().int().optional(),
  failed: z.string().optional(),
  resourceType: z.string(),
  mimeType: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
  reqHeaders: Headers,
  resHeaders: Headers,
  reqBody: z.string().optional(),
  resBody: z.string().optional(),
  bodyNote: z.enum(["not-captured", "too-large", "binary", "disabled"]).optional(),
});

export const ActionEvent = z.object({
  t: Ms,
  type: z.literal("action"),
  /** `move` (1.3.0): the pointer moved (throttled), for the cursor in the player. */
  kind: z.enum(["click", "input", "keypress", "scroll", "move"]),
  selector: z.string(),
  text: z.string().optional(),
  /** (1.3.0) field or control name, for captions. */
  label: z.string().optional(),
  value: z.string().optional(),
  /** (1.6.0) input on a choice control: the player says "Selected" / "Checked", not "Typed into". */
  control: z.enum(["select", "checkbox", "radio"]).optional(),
  masked: z.boolean().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  /** The target element's box in video px (1.3.0), for click and input highlights. */
  rect: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional(),
  /**
   * (1.4.0) scroll gesture: one `scroll` action per gesture. `t` = first scroll event,
   * `x`/`y` = end position, `fromX`/`fromY` = start position (same unit as x/y),
   * `durMs` = last scroll event - first, `ticks` = ms offsets from `t`, one each time the
   * position moved 100 px more (0 first, max 40). Older recordings have none of these.
   */
  fromX: z.number().optional(),
  fromY: z.number().optional(),
  durMs: Ms.optional(),
  ticks: z.array(Ms).max(40).optional(),
});

export const NavigationEvent = z.object({
  t: Ms,
  type: z.literal("navigation"),
  url: z.string(),
  kind: z.enum(["load", "spa"]),
  /** Why the page changed (1.2.0), from the browser history. */
  cause: z.enum(["typed", "link", "back", "forward", "reload", "form", "script", "other"]).optional(),
  /**
   * (1.4.1) `load` only: when the navigation started (the URL was submitted), on the same clock as `t`.
   * `t` is the commit (`frameNavigated`: first response bytes), so `startT <= t`. Missing in old files.
   */
  startT: Ms.optional(),
});

export const InfoEvent = z.object({
  t: Ms,
  type: z.literal("info"),
  text: z.string(),
});

export const RecordingEvent = z.discriminatedUnion("type", [
  ConsoleEvent,
  ErrorEvent,
  NetworkEvent,
  ActionEvent,
  NavigationEvent,
  InfoEvent,
]);
export type RecordingEvent = z.infer<typeof RecordingEvent>;

export const Mark = z.object({
  id: z.string(),
  atMs: Ms,
  label: z.string(),
  narration: z.string().optional(),
  author: z.string(),
  /** What should happen / what happens at this step (1.2.0). */
  expected: z.string().optional(),
  actual: z.string().optional(),
  /** The part from this mark to the next mark is dull: the player plays it fast (1.2.0). */
  dull: z.boolean().optional(),
});
export type Mark = z.infer<typeof Mark>;

export const Annotation = z.object({
  id: z.string(),
  fromMs: Ms,
  toMs: Ms,
  shape: z.enum(["box", "arrow", "text", "blur", "spotlight"]),
  rect: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  selector: z.string().optional(),
  text: z.string().optional(),
  color: z.string().optional(),
  author: z.string(),
});
export type Annotation = z.infer<typeof Annotation>;

export const Comment = z.object({
  id: z.string(),
  atMs: Ms.optional(),
  body: z.string(),
  author: z.string(),
  createdAt: z.string().datetime(),
});
export type Comment = z.infer<typeof Comment>;

/** A part the player plays fast (never cut). `auto` = found by the CLI (frozen video); `agent` = set by `lookhere skip`. */
export const Skip = z.object({
  id: z.string(),
  fromMs: Ms,
  toMs: Ms,
  source: z.enum(["agent", "auto"]),
  reason: z.string().optional(),
  author: z.string(),
});
export type Skip = z.infer<typeof Skip>;

export const Recording = z.object({
  manifest: Manifest,
  events: z.array(RecordingEvent),
  marks: z.array(Mark),
  annotations: z.array(Annotation),
  comments: z.array(Comment),
  /** skips.json (1.2.0). `readRecording` always sets it; older files have none. */
  skips: z.array(Skip).optional(),
});
export type Recording = z.infer<typeof Recording>;

/** True for any 1.x.x version (the major version of FORMAT_VERSION). */
export function isCompatible(version: string): boolean {
  return /^1\.\d+\.\d+$/.test(version);
}
