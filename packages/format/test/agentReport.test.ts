import { describe, expect, it } from "vitest";
import { agentReport, type Recording } from "../src/browser.js";

const base: Recording = {
  manifest: {
    version: "1.6.0",
    id: "ex_1",
    title: "Save fails",
    createdAt: "2026-12-04T10:00:00.000Z",
    durationMs: 10_000,
    author: { kind: "agent", name: "Claude" },
    kind: "bug",
    intro: { text: "Bug: Save shows an error.", durMs: 3000 },
    env: { url: "https://x.test/app", browser: "Chrome 140", os: "darwin", locale: "de-DE", timezone: "Europe/Berlin", viewport: { width: 800, height: 600 } },
    links: { jira: [] },
    sanitizer: { headers: 0, params: 0, bodyKeys: 0, inputs: 0 },
    files: { video: "video.mp4" },
  },
  events: [
    { t: 1000, type: "action", kind: "click", selector: "#save", text: "Save" },
    { t: 1200, type: "console", level: "warn", text: "Deprecated API" },
    { t: 1300, type: "console", level: "log", text: "just a log" },
    {
      t: 1500,
      type: "network",
      id: "1",
      method: "POST",
      url: "https://x.test/api/save",
      status: 500,
      resourceType: "fetch",
      durationMs: 40,
      reqHeaders: {},
      resHeaders: {},
      resBody: `{"error":"db down"}${"x".repeat(2000)}`,
    },
    { t: 1600, type: "network", id: "2", method: "GET", url: "https://x.test/api/slow", status: 200, resourceType: "fetch", durationMs: 3500, reqHeaders: {}, resHeaders: {} },
    { t: 1700, type: "network", id: "3", method: "GET", url: "https://x.test/api/fast", status: 200, resourceType: "fetch", durationMs: 30, reqHeaders: {}, resHeaders: {} },
    { t: 2000, type: "error", text: "TypeError: x is undefined" },
  ],
  marks: [
    { id: "m1", atMs: 500, label: "Open the form", author: "Claude" },
    { id: "m2", atMs: 2000, label: "Click Save", narration: "Save fails.", expected: "Saved", actual: "Error 500", author: "Claude" },
  ],
  annotations: [{ id: "a1", fromMs: 2000, toMs: 3000, shape: "box", rect: { x: 1, y: 2, w: 3, h: 4 }, text: "here", author: "Claude" }],
  comments: [{ id: "c1", atMs: 2000, body: "Seen on prod too", author: "Ann", createdAt: "2026-12-04T11:00:00.000Z" }],
};

const SHARE = "https://site.test/r/abc";
const opts = {
  shareUrl: SHARE,
  frames: { marks: [`${SHARE}/frames/1.jpg`, `${SHARE}/frames/2.jpg`], error: `${SHARE}/frames/error.jpg` },
  links: { markdown: `${SHARE}.md`, json: `${SHARE}.json`, data: "https://api.test/v1/r/abc", video: `${SHARE}/video.mp4` },
};

describe("agentReport", () => {
  const md = agentReport(base, opts);

  it("starts with the line that says what it is", () => {
    expect(md.split("\n")[0]).toMatch(/^LookHere bug recording\. Everything an agent needs is below\. Frames are JPG links/);
    expect(md).toContain("# Save fails");
  });

  it("has env and intro", () => {
    for (const s of ["URL: https://x.test/app", "Chrome 140", "800x600", "de-DE", "Europe/Berlin", "Bug: Save shows an error."]) expect(md).toContain(s);
  });

  it("numbers the steps with time, narration, expected/actual and the frame link", () => {
    expect(md).toContain("1. [0:00 m1] Open the form");
    expect(md).toContain("2. [0:02 m2] Click Save - Save fails. (expected: Saved; actual: Error 500)");
    expect(md).toContain(`Frame: ${SHARE}/frames/2.jpg`);
  });

  it("lists errors and warnings, not logs", () => {
    expect(md).toContain("warn: Deprecated API");
    expect(md).toContain("exception: TypeError: x is undefined");
    expect(md).not.toContain("just a log");
    expect(md).toContain(`Error frame: ${SHARE}/frames/error.jpg`);
  });

  it("lists failed and slow requests with a short body excerpt", () => {
    expect(md).toContain("POST https://x.test/api/save → 500");
    expect(md).toContain('{"error":"db down"}');
    expect(md).toContain("GET https://x.test/api/slow → 200");
    expect(md).not.toContain("api/fast");
    expect(md).not.toContain("x".repeat(600));
  });

  it("has comments, annotations and the links", () => {
    expect(md).toContain("Ann: Seen on prod too");
    expect(md).toContain('box "here"');
    for (const u of [opts.links.json, opts.links.data, opts.links.video, opts.links.markdown, SHARE]) expect(md).toContain(u);
  });

  it("without frames: no frame lines", () => {
    const plain = agentReport(base, { ...opts, frames: undefined });
    expect(plain).not.toContain("Frame:");
    expect(plain).not.toContain("frames/");
  });

  it("stays small for a big recording (caps)", () => {
    const many: Recording = {
      ...base,
      events: Array.from({ length: 500 }, (_, i) => ({ t: i, type: "console" as const, level: "error" as const, text: `boom ${i} ${"y".repeat(100)}` })),
      marks: Array.from({ length: 100 }, (_, i) => ({ id: `m${i}`, atMs: i, label: `step ${i}`, author: "a" })),
    };
    const big = agentReport(many, { shareUrl: SHARE, links: {} });
    expect(big.length).toBeLessThan(12_000);
    expect(big).toMatch(/more/);
  });

  it("normal recording is 1-5 KB", () => {
    expect(md.length).toBeGreaterThan(1000);
    expect(md.length).toBeLessThan(5000);
  });
});

it("lists the user actions, without mouse moves", () => {
  const ex: Recording = {
    ...base,
    events: [...base.events, { t: 1500, type: "action", kind: "move", selector: "#x" } as Recording["events"][number]],
  };
  const md = agentReport(ex, { shareUrl: "https://x.test/r/a", links: {} });
  expect(md).toMatch(/## Actions \(1\)/);
  expect(md).toContain("click");
  expect(md).not.toContain(" move ");
});
