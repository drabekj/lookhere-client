import { closeSync, existsSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { join, resolve } from "node:path";
import {
  Annotation,
  Comment,
  FORMAT_VERSION,
  envVar,
  recordingsDir,
  RecordingKind,
  Mark,
  Skip,
  INTRO_DEFAULT_MS,
  defaultIntroText,
  introBody,
  introKind,
  readRecording,
  type Recording,
  type Manifest,
} from "@lookhere/format";
import type { AnnotateInput } from "@lookhere/recorder";
import { ipcRequest, sessionsDir, type IpcRequest, type MarkInput } from "@lookhere/recorder/ipc";
import { CliError, EXIT, oneLine } from "../errors.js";
import { alive, pickSession, readInfo, runningSessions, type SessionInfo } from "../sessions.js";

/**
 * The write commands (`mark`, `annotate`, `comment`, `skip`, `intro`), shared by the CLI and the MCP server.
 * Writes go to the recording folder only; a running session is reached over its socket.
 * Errors are `CliError`s with the CLI text.
 */
export type Target = { recording?: string; session?: string };

export const HTML_READ_ONLY = "HTML exports are read-only; use the recording folder or id.";
export const SELECTOR_LIVE_ONLY = "--selector needs a running recording; use --rect on a finished recording.";
const SHAPES = Annotation.shape.shape.options;

const isHtml = (recording: string) => /\.html?$/i.test(recording);

/**
 * The running session that records `recording` (an id or its folder), if any. A session with a
 * live daemon that does not answer yet (starting) or any more (stopping) is refused: the daemon
 * rewrites the folder from memory, so a write to the folder now would be lost.
 */
async function liveFor(home: string, recording: string): Promise<SessionInfo | undefined> {
  const dir = resolve(recording);
  const match = (s: SessionInfo) => s.id === recording || resolve(s.dir) === dir;
  const up = (await runningSessions(home)).find(match);
  if (up) return up;
  let files: string[];
  try {
    files = readdirSync(sessionsDir(home)).filter((f) => f.endsWith(".json"));
  } catch {
    return undefined;
  }
  for (const f of files) {
    const info = readInfo(join(sessionsDir(home), f));
    if (info && match(info) && alive(info.pid)) {
      throw new CliError(EXIT.usage, `Session ${info.session} is starting or stopping; try again.`);
    }
  }
  return undefined;
}

const LOCK_WAIT_MS = 2_000;
const LOCK_STALE_MS = 10_000;
const chains = new Map<string, Promise<unknown>>();

/**
 * Runs a read-modify-write of `dir` alone: one at a time in this process (a promise chain per
 * folder), and across processes through `<dir>/.write.lock` (O_EXCL; a lock older than 10 s is stale).
 */
async function locked<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const key = resolve(dir);
  const run = (chains.get(key) ?? Promise.resolve()).then(() => withLockFile(key, fn));
  const tail = run.catch(() => undefined);
  chains.set(key, tail);
  try {
    return await run;
  } finally {
    if (chains.get(key) === tail) chains.delete(key);
  }
}

async function withLockFile<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const lock = join(dir, ".write.lock");
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx"));
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      let age = 0;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue; // removed meanwhile: try again at once
      }
      if (age > LOCK_STALE_MS) {
        rmSync(lock, { force: true });
        continue;
      }
      if (Date.now() > until) throw new CliError(EXIT.usage, `Recording folder ${dir} is busy; try again.`);
      await sleep(25);
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lock, { force: true });
  }
}

/** `session`, else `$LOOKHERE_SESSION`, else the only running one. */
function liveDefault(home: string, session: string | undefined): Promise<SessionInfo> {
  return pickSession(home, session ?? (envVar("SESSION") || undefined));
}

async function ask<R extends IpcRequest>(home: string, session: string, req: R) {
  try {
    return await ipcRequest(session, req, { home });
  } catch (err) {
    throw new CliError(EXIT.chrome, `Session ${session} did not answer: ${oneLine(err)}`);
  }
}

/** A recording folder: a path to a folder with a manifest, else an id in `<home>/recordings/`. */
function folderOf(home: string, recording: string): string {
  const path = resolve(recording);
  const dir = existsSync(join(path, "manifest.json")) ? path : join(recordingsDir(home), recording);
  if (!existsSync(join(dir, "manifest.json"))) throw new CliError(EXIT.notFound, `Recording ${recording} not found.`);
  return dir;
}

async function load(dir: string, recording: string): Promise<Recording> {
  try {
    return await readRecording(dir);
  } catch (err) {
    throw new CliError(EXIT.usage, `Cannot read recording ${recording}: ${oneLine(err)}`);
  }
}

function checkInside(ex: Recording, atMs: number): void {
  if (!ex.manifest.incomplete && atMs > ex.manifest.durationMs) {
    throw new CliError(EXIT.usage, `--at ${atMs} is after the end of the recording (${ex.manifest.durationMs} ms).`);
  }
}

