import type { Recording, RecordingEvent, Manifest } from "@lookhere/format/browser";
import type { PanelView } from "../src/LookHerePlayer";

export function makeRecording(events: RecordingEvent[], sanitizer?: Manifest["sanitizer"]): Recording {
  return {
    manifest: {
      version: "1.0.0",
      id: "ex_test",
      title: "Save fails with 500",
      createdAt: "2026-12-03T00:00:00.000Z",
      durationMs: 10_000,
      author: { kind: "agent", name: "Claude" },
      env: { url: "http://x.test/", browser: "Chrome/158", os: "darwin", viewport: { width: 1920, height: 1080 } },
      links: { jira: [] },
      sanitizer: sanitizer ?? { headers: 0, params: 0, bodyKeys: 0, inputs: 0 },
      files: { video: "video.mp4" },
    },
    events,
    marks: [],
    annotations: [],
    comments: [],
  };
}

export function net(t: number, over: Partial<Extract<RecordingEvent, { type: "network" }>> = {}): RecordingEvent {
  return {
    t,
    type: "network",
    id: `r${t}`,
    method: "GET",
    url: `http://x.test/api/item/${t}`,
    status: 200,
    resourceType: "Fetch",
    mimeType: "application/json",
    durationMs: 12,
    reqHeaders: { accept: "application/json" },
    resHeaders: { "content-type": "application/json" },
    ...over,
  };
}

export function view(t = 0, seek: (ms: number) => void = () => {}): PanelView {
  return { t, playing: false, duration: 10_000, seek };
}
