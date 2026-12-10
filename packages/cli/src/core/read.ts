import {
  annotationLine,
  bodyError,
  counts,
  eventLine,
  errorEvents,
  markLine,
  summaryLines,
  type Recording,
  type RecordingEvent,
} from "@lookhere/format/browser";
import { CliError, EXIT } from "../errors.js";

/**
 * The read commands without I/O: one function per command, `(ex, filters) => Out`.
 * `json` is what `--json` prints (and what the MCP read tools return); `text` is the text form.
 * Shared by `commands/read.ts` and `mcp.ts`. Errors are `CliError`s with the CLI text.
 */
export type Out = { json: unknown; text: string };

type NetworkEvent = Extract<RecordingEvent, { type: "network" }>;
/** An event with its 1-based position in `recording.events` (the `#n` in text lines). */
type Numbered = { e: RecordingEvent; n: number };

export const DEFAULT_LIMIT = 50;
const SUMMARY_ERRORS = 5;
const LEVELS = ["log", "info", "warn", "error", "debug"];

function numbered(ex: Recording): Numbered[] {
  return ex.events.map((e, i) => ({ e, n: i + 1 }));
}

/** `--name <n>`: a whole number, or `fallback` when not given. */
export function int(name: string, v: string | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  if (!/^\d+$/.test(v)) throw new CliError(EXIT.usage, `${name} needs a whole number, not "${v}".`);
  return Number(v);
}