/** `<prefix><n>` with n = max existing + 1. */
function nextId(prefix: string, items: { id: string }[]): string {
  const re = new RegExp(`^${prefix}(\\d+)$`);
  return `${prefix}${Math.max(0, ...items.map((k) => Number(re.exec(k.id)?.[1] ?? 0))) + 1}`;
}

/** Temp file + rename: a reader (or a crash) never sees half a file. */
function writeJson(file: string, value: unknown): void {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export async function addMark(home: string, target: Target, m: MarkInput): Promise<Mark> {
  const live = async (session: string) => {
    const res = await ask(home, session, { op: "mark", ...m });
    if (!res.ok) throw new CliError(EXIT.usage, res.error);
    return res.mark;
  };
  if (!target.recording) return live((await liveDefault(home, target.session)).session);
  if (isHtml(target.recording)) throw new CliError(EXIT.usage, "HTML exports are read-only; mark the recording folder or id.");
  if (m.atMs === undefined) throw new CliError(EXIT.usage, "--recording needs --at <ms>.");
  const s = await liveFor(home, target.recording);
  if (s) return live(s.session);
  const atMs = m.atMs;
  const recording = target.recording;
  const dir = folderOf(home, recording);
  return locked(dir, async () => {
    const ex = await load(dir, recording);
    checkInside(ex, atMs);
    const mark = Mark.parse({
      id: nextId("m", ex.marks),
      atMs,
      label: m.label,
      ...(m.narration !== undefined ? { narration: m.narration } : {}),
      ...(m.expected !== undefined ? { expected: m.expected } : {}),
      ...(m.actual !== undefined ? { actual: m.actual } : {}),
      ...(m.dull ? { dull: true } : {}),
      // Same name as the manifest author: the player shows such marks as the agent's.
      author: ex.manifest.author.name,
    });
    writeJson(join(dir, "marks.json"), [...ex.marks, mark].sort((a, b) => a.atMs - b.atMs));
    return mark;
  });
}

/** Same checks as the daemon's `badRequest`, with CLI texts. */
function checkAnnotation(a: AnnotateInput): void {
  if (!SHAPES.includes(a.shape)) throw new CliError(EXIT.usage, `--shape takes ${SHAPES.join(", ")}, not "${a.shape}".`);
  if (!Number.isInteger(a.forMs) || a.forMs <= 0) throw new CliError(EXIT.usage, `--for needs a time above 0, like 3s or 1500ms.`);
  if (a.rect !== undefined && a.selector !== undefined) throw new CliError(EXIT.usage, "Use --rect x,y,w,h or --selector <css>, not both.");
  if (a.rect === undefined && a.selector === undefined) throw new CliError(EXIT.usage, "Use --rect x,y,w,h or --selector <css>.");
  if (a.rect) {
    const { x, y, w, h } = a.rect;
    if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) {
      throw new CliError(EXIT.usage, "--rect needs 4 numbers x,y,w,h with w and h above 0.");
    }
  }
  if (a.atMs !== undefined && (!Number.isInteger(a.atMs) || a.atMs < 0)) {
    throw new CliError(EXIT.usage, `--at needs a whole number of ms, not "${a.atMs}".`);
  }
}

export async function addAnnotation(home: string, target: Target, a: AnnotateInput): Promise<Annotation> {
  checkAnnotation(a);
  const live = async (session: string) => {
    const res = await ask(home, session, { op: "annotate", ...a });
    if (!res.ok) throw new CliError(EXIT.usage, res.error);
    return res.annotation;
  };
  if (!target.recording) return live((await liveDefault(home, target.session)).session);
  if (isHtml(target.recording)) throw new CliError(EXIT.usage, HTML_READ_ONLY);
  const s = await liveFor(home, target.recording);
  if (s) return live(s.session);
  if (a.selector !== undefined) throw new CliError(EXIT.usage, SELECTOR_LIVE_ONLY);
  if (a.atMs === undefined) throw new CliError(EXIT.usage, "--recording needs --at <ms>.");
  const atMs = a.atMs;
  const recording = target.recording;
  const dir = folderOf(home, recording);
  return locked(dir, async () => {
    const ex = await load(dir, recording);
    checkInside(ex, atMs);
    const annotation = Annotation.parse({
      id: nextId("a", ex.annotations),
      fromMs: atMs,
      toMs: atMs + a.forMs,
      shape: a.shape,
      rect: a.rect,
      ...(a.text !== undefined ? { text: a.text } : {}),
      ...(a.color !== undefined ? { color: a.color } : {}),
      author: ex.manifest.author.name,
    });
    writeJson(join(dir, "annotations.json"), [...ex.annotations, annotation].sort((x, y) => x.fromMs - y.fromMs));
    return annotation;
  });
}

