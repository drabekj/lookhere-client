import { describe, expect, it } from "vitest";
import { cueAt, parseVtt } from "../src/player/vtt";

const VTT = `WEBVTT

NOTE made by lookhere narrate

m1
00:00:01.000 --> 00:00:03.500
Open the queue settings.

m2
00:00:04.000 --> 00:01:02.250 align:center
Toggle required,
then save.
`;

describe("parseVtt", () => {
  it("reads 2 cues with ids, notes, settings and multi-line text", () => {
    expect(parseVtt(VTT)).toEqual([
      { startMs: 1000, endMs: 3500, text: "Open the queue settings." },
      { startMs: 4000, endMs: 62_250, text: "Toggle required,\nthen save." },
    ]);
  });

  it("reads MM:SS.mmm times and CRLF line ends", () => {
    expect(parseVtt("WEBVTT\r\n\r\n00:02.500 --> 00:03.000\r\nHi\r\n")).toEqual([
      { startMs: 2500, endMs: 3000, text: "Hi" },
    ]);
  });

  it("returns no cues for empty or bad text", () => {
    expect(parseVtt("")).toEqual([]);
    expect(parseVtt("not a vtt")).toEqual([]);
  });
});

describe("cueAt", () => {
  const cues = parseVtt(VTT);
  it("finds the cue at t (start inclusive, end exclusive)", () => {
    expect(cueAt(cues, 999)).toBeUndefined();
    expect(cueAt(cues, 1000)?.text).toBe("Open the queue settings.");
    expect(cueAt(cues, 3500)).toBeUndefined();
    expect(cueAt(cues, 5000)?.text).toContain("Toggle required");
  });

  it("a video time a hair before the cue start (float seek) still shows the cue", () => {
    expect(cueAt(cues, 1.018999 * 1000 - 19)?.text).toBe("Open the queue settings.");
  });
});
