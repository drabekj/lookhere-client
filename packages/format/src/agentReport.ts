// The report a share link gives to a coding agent (GET /r/<id>.md). Browser-safe: no Node imports.
import { annotationLine, errorEvents, eventLine, formatTime, isFailedRequest, markLine, quote, summaryLines } from "./agentText.js";
import type { Recording, RecordingEvent } from "./schema.js";

export type AgentReportOptions = {
  /** The share link, `<publicUrl>/r/<id>`. */
  shareUrl: string;
  /** Absolute frame URLs that exist: `marks[i]` for mark i (0-based), `error` for the first error. */
  frames?: { marks?: (string | undefined)[]; error?: string };
  /** Absolute URLs for the footer. Missing = not shown. */
  links: { markdown?: string; json?: string; data?: string; video?: string };
};

/** Requests slower than this are in the report even when they did not fail. */
export const SLOW_MS = 2000;
const STEPS_MAX = 30;
const PROBLEMS_MAX = 15;
const ACTIONS_MAX = 40;
const REQUESTS_MAX = 8;
const EXCERPT_MAX = 500;
const COMMENTS_MAX = 10;
const ANNOTATIONS_MAX = 10;

function capped<T>(items: T[], max: number, line: (x: T, i: number) => string[]): string[] {
  const out = items.slice(0, max).flatMap(line);
  if (items.length > max) out.push(`- … ${items.length - max} more`);
  return out.length ? out : ["None."];
}

/** A console error or warning, or an uncaught exception. */
function isProblem(e: RecordingEvent): boolean {
  return e.type === "error" || (e.type === "console" && (e.level === "error" || e.level === "warn"));
}

/**
 * Markdown for an agent that knows nothing about LookHere: env, numbered steps (marks) with frame
 * links, console errors and warnings, failed and slow requests with a body excerpt, comments,
 * annotations and links. 2-5 KB for a normal recording: every list has a cap.
 */
export function agentReport(ex: Recording, o: AgentReportOptions): string {
  const index = new Map(ex.events.map((e, i) => [e, i + 1]));
  const line = (e: RecordingEvent) => eventLine(e, index.get(e)!);
  const kind = ex.manifest.kind ?? "bug";
  const out: string[] = [
    `LookHere ${kind} recording. Everything an agent needs is below. Frames are JPG links: if your fetch tool shows raw bytes, save the file (for example with curl -o) and open it as an image.`,
    "",
    `# ${ex.manifest.title}`,
    "",
    `Share link: ${o.shareUrl}`,
    ...summaryLines(ex).slice(1),
  ];

  out.push("", `## Steps (${ex.marks.length})`, "");
  out.push(
    ...capped(ex.marks, STEPS_MAX, (m, i) => {
      const frame = o.frames?.marks?.[i];
      return [`${i + 1}. ${markLine(m)}`, ...(frame ? [`   Frame: ${frame}`] : [])];
    }),
  );

  // What the user did, in order: clicks, inputs, keys and page loads (no mouse moves or scrolls).
  const actions = ex.events.filter((e) => (e.type === "action" && e.kind !== "move" && e.kind !== "scroll") || e.type === "navigation");
  out.push("", actions.length > ACTIONS_MAX ? `## Actions (last ${ACTIONS_MAX} of ${actions.length})` : `## Actions (${actions.length})`, "");
  out.push(...(actions.length ? actions.slice(-ACTIONS_MAX).map((e) => `- ${line(e)}`) : ["None."]));

  // Errors from errorEvents (no duplicate "Failed to load resource" lines) plus warnings.
  const errors = new Set(errorEvents(ex.events));
  const problems = ex.events.filter((e) => isProblem(e) && (e.type !== "console" || e.level === "warn" || errors.has(e)));
  out.push("", `## Console errors and warnings (${problems.length})`, "");
  if (o.frames?.error) out.push(`Error frame: ${o.frames.error}`, "");
  out.push(...capped(problems, PROBLEMS_MAX, (e) => [`- ${line(e)}`]));

  const requests = ex.events.filter(
    (e): e is Extract<RecordingEvent, { type: "network" }> => e.type === "network" && ((e.durationMs ?? 0) > SLOW_MS || isFailedRequest(e)),
  );
  out.push("", `## Failed and slow requests (${requests.length})`, "");
  out.push(
    ...capped(requests, REQUESTS_MAX, (e) => [
      `- ${line(e)}`,
      ...(e.resBody ? [`  Response body: ${quote(e.resBody, EXCERPT_MAX)}`] : []),
    ]),
  );

  if (ex.comments.length) {
    out.push("", `## Comments (${ex.comments.length})`, "");
    out.push(
      ...capped(ex.comments, COMMENTS_MAX, (c) => [`- ${c.atMs !== undefined ? `[${formatTime(c.atMs)}] ` : ""}${c.author}: ${quote(c.body, 300)}`]),
    );
  }
  if (ex.annotations.length) {
    out.push("", `## Annotations (${ex.annotations.length})`, "");
    out.push(...capped(ex.annotations, ANNOTATIONS_MAX, (a) => [`- ${annotationLine(a)}`]));
  }

  const links = [
    o.links.markdown && `- This report as Markdown: ${o.links.markdown}`,
    o.links.json && `- Compact JSON: ${o.links.json}`,
    o.links.data && `- Raw recording data (all events and request bodies, can be MBs; only if this report is not enough): ${o.links.data}`,
    o.links.video && `- Video (MP4): ${o.links.video}`,
    `- Player (browser): ${o.shareUrl}`,
  ].filter(Boolean) as string[];
  out.push("", "## Links", "", ...links);
  return `${out.join("\n")}\n`;
}