function list(v: string | undefined): string[] {
  return (v ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

/** The items, at most `limit`, with a note about the rest in text mode. */
function events(items: Numbered[], limit: number, toJson: (e: RecordingEvent) => unknown = (e) => e, extra?: (e: RecordingEvent) => string[]): Out {
  const shown = items.slice(0, limit);
  const lines = shown.flatMap(({ e, n }) => [eventLine(e, n), ...(extra?.(e) ?? [])]);
  if (items.length > shown.length) lines.push(`… ${items.length - shown.length} more (use --limit)`);
  return { json: shown.map(({ e }) => toJson(e)), text: lines.length ? lines.join("\n") : "None." };
}

export function summaryOf(ex: Recording) {
  const errors = errorEvents(ex.events);
  return {
    id: ex.manifest.id,
    title: ex.manifest.title,
    url: ex.manifest.env.url,
    createdAt: ex.manifest.createdAt,
    durationMs: ex.manifest.durationMs,
    incomplete: ex.manifest.incomplete ?? false,
    author: ex.manifest.author,
    ...(ex.manifest.kind !== undefined && { kind: ex.manifest.kind }),
    ...(ex.manifest.intro !== undefined && { intro: ex.manifest.intro }),
    links: ex.manifest.links,
    counts: counts(ex),
    errors: errors.slice(0, SUMMARY_ERRORS).map(withoutBodies),
    marks: ex.marks,
    ...(ex.skips?.length && {
      skips: { agent: ex.skips.filter((k) => k.source === "agent").length, auto: ex.skips.filter((k) => k.source === "auto").length },
    }),
  };
}

function summaryText(ex: Recording): string {
  const index = new Map(ex.events.map((e, i) => [e, i + 1]));
  const errors = errorEvents(ex.events).map((e) => ({ e, n: index.get(e)! }));
  const out = [`Recording: ${ex.manifest.id}`, ...summaryLines(ex), ""];
  out.push(errors.length > SUMMARY_ERRORS ? `Errors (first ${SUMMARY_ERRORS} of ${errors.length}):` : `Errors (${errors.length}):`);
  out.push(...(errors.length ? errors.slice(0, SUMMARY_ERRORS).map(({ e, n }) => eventLine(e, n)) : ["None."]));
  out.push("", `Marks (${ex.marks.length}):`, ...(ex.marks.length ? ex.marks.map(markLine) : ["None."]));
  return out.join("\n");
}

export function readSummary(ex: Recording): Out {
  return { json: summaryOf(ex), text: summaryText(ex) };
}

export type ConsoleFilters = { level?: string; after?: number; limit?: number };

/** Throws on a bad `level`. Call it before loading the recording (the CLI checks flags first). */
export function checkConsole(f: ConsoleFilters): void {
  for (const l of list(f.level)) if (!LEVELS.includes(l)) throw new CliError(EXIT.usage, `--level takes ${LEVELS.join(", ")}, not "${l}".`);
}

export function readConsole(ex: Recording, f: ConsoleFilters): Out {
  checkConsole(f);
  const levels = list(f.level);
  const after = f.after ?? 0;
  const items = numbered(ex).filter(({ e }) => {
    if (e.type !== "console" && e.type !== "error") return false;
    const level = e.type === "error" ? "error" : e.level;
    return e.t >= after && (levels.length === 0 || levels.includes(level));
  });
  return events(items, f.limit ?? DEFAULT_LIMIT);
}

export type NetworkFilters = { status?: string; failed?: boolean; host?: string; method?: string; bodies?: boolean; limit?: number };

/** `--status 4xx,5xx,404`: true if the status matches one of them. */
function statusFilter(spec: string): (s: number | undefined) => boolean {
  const parts = list(spec);
  for (const p of parts) {
    if (!/^[1-5](xx|\d\d)$/.test(p)) throw new CliError(EXIT.usage, `--status takes 4xx, 5xx or a code like 404, not "${p}".`);
  }
  return (s) =>
    s !== undefined && parts.some((p) => (p.endsWith("xx") ? Math.floor(s / 100) === Number(p[0]) : s === Number(p)));
}

/** `--status 4xx` or `5xx` also lists 2xx responses whose body says error (see `bodyError`). */
function wantsBodyErrors(spec: string): boolean {
  return list(spec).some((p) => p === "4xx" || p === "5xx");
}

/** Throws on `status` + `failed`, or a bad `status`. */
export function checkNetwork(f: NetworkFilters): void {
  if (f.status !== undefined && f.failed) throw new CliError(EXIT.usage, "Use --status or --failed, not both.");
  if (f.status !== undefined) statusFilter(f.status);
}

function hostMatches(url: string, host: string): boolean {
  let h: string;
  try {
    h = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  const want = host.toLowerCase();
  return h === want || h.endsWith(`.${want}`);
}

function bodyLines(e: RecordingEvent): string[] {
  if (e.type !== "network") return [];
  const out: string[] = [];
  const indent = (label: string, body: string) => [`  ${label}:`, ...body.split("\n").map((l) => `    ${l}`)];
  if (e.reqBody !== undefined) out.push(...indent("request body", e.reqBody));
  if (e.resBody !== undefined) out.push(...indent("response body", e.resBody));
  if (e.reqBody === undefined && e.resBody === undefined && e.bodyNote) out.push(`  body: ${e.bodyNote}`);
  return out;
}

function withoutBodies(e: RecordingEvent): RecordingEvent {
  if (e.type !== "network") return e;
  const { reqBody: _q, resBody: _s, ...rest } = e;
  return rest;
}

export function readNetwork(ex: Recording, f: NetworkFilters): Out {
  checkNetwork(f);
  const status = f.status !== undefined ? statusFilter(f.status) : undefined;
  const inBody = f.status !== undefined && wantsBodyErrors(f.status);
  const items = numbered(ex).filter(({ e }) => {
    if (e.type !== "network") return false;
    const n: NetworkEvent = e;
    if (status && !status(n.status) && !(inBody && bodyError(n) !== undefined)) return false;
    if (f.failed && n.failed === undefined) return false;
    if (f.host && !hostMatches(n.url, f.host)) return false;
    if (f.method && n.method.toUpperCase() !== f.method.toUpperCase()) return false;
    return true;
  });
  return events(items, f.limit ?? DEFAULT_LIMIT, f.bodies ? undefined : withoutBodies, f.bodies ? bodyLines : undefined);
}

export function readActions(ex: Recording): Out {
  // Pointer moves are only for the player cursor.
  return events(numbered(ex).filter(({ e }) => e.type === "action" && e.kind !== "move"), Infinity);
}

export function readMarks(ex: Recording): Out {
  return { json: ex.marks, text: ex.marks.length ? ex.marks.map(markLine).join("\n") : "None." };
}

export function readAnnotations(ex: Recording): Out {
  const a = ex.annotations;
  return { json: a, text: a.length ? a.map(annotationLine).join("\n") : "None." };
}

/** `--at 1000,4000`. */
export function parseTimes(at: string): number[] {
  const times = at.split(",").map((s) => s.trim());
  if (times.length === 0 || times.some((t) => !/^\d+$/.test(t))) {
    throw new CliError(EXIT.usage, `--at takes ms values like 1000,4000, not "${at}".`);
  }
  return times.map(Number);
}

export type FramesOptions = { overview?: boolean; at?: number[] };

/** Exactly one of `overview` or `at`. */
export function checkFrames(f: FramesOptions): void {
  if (!f.overview === (f.at === undefined)) throw new CliError(EXIT.usage, "Use --overview or --at <ms>.");
}
