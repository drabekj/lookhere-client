import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { ulid } from "ulid";
import { Annotation, Comment, Recording, RecordingEvent, Manifest, Mark, Skip, isCompatible } from "./schema.js";

/**
 * Env var `LOOKHERE_<name>` (when not empty), else the old `EXHIBIT_<name>` (LookHere was named Exhibit before
 * 2026-12-04; old scripts still set the old names).
 */
export function envVar(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const v = env[`LOOKHERE_${name}`];
  return v !== undefined && v !== "" ? v : env[`EXHIBIT_${name}`];
}

let oldHomeHinted = false;

/**
 * `$LOOKHERE_HOME` (or `$EXHIBIT_HOME`), else `~/.lookhere`. When `~/.lookhere` does not exist
 * but the old `~/.exhibit` does, uses `~/.exhibit` and prints one hint to stderr (once per process).
 */
export function lookhereHome(env: NodeJS.ProcessEnv = process.env, base: string = homedir()): string {
  const set = envVar("HOME", env);
  if (set) return set;
  const home = join(base, ".lookhere");
  const old = join(base, ".exhibit");
  if (!existsSync(home) && existsSync(old)) {
    if (!oldHomeHinted) {
      oldHomeHinted = true;
      process.stderr.write(`lookhere: using ${old}; move ~/.exhibit to ~/.lookhere\n`);
    }
    return old;
  }
  return home;
}

/** `<home>/recordings`, or the old `<home>/exhibits` when only that one exists. */
export function recordingsDir(home: string): string {
  const dir = join(home, "recordings");
  const old = join(home, "exhibits");
  return !existsSync(dir) && existsSync(old) ? old : dir;
}

/** `lh_` + lower-case ULID. Old ids start with `ex_`; both stay valid. */
export function newRecordingId(): string {
  return `lh_${ulid().toLowerCase()}`;
}

async function readOptional(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

async function readJsonArray<T extends z.ZodTypeAny>(path: string, item: T): Promise<z.infer<T>[]> {
  const raw = await readOptional(path);
  return raw === undefined ? [] : z.array(item).parse(JSON.parse(raw));
}

export async function readRecording(dir: string): Promise<Recording> {
  const raw: unknown = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  const version = (raw as { version?: unknown } | null)?.version;
  if (typeof version === "string" && !isCompatible(version)) {
    throw new Error(`unsupported version ${version}`);
  }
  const manifest = Manifest.parse(raw);

  const jsonl = (await readOptional(join(dir, "events.jsonl"))) ?? "";
  const events = parseEvents(jsonl, manifest.incomplete === true);

  return {
    manifest,
    events,
    marks: await readJsonArray(join(dir, "marks.json"), Mark),
    annotations: await readJsonArray(join(dir, "annotations.json"), Annotation),
    comments: await readJsonArray(join(dir, "comments.json"), Comment),
    skips: await readJsonArray(join(dir, "skips.json"), Skip),
  };
}

/**
 * One event per line. A crash can cut the last line short: when `incomplete`, a last line that
 * is not valid JSON is skipped, and the events are sorted by `t`. Any other bad line throws
 * with its 1-based line number.
 */
function parseEvents(jsonl: string, incomplete: boolean): RecordingEvent[] {
  const lines = jsonl.split("\n");
  let last = lines.length - 1;
  while (last >= 0 && lines[last]!.trim() === "") last--;
  const events: RecordingEvent[] = [];
  for (let i = 0; i <= last; i++) {
    const line = lines[i]!;
    if (line.trim() === "") continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch (err) {
      if (incomplete && i === last) break;
      throw new Error(`events.jsonl line ${i + 1}: ${(err as Error).message}`);
    }
    const r = RecordingEvent.safeParse(json);
    if (!r.success) throw new Error(`events.jsonl line ${i + 1}: ${r.error.message}`);
    events.push(r.data);
  }
  // A finished recording is in t order. A killed recorder leaves arrival order: sort (stable).
  return incomplete ? events.sort((a, b) => a.t - b.t) : events;
}

export async function writeRecording(dir: string, ex: Recording): Promise<void> {
  const data = Recording.parse(ex);
  await mkdir(dir, { recursive: true });
  const events = [...data.events].sort((a, b) => a.t - b.t);
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  await Promise.all([
    writeFile(join(dir, "manifest.json"), json(data.manifest)),
    writeFile(join(dir, "events.jsonl"), events.map((e) => `${JSON.stringify(e)}\n`).join("")),
    writeFile(join(dir, "marks.json"), json(data.marks)),
    writeFile(join(dir, "annotations.json"), json(data.annotations)),
    writeFile(join(dir, "comments.json"), json(data.comments)),
    writeFile(join(dir, "skips.json"), json(data.skips ?? [])),
  ]);
}
