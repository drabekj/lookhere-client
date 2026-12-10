// Dev entry: loads the sample recording from the Vite dev middleware (see vite.config.ts).
// Dev-only demo options: ?demo=annotations (one annotation of each shape), ?demo=novideo
// (no video file and durationMs 0), ?demo=bodies (JSON bodies on the failed requests),
// ?demo=cursor (pointer moves and element boxes, as a 1.3.0 recorder writes them),
// ?theme=light|dark.
import "./theme.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { Annotation, Recording, RecordingEvent } from "@lookhere/format/browser";
import { LookHerePlayer } from "./LookHerePlayer";
import { CopyMenu } from "./player/CopyMenu";

const params = new URLSearchParams(location.search);
const demo = new Set((params.get("demo") ?? "").split(",").filter(Boolean));

function demoAnnotations(ex: Recording): Annotation[] {
  const agent = ex.manifest.author.name;
  const end = Math.max(ex.manifest.durationMs, 5000);
  return [
    { id: "d1", fromMs: 0, toMs: end, shape: "box", rect: { x: 12, y: 60, w: 110, h: 60 }, author: agent },
    { id: "d2", fromMs: 0, toMs: end, shape: "arrow", rect: { x: 640, y: 380, w: -220, h: -260 }, author: agent },
    {
      id: "d3",
      fromMs: 0,
      toMs: end,
      shape: "text",
      rect: { x: 700, y: 330, w: 520, h: 60 },
      text: "Load returns 500 here",
      author: "jan",
    },
    { id: "d4", fromMs: 0, toMs: end, shape: "spotlight", rect: { x: 1300, y: 560, w: 460, h: 260 }, author: agent },
    { id: "d5", fromMs: 0, toMs: end, shape: "blur", rect: { x: 300, y: 50, w: 360, h: 80 }, author: agent },
  ];
}

/** Element boxes in the sample video (video px), by selector. Unknown selectors get a box around the point. */
const DEMO_BOXES: Record<string, { x: number; y: number; w: number; h: number }> = {
  "#load": { x: 8, y: 80, w: 46, h: 21 },
  "#email": { x: 57, y: 80, w: 153, h: 21 },
  "#pw": { x: 215, y: 80, w: 152, h: 21 },
  "#crash": { x: 372, y: 80, w: 50, h: 21 },
};

/**
 * Adds what a 1.3.0 recorder writes, for the cursor (spec 7c): a rect on each click and input, a hover on the
 * "Page 2" link (a move, then a rest), a recorded path from there to Crash, and a scroll right after the Crash
 * click (its flash ends there). The first use (the Load click) enters from far away.
 */
function demoCursor(ex: Recording): RecordingEvent[] {
  const out: RecordingEvent[] = ex.events.map((e) => {
    if (e.type !== "action" || (e.kind !== "click" && e.kind !== "input")) return e;
    const point = e.x !== undefined && e.y !== undefined ? { x: e.x, y: e.y } : undefined;
    const rect = DEMO_BOXES[e.selector] ?? (point ? { x: point.x - 40, y: point.y - 14, w: 80, h: 28 } : undefined);
    return { ...e, rect };
  });
  const move = (t: number, x: number, y: number): RecordingEvent => ({ t, type: "action", kind: "move", selector: "", x, y });
  const crash = out.find((e) => e.type === "action" && e.kind === "click" && e.selector === "#crash");
  out.push(move(2200, 448, 92), move(2950, 440, 150), move(3150, 410, 125));
  if (crash) out.push({ t: crash.t + 120, type: "action", kind: "scroll", selector: "window", x: 0, y: 40 });
  return out.sort((a, b) => a.t - b.t);
}

/** A sample WebVTT: one cue per mark, until the next mark (max 4 s). */
function demoCaptions(ex: Recording): string {
  const ts = (ms: number) => new Date(ms).toISOString().slice(11, 23);
  const marks = [...ex.marks].sort((a, b) => a.atMs - b.atMs);
  const cues = marks.map((m, i) => {
    const end = Math.min(m.atMs + 4000, marks[i + 1]?.atMs ?? Infinity);
    return `${ts(m.atMs)} --> ${ts(end)}\n${m.narration || m.label}`;
  });
  if (!cues.length) cues.push(`00:00:00.000 --> 00:00:04.000\nThis is a sample caption.`);
  return `WEBVTT\n\n${cues.join("\n\n")}\n`;
}

async function load(): Promise<{ recording: Recording; video?: string; captions?: string }> {
  const recording = (await (await fetch("/__lookhere/recording.json")).json()) as Recording;
  let video: string | undefined = "/__lookhere/video.mp4";
  if (!(await fetch(video, { method: "HEAD" })).ok) video = undefined;
  if (demo.has("annotations")) recording.annotations = [...recording.annotations, ...demoAnnotations(recording)];
  if (demo.has("cursor")) recording.events = demoCursor(recording);
  if (demo.has("bodies")) {
    for (const e of recording.events) {
      if (e.type !== "network" || (e.status ?? 0) < 400 || e.resourceType !== "Fetch") continue;
      delete e.bodyNote;
      e.resBody = JSON.stringify({
        error: { code: e.status, message: "Database timeout", retryable: true },
        requestId: "req_8f2a91",
        trace: [{ service: "api", ms: 1203 }, { service: "db", ms: 30000 }],
      });
      if (e.method === "POST") e.reqBody = JSON.stringify({ email: "jane@example.com", password: "[redacted]" });
    }
  }
  if (demo.has("novideo")) {
    video = undefined;
    recording.manifest.durationMs = 0;
  }
  const captions = demo.has("captions")
    ? URL.createObjectURL(new Blob([demoCaptions(recording)], { type: "text/vtt" }))
    : undefined;
  return { recording, video, captions };
}

const theme = params.get("theme");

void load().then(({ recording, video, captions }) =>
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <LookHerePlayer
        recording={recording}
        media={{ video, captions }}
        theme={theme === "light" || theme === "dark" ? theme : undefined}
        copyForAgent={<CopyMenu recording={recording} />}
      />
    </StrictMode>,
  ),
);
