// Text forms of a recording for coding agents. Browser-safe: no Node imports.
import type { Annotation, Recording, RecordingEvent, Mark } from "./schema.js";

type NetworkEvent = Extract<RecordingEvent, { type: "network" }>;

/** `m:ss` from ms. */
export function formatTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Bodies larger than this are not checked for an error message. */
const BODY_CHECK_MAX = 256 * 1024;
/** Max length of the message that `bodyError` returns. */
const BODY_ERROR_MAX = 160;
/** `status` values that say the call failed. */
const BAD_STATUS = new Set(["error", "fail", "failed", "failure"]);

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** A message from `"text"`, `{ message: "text" }` or `["text"]`. Empty = undefined. */
function messageOf(v: unknown): string | undefined {
  if (typeof v === "string") return v.trim() || undefined;
  if (Array.isArray(v)) return v.length ? (messageOf(v[0]) ?? "error") : undefined;
  if (isObj(v)) {
    for (const k of ["message", "msg", "detail", "title", "reason", "code"]) {
      const m = messageOf(v[k]);
      if (m) return m;
    }
    return Object.keys(v).length ? "error" : undefined;
  }
  return undefined;
}

/**
 * The error message in one JSON object, or undefined when it does not clearly say error.
 * Error: `success: false` / `ok: false`, a non-empty `errors` list, a non-empty `error`, or
 * `status: "error"`. `error: null`, `errors: []` and a lone `message` or `reason` are not errors.
 */
function objectError(o: Record<string, unknown>): string | undefined {
  const failedFlag = o.success === false || o.ok === false;
  const badStatus = typeof o.status === "string" && BAD_STATUS.has(o.status.toLowerCase());
  const errorsList = Array.isArray(o.errors) && o.errors.length > 0;
  const err = o.error === true ? "error: true" : messageOf(o.error);
  if (!failedFlag && !badStatus && !errorsList && !err) return undefined;
  return (
    err ??
    (errorsList ? messageOf(o.errors) : undefined) ??
    messageOf(o.reason) ??
    messageOf(o.message) ??
    (failedFlag ? `${o.success === false ? "success" : "ok"}: false` : "error")
  );
}

