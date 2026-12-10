import { annotationLine, type Annotation } from "@lookhere/format";
import type { Command } from "commander";
import { addAnnotation } from "../core/write.js";
import { CliError, EXIT, print } from "../errors.js";
import { OLD_RECORDING_FLAG, parseAt, recordingOf } from "./mark.js";

type AnnotateOpts = {
  rect?: string;
  selector?: string;
  shape: string;
  for: string;
  text?: string;
  color?: string;
  at?: string;
  session?: string;
  recording?: string;
  exhibit?: string;
  json?: boolean;
};

/** `--for`: `1500`, `1500ms`, `3s`, `2.5s` -> whole ms above 0. */
export function parseFor(v: string): number {
  const t = v.trim();
  const ms = /^\d+(ms)?$/.test(t) ? parseInt(t, 10) : NaN;
  const s = /^(\d+)(?:\.(\d{1,3}))?s$/.exec(t);
  const total = s ? Number(s[1]) * 1000 + Number((s[2] ?? "").padEnd(3, "0")) : ms;
  if (!(total > 0)) throw new CliError(EXIT.usage, `--for takes a time like 3s, 2.5s or 1500ms, not "${v}".`);
  return total;
}

/** `--rect x,y,w,h` in video px; w and h above 0. */
export function parseRect(v: string): { x: number; y: number; w: number; h: number } {
  const n = v.split(",").map((s) => (s.trim() === "" ? NaN : Number(s)));
  if (n.length !== 4 || !n.every(Number.isFinite) || n[2]! <= 0 || n[3]! <= 0) {
    throw new CliError(EXIT.usage, `--rect takes x,y,w,h in video px (w and h above 0), not "${v}".`);
  }
  const [x, y, w, h] = n as [number, number, number, number];
  return { x, y, w, h };
}

export function annotateCommand(program: Command, home: () => string): void {
  program
    .command("annotate")
    .description("Draw a box, arrow, text, blur or spotlight on the video (live, or on a finished recording with --recording)")
    .option("--rect <x,y,w,h>", "Area in video px")
    .option("--selector <css>", "Element on the page (running recording only)")
    .option("--shape <shape>", "box, arrow, text, blur or spotlight", "box")
    .option("--for <time>", "How long it shows, e.g. 3s or 1500ms", "3s")
    .option("--text <t>", "Text to show")
    .option("--color <c>", "Color, e.g. #ff0000")
    .option("--at <ms>", "Start, ms from the recording start (default: now)")
    .option("--session <s>", "Session id (default: $LOOKHERE_SESSION or the only running one)")
    .option("--recording <id>", "Write to this recording (needs --at and --rect when it is finished)")
    .addOption(OLD_RECORDING_FLAG())
    .option("--json", "Print JSON")
    .action(async (o: AnnotateOpts) => {
      const atMs = parseAt(o.at);
      const a = await addAnnotation(
        home(),
        { recording: recordingOf(o), session: o.session },
        {
          shape: o.shape as Annotation["shape"],
          forMs: parseFor(o.for),
          ...(atMs !== undefined ? { atMs } : {}),
          ...(o.rect !== undefined ? { rect: parseRect(o.rect) } : {}),
          ...(o.selector !== undefined ? { selector: o.selector } : {}),
          ...(o.text !== undefined ? { text: o.text } : {}),
          ...(o.color !== undefined ? { color: o.color } : {}),
        },
      );
      print(o.json, a, `Annotation ${annotationLine(a)}`);
    });
}
