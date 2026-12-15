import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Command } from "commander";
import {
  DEFAULT_LIMIT,
  checkConsole,
  checkFrames,
  checkNetwork,
  int,
  parseTimes,
  readActions,
  readAnnotations,
  readConsole,
  readMarks,
  readNetwork,
  readSummary,
  type Out,
} from "../core/read.js";
import { print } from "../errors.js";
import { readFrames } from "../frames.js";
import { loadSource } from "../source.js";

type Json = { json?: boolean };

const show = (o: Json, r: Out) => print(o.json, r.json, r.text);

export function readCommand(program: Command): void {
  const read = program.command("read").description("Read a recording (an id, a folder, a .lookhere.html file or a share URL)");

  read
    .command("summary <src>")
    .description("Title, URL, duration, counts, the first errors and the marks")
    .option("--json", "Print JSON")
    .action(async (src: string, o: Json) => {
      const { recording } = await loadSource(src);
      show(o, readSummary(recording));
    });

  read
    .command("console <src>")
    .description("Console messages and uncaught exceptions")
    .option("--level <levels>", "Only these levels, e.g. error,warn")
    .option("--after <ms>", "Only from this time (ms)")
    .option("--limit <n>", "At most n items", String(DEFAULT_LIMIT))
    .option("--json", "Print JSON")
    .action(async (src: string, o: Json & { level?: string; after?: string; limit: string }) => {
      checkConsole({ level: o.level });
      const f = { level: o.level, after: int("--after", o.after, 0), limit: int("--limit", o.limit, DEFAULT_LIMIT) };
      const { recording } = await loadSource(src);
      show(o, readConsole(recording, f));
    });

  read
    .command("network <src>")
    .description("Network requests")
    .option("--status <codes>", "Only these statuses, e.g. 4xx,5xx or 404 (4xx/5xx also list 2xx with an error in the body)")
    .option("--failed", "Only requests that failed (no response)")
    .option("--host <host>", "Only this host (and its subdomains)")
    .option("--method <method>", "Only this method, e.g. POST")
    .option("--bodies", "Show request and response bodies")
    .option("--limit <n>", "At most n items", String(DEFAULT_LIMIT))
    .option("--json", "Print JSON")
    .action(
      async (
        src: string,
        o: Json & { status?: string; failed?: boolean; host?: string; method?: string; bodies?: boolean; limit: string },
      ) => {
        const { status, failed, host, method, bodies } = o;
        checkNetwork({ status, failed });
        const f = { status, failed, host, method, bodies, limit: int("--limit", o.limit, DEFAULT_LIMIT) };
        const { recording } = await loadSource(src);
        show(o, readNetwork(recording, f));
      },
    );

  read
    .command("actions <src>")
    .description("Clicks, inputs, key presses and scrolls")
    .option("--json", "Print JSON")
    .action(async (src: string, o: Json) => {
      const { recording } = await loadSource(src);
      show(o, readActions(recording));
    });

  read
    .command("marks <src>")
    .description("Marks (chapters)")
    .option("--json", "Print JSON")
    .action(async (src: string, o: Json) => {
      const { recording } = await loadSource(src);
      show(o, readMarks(recording));
    });

  read
    .command("annotations <src>")
    .description("Annotations (boxes, arrows, text) on the video")
    .option("--json", "Print JSON")
    .action(async (src: string, o: Json) => {
      const { recording } = await loadSource(src);
      show(o, readAnnotations(recording));
    });

  read
    .command("frames <src>")
    .description("Save video frames as JPG: a 3x3 overview grid, or frames at given times. Blur is burned in, as in export and upload")
    .option("--overview", "One 3x3 grid of 9 frames with time labels")
    .option("--at <ms>", "Frames at these times (ms), e.g. 1000,4000")
    .option("--raw", "Do not burn in the blur annotations (the frames as recorded)")
    .option("--out <dir>", "Folder for the JPG files (default: a new temp folder)")
    .option("--json", "Print JSON")
    .action(async (src: string, o: Json & { overview?: boolean; at?: string; raw?: boolean; out?: string }) => {
      checkFrames({ overview: o.overview, at: o.at === undefined ? undefined : [] });
      const f = { overview: o.overview, at: o.at !== undefined ? parseTimes(o.at) : undefined, raw: o.raw };
      const { recording, videoPath } = await loadSource(src, { video: true });
      const out = o.out ? resolve(o.out) : mkdtempSync(join(tmpdir(), "lookhere-frames-"));
      mkdirSync(out, { recursive: true });
      show(o, await readFrames(recording, videoPath, f, out));
    });
}