/** JSON values in a body: the whole body, or the lines of a React Server Components stream (`1:{...}`). */
function bodyValues(body: string): unknown[] {
  const s = body.trim();
  if (/^[[{]/.test(s)) {
    try {
      return [JSON.parse(s)];
    } catch {
      // not one JSON value: try the lines below
    }
  }
  const out: unknown[] = [];
  for (const line of s.split("\n")) {
    const m = /^[0-9a-f]{1,8}:([[{].*)$/i.exec(line.trim());
    if (!m) continue;
    try {
      out.push(JSON.parse(m[1]!));
    } catch {
      // not JSON
    }
  }
  return out;
}

/**
 * The error message in the body of a 2xx response, e.g. a GraphQL `errors` list, `{"success": false}`,
 * or a Next.js server action line `1:{"success":false,"reason":"..."}`. Undefined when the body does
 * not clearly say error (or the status is not 2xx, or there is no body). Short: max 160 chars.
 */
export function bodyError(e: RecordingEvent): string | undefined {
  if (e.type !== "network" || e.failed !== undefined || e.status === undefined) return undefined;
  if (e.status < 200 || e.status >= 300 || !e.resBody || e.resBody.length > BODY_CHECK_MAX) return undefined;
  for (const v of bodyValues(e.resBody)) {
    const objs = Array.isArray(v) ? v.filter(isObj) : isObj(v) ? [v] : [];
    for (const o of objs) {
      const m = objectError(o);
      if (m) {
        const one = m.replace(/\s+/g, " ");
        return one.length > BODY_ERROR_MAX ? `${one.slice(0, BODY_ERROR_MAX - 1)}…` : one;
      }
    }
  }
  return undefined;
}

/**
 * A console error, an uncaught exception, or a request that failed, got a 4xx/5xx,
 * or got a 2xx whose body says error (see `bodyError`).
 */
export function isErrorEvent(e: RecordingEvent): boolean {
  if (e.type === "error") return true;
  if (e.type === "console") return e.level === "error";
  if (e.type === "network") return e.failed !== undefined || (e.status ?? 0) >= 400 || bodyError(e) !== undefined;
  return false;
}

/**
 * The error-like events, without Chrome's duplicate "Failed to load resource" console lines
 * for requests that are already in the list as failed/4xx/5xx network events.
 */
export function errorEvents(events: RecordingEvent[]): RecordingEvent[] {
  const errors = events.filter(isErrorEvent);
  const failedUrls = new Set(errors.filter(isFailedRequest).map((e) => e.url));
  return errors.filter(
    (e) => !(e.type === "console" && e.text.startsWith("Failed to load resource") && e.source && failedUrls.has(e.source.url)),
  );
}

/** A request that failed, got a 4xx/5xx, or got a 2xx with an error in the body. */
export function isFailedRequest(e: RecordingEvent): e is NetworkEvent {
  return e.type === "network" && isErrorEvent(e);
}

/** Second-level labels under a 2-letter country code that are public suffixes (co.uk, com.au). */
const SHARED_SLD = new Set(["co", "com", "net", "org", "gov", "edu", "ac"]);

/**
 * The site of a host: its registrable domain ("app.acme.com" -> "acme.com", "shop.x.co.uk" -> "x.co.uk").
 * A rough rule without the public suffix list. IPs and one-label hosts stay as they are.
 */
function siteOf(hostname: string): string {
  if (/^[\d.]+$/.test(hostname) || hostname.includes(":")) return hostname;
  const labels = hostname.split(".");
  const n = labels.length >= 3 && labels.at(-1)!.length === 2 && SHARED_SLD.has(labels.at(-2)!) ? 3 : 2;
  return labels.slice(-n).join(".");
}

function httpHost(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when `url` is on the same site as the recorded page `pageUrl` (same registrable domain).
 * When the page or the request is not http(s) (about:blank, data:, blob:), it counts as first-party.
 */
export function isFirstParty(url: string, pageUrl: string): boolean {
  const page = httpHost(pageUrl);
  const host = httpHost(url);
  if (!page || !host) return true;
  return host === page || siteOf(host) === siteOf(page);
}

/** One line, at most `max` chars (then `…`). */
export function quote(s: string, max = 200): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

/** The part after `[time #n] `. */
function eventBody(e: RecordingEvent): string {
  switch (e.type) {
    case "console":
      return `${e.level}: ${quote(e.text, 500)}${e.source ? ` (${e.source.url}:${e.source.line})` : ""}`;
    case "error":
      return `exception: ${quote(e.text, 500)}`;
    case "network": {
      const inBody = bodyError(e);
      const result =
        e.failed !== undefined
          ? `failed: ${e.failed}`
          : e.status !== undefined
            ? inBody !== undefined
              ? `${e.status}, error in body: ${inBody}`
              : String(e.status)
            : "no response";
      const extra = [e.resourceType, e.durationMs !== undefined ? `${Math.round(e.durationMs)}ms` : undefined].filter(Boolean);
      return `${e.method} ${e.url} → ${result} (${extra.join(", ")})`;
    }
    case "action": {
      // The label names the field ("Line Items Sum"); the selector stays for the agent.
      const parts = [e.kind, e.label ? `${quote(e.label, 80)} (${e.selector})` : e.selector];
      if (e.text) parts.push(`"${quote(e.text, 80)}"`);
      if (e.value !== undefined) parts.push(`= "${quote(e.value, 80)}"`);
      return parts.join(" ");
    }
    case "navigation":
      return `navigation (${e.kind}) ${e.url}`;
    case "info":
      return `info: ${e.text}`;
  }
}

/**
 * One line: `[0:04 #3] GET https://… → 500 (fetch, 12ms)`. `n` is the 1-based position of the
 * event in `recording.events`, so the number is the same in every list.
 */
export function eventLine(e: RecordingEvent, n: number): string {
  return `[${formatTime(e.t)} #${n}] ${eventBody(e)}`;
}

export function markLine(m: Mark): string {
  const story = [m.expected !== undefined && `expected: ${quote(m.expected, 120)}`, m.actual !== undefined && `actual: ${quote(m.actual, 120)}`].filter(Boolean);
  return (
    `[${formatTime(m.atMs)} ${m.id}] ${m.label}${m.narration ? ` - ${m.narration}` : ""}` +
    `${story.length ? ` (${story.join("; ")})` : ""}${m.dull ? " [dull]" : ""}`
  );
}

export function annotationLine(a: Annotation): string {
  const r = a.rect;
  return `[${formatTime(a.fromMs)}-${formatTime(a.toMs)} ${a.id}] ${a.shape}${a.text ? ` "${quote(a.text, 80)}"` : ""} at ${r.x},${r.y} ${r.w}x${r.h}`;
}

/**
 * `errors` = all problems (exceptions, console errors, failed requests; see `errorEvents`).
 * The recorder's `StopResult.counts.exceptions` counts uncaught exceptions only.
 */
export type Counts = { console: number; network: number; actions: number; navigations: number; errors: number; marks: number };

export function counts(ex: Recording): Counts {
  const n = (type: RecordingEvent["type"]) => ex.events.filter((e) => e.type === type).length;
  return {
    console: n("console"),
    network: n("network"),
    // Pointer moves are only for the cursor in the player, not steps.
    actions: ex.events.filter((e) => e.type === "action" && e.kind !== "move").length,
    navigations: n("navigation"),
    errors: errorEvents(ex.events).length,
    marks: ex.marks.length,
  };
}

/** Header lines shared by `lookhere read summary` and `agentText`. */
export function summaryLines(ex: Recording): string[] {
  const m = ex.manifest;
  const c = counts(ex);
  const skips = ex.skips ?? [];
  const agentSkips = skips.filter((k) => k.source === "agent").length;
  return [
    `Title: ${m.title}`,
    `URL: ${m.env.url}`,
    `Duration: ${formatTime(m.durationMs)}${m.incomplete ? " (incomplete recording)" : ""}`,
    `Author: ${m.author.name} (${m.author.kind})`,
    // 1.2.0 lines: only when set, so older recordings read the same.
    ...(m.kind ? [`Kind: ${m.kind}`] : []),
    ...(m.intro ? [`Intro: ${m.intro.text} (0:00-${formatTime(m.intro.durMs)})`] : []),
    ...(skips.length ? [`Skips: ${skips.length} (${agentSkips} agent, ${skips.length - agentSkips} auto)`] : []),
    `Recorded: ${m.createdAt}`,
    `Browser: ${m.env.browser}, ${m.env.os}, ${m.env.viewport.width}x${m.env.viewport.height}`,
    // 1.6.0 lines: only when captured.
    ...(m.env.locale ? [`Locale: ${m.env.locale}`] : []),
    ...(m.env.timezone ? [`Time zone: ${m.env.timezone}`] : []),
    `Jira: ${m.links.jira.length ? m.links.jira.join(", ") : "none"}`,
    `Counts: ${c.console} console, ${c.network} network, ${c.actions} actions, ${c.navigations} navigations, ${c.errors} errors, ${c.marks} marks`,
  ];
}

const BODY_MAX = 2000;
const ERRORS_MAX = 50;
const ACTIONS_MAX = 30;

function fence(body: string, lang = ""): string {
  const longest = Math.max(2, ...[...body.matchAll(/`+/g)].map((x) => x[0].length));
  const f = "`".repeat(longest + 1);
  const text = body.length > BODY_MAX ? `${body.slice(0, BODY_MAX)}\n… (${body.length - BODY_MAX} more chars)` : body;
  return `${f}${lang}\n${text}\n${f}`;
}

function header(h: Record<string, string>, name: string): string | undefined {
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === name) return v;
  return undefined;
}

function bodyLang(mime: string | undefined, body: string): string {
  if (mime?.includes("json")) return "json";
  return /^\s*[[{]/.test(body) ? "json" : "";
}

/**
 * The Markdown that "Copy data for agent" puts on the clipboard: summary, errors, marks, the
 * last 30 actions, and the failed/4xx/5xx requests with their bodies.
 */
export function agentText(ex: Recording): string {
  const index = new Map(ex.events.map((e, i) => [e, i + 1]));
  const line = (e: RecordingEvent) => eventLine(e, index.get(e)!);
  const out: string[] = [`# Recording: ${ex.manifest.title}`, "", `Recording id: ${ex.manifest.id}`];
  out.push(...summaryLines(ex).slice(1));

  const errors = errorEvents(ex.events);
  out.push("", `## Errors (${errors.length})`, "");
  if (errors.length === 0) out.push("None.");
  for (const e of errors.slice(0, ERRORS_MAX)) out.push(`- ${line(e)}`);
  if (errors.length > ERRORS_MAX) out.push(`- … ${errors.length - ERRORS_MAX} more`);

  out.push("", `## Marks (${ex.marks.length})`, "");
  if (ex.marks.length === 0) out.push("None.");
  for (const m of ex.marks) out.push(`- ${markLine(m)}`);

  const actions = ex.events.filter((e) => e.type === "action" && e.kind !== "move");
  const last = actions.slice(-ACTIONS_MAX);
  out.push("", actions.length > ACTIONS_MAX ? `## Last ${ACTIONS_MAX} actions (of ${actions.length})` : `## Actions (${actions.length})`, "");
  if (actions.length === 0) out.push("None.");
  for (const e of last) out.push(`- ${line(e)}`);

  const failed = ex.events.filter(isFailedRequest);
  out.push("", `## Failed requests (${failed.length})`);
  if (failed.length === 0) out.push("", "None.");
  for (const e of failed) {
    out.push("", `### ${line(e)}`);
    const type = e.mimeType ?? header(e.resHeaders, "content-type");
    if (type) out.push("", `Response content-type: ${type}`);
    if (e.reqBody !== undefined) out.push("", "Request body:", "", fence(e.reqBody, bodyLang(header(e.reqHeaders, "content-type"), e.reqBody)));
    if (e.resBody !== undefined) out.push("", "Response body:", "", fence(e.resBody, bodyLang(e.mimeType, e.resBody)));
    if (e.reqBody === undefined && e.resBody === undefined && e.bodyNote) out.push("", `Body: ${e.bodyNote}`);
  }
  return `${out.join("\n")}\n`;
}
