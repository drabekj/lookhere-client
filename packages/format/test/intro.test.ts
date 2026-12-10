import { describe, expect, it } from "vitest";
import { INTRO_DEFAULT_MS, agentText, introBody, introKind, introText, markLine, summaryLines, type Recording } from "../src/index.js";

describe("introText", () => {
  it("uses manifest.intro.text when set", () => {
    expect(introText({ title: "x", kind: "demo", intro: { text: "Bug report: own text.", durMs: 3500 } })).toBe("Bug report: own text.");
  });
  it("else kind + title, default kind bug", () => {
    expect(introText({ title: "Save fails" })).toBe("Bug report: Save fails.");
    expect(introText({ title: "Dark mode", kind: "feature" })).toBe("Feature idea: Dark mode.");
    expect(introText({ title: "Upload flow", kind: "demo" })).toBe("Demo: Upload flow.");
  });
  it("no double period", () => {
    expect(introText({ title: "Save fails." })).toBe("Bug report: Save fails.");
    expect(introText({ title: "Why 500?" })).toBe("Bug report: Why 500?");
  });
  it("introBody strips the kind prefix, any case", () => {
    expect(introBody("Feature idea: Dark mode.")).toBe("Dark mode.");
    expect(introBody("bug REPORT:Save fails.")).toBe("Save fails.");
    expect(introBody("demo:  Upload")).toBe("Upload");
    expect(introBody("Plain text.")).toBe("Plain text.");
    expect(introBody("Demos: x")).toBe("Demos: x");
  });
  it("introKind reads the kind from the prefix", () => {
    expect(introKind("feature idea: x")).toBe("feature");
    expect(introKind("Bug report: x")).toBe("bug");
    expect(introKind("DEMO: x")).toBe("demo");
    expect(introKind("x")).toBeUndefined();
  });
  it("INTRO_DEFAULT_MS is 3500", () => expect(INTRO_DEFAULT_MS).toBe(3500));
});

const base: Recording = {
  manifest: {
    version: "1.2.0",
    id: "ex_1",
    title: "Save fails",
    createdAt: "2026-12-04T10:00:00.000Z",
    durationMs: 10_000,
    author: { kind: "agent", name: "Claude" },
    env: { url: "https://x.test", browser: "Chrome", os: "darwin", viewport: { width: 800, height: 600 } },
    links: { jira: [] },
    sanitizer: { headers: 0, params: 0, bodyKeys: 0, inputs: 0 },
    files: { video: "video.mp4" },
  },
  events: [],
  marks: [],
  annotations: [],
  comments: [],
};

describe("new 1.2.0 fields in the text forms", () => {
  it("old recordings: no kind, intro or skips lines", () => {
    const lines = summaryLines(base).join("\n");
    expect(lines).not.toMatch(/Kind:|Intro:|Skips:/);
  });

  it("summary shows kind, intro and the skips count", () => {
    const ex: Recording = {
      ...base,
      manifest: { ...base.manifest, kind: "feature", intro: { text: "Feature idea: Save fails.", durMs: 3200 } },
      skips: [
        { id: "s1", fromMs: 1000, toMs: 3000, source: "agent", author: "Claude" },
        { id: "s2", fromMs: 5000, toMs: 7000, source: "auto", reason: "no change on screen", author: "lookhere" },
      ],
    };
    const lines = summaryLines(ex);
    expect(lines).toContain("Kind: feature");
    expect(lines).toContain("Intro: Feature idea: Save fails. (0:00-0:03)");
    expect(lines).toContain("Skips: 2 (1 agent, 1 auto)");
    expect(agentText(ex)).toContain("Skips: 2 (1 agent, 1 auto)");
  });

  it("markLine shows expected, actual and dull", () => {
    expect(markLine({ id: "m1", atMs: 2000, label: "Save", author: "a", expected: "Saved", actual: "500 error", dull: true })).toBe(
      "[0:02 m1] Save (expected: Saved; actual: 500 error) [dull]",
    );
    expect(markLine({ id: "m1", atMs: 2000, label: "Save", narration: "Click.", author: "a", actual: "500" })).toBe(
      "[0:02 m1] Save - Click. (actual: 500)",
    );
  });
});

describe("1.6.0 env fields in the text forms", () => {
  it("old recordings: no Locale or Time zone lines", () => {
    expect(summaryLines(base).join("\n")).not.toMatch(/Locale:|Time zone:/);
  });
  it("summary and agent text show locale and time zone", () => {
    const ex: Recording = { ...base, manifest: { ...base.manifest, env: { ...base.manifest.env, locale: "de-DE", timezone: "Europe/Berlin" } } };
    expect(summaryLines(ex)).toEqual(expect.arrayContaining(["Locale: de-DE", "Time zone: Europe/Berlin"]));
    expect(agentText(ex)).toContain("Locale: de-DE");
    expect(agentText(ex)).toContain("Time zone: Europe/Berlin");
  });
});