/** Author default: `$LOOKHERE_AUTHOR`, else `Claude`. Works on a running session's folder too. */
export async function addComment(home: string, recording: string, c: { body: string; atMs?: number; author?: string }): Promise<Comment> {
  if (isHtml(recording)) throw new CliError(EXIT.usage, HTML_READ_ONLY);
  const dir = folderOf(home, recording);
  return locked(dir, async () => {
    const ex = await load(dir, recording);
    if (c.atMs !== undefined) checkInside(ex, c.atMs);
    const comment = Comment.parse({
      id: nextId("c", ex.comments),
      ...(c.atMs !== undefined ? { atMs: c.atMs } : {}),
      body: c.body,
      author: c.author || envVar("AUTHOR") || "Claude",
      createdAt: new Date().toISOString(),
    });
    writeJson(join(dir, "comments.json"), [...ex.comments, comment]);
    return comment;
  });
}

/** An agent skip: the player plays `fromMs..toMs` fast. Author default: `$LOOKHERE_AUTHOR`, else `Claude`. Works on a running session's folder too. */
export async function addSkip(
  home: string,
  recording: string,
  k: { fromMs: number; toMs: number; reason?: string; author?: string },
): Promise<Skip> {
  if (isHtml(recording)) throw new CliError(EXIT.usage, HTML_READ_ONLY);
  if (k.toMs <= k.fromMs) throw new CliError(EXIT.usage, "--to must be after --from.");
  const dir = folderOf(home, recording);
  return locked(dir, async () => {
    const ex = await load(dir, recording);
    if (!ex.manifest.incomplete && k.toMs > ex.manifest.durationMs) {
      throw new CliError(EXIT.usage, `--to ${k.toMs} is after the end of the recording (${ex.manifest.durationMs} ms).`);
    }
    const skips = ex.skips ?? [];
    const skip = Skip.parse({
      id: nextId("s", skips),
      fromMs: k.fromMs,
      toMs: k.toMs,
      source: "agent",
      ...(k.reason !== undefined ? { reason: k.reason } : {}),
      author: k.author || envVar("AUTHOR") || "Claude",
    });
    writeJson(join(dir, "skips.json"), [...skips, skip].sort((a, b) => a.fromMs - b.fromMs));
    return skip;
  });
}

export const AUTO_SKIP_REASON = "no change on screen";

/** Agent skips as they are, the old auto skips replaced by `frozen`; sorted, auto ids after the agent ids. */
export function withAutoSkips(skips: Skip[], frozen: { fromMs: number; toMs: number }[]): Skip[] {
  const kept = skips.filter((k) => k.source !== "auto");
  const out = [...kept];
  for (const f of frozen) {
    out.push({ id: nextId("s", out), fromMs: f.fromMs, toMs: f.toMs, source: "auto", reason: AUTO_SKIP_REASON, author: "lookhere" });
  }
  return out.sort((a, b) => a.fromMs - b.fromMs);
}

/** Writes `withAutoSkips` to the folder's `skips.json`. */
export async function replaceAutoSkips(dir: string, frozen: { fromMs: number; toMs: number }[]): Promise<Skip[]> {
  return locked(dir, async () => {
    const skips = withAutoSkips((await load(dir, dir)).skips ?? [], frozen);
    writeJson(join(dir, "skips.json"), skips);
    return skips;
  });
}

const KINDS = RecordingKind.options;

/**
 * Sets `manifest.intro` (and `kind`) of a finished recording. Kind: `--kind`, else the text prefix
 * ("Demo: ..."), else the old kind, else bug. The text always gets the prefix of that kind (a
 * different prefix is replaced); no text = kind + title. `durMs` is 3500 until `lookhere narrate` sets it.
 */
export async function setIntro(
  home: string,
  recording: string,
  o: { text?: string; kind?: string },
): Promise<{ kind: RecordingKind; intro: NonNullable<Manifest["intro"]>; narrated: boolean }> {
  if (o.kind !== undefined && !KINDS.includes(o.kind as RecordingKind)) {
    throw new CliError(EXIT.usage, `--kind takes ${KINDS.join(", ")}, not "${o.kind}".`);
  }
  if (isHtml(recording)) throw new CliError(EXIT.usage, HTML_READ_ONLY);
  // The daemon writes the manifest from memory at stop: a change now would be lost.
  if (await liveFor(home, recording)) throw new CliError(EXIT.usage, "Stop the recording first.");
  const dir = folderOf(home, recording);
  return locked(dir, async () => {
    const ex = await load(dir, recording);
    const given = o.text?.trim();
    const kind = (o.kind as RecordingKind | undefined) ?? (given ? introKind(given) : undefined) ?? ex.manifest.kind ?? "bug";
    const body = given ? introBody(given).trim() : "";
    const text = defaultIntroText(kind, body || ex.manifest.title);
    const intro = { text, durMs: INTRO_DEFAULT_MS };
    // Raw JSON, so fields this version does not know stay as they are.
    const mfile = join(dir, "manifest.json");
    const raw = JSON.parse(readFileSync(mfile, "utf8")) as Record<string, unknown>;
    raw.version = FORMAT_VERSION;
    raw.kind = kind;
    raw.intro = intro;
    writeJson(mfile, raw);
    return { kind, intro, narrated: ex.manifest.narration !== undefined };
  });
}
