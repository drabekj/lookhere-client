import { Option, type Command } from "commander";
import { addMark } from "../core/write.js";
import { CliError, EXIT, clock, print } from "../errors.js";

type MarkOpts = {
  narration?: string;
  expected?: string;
  actual?: string;
  dull?: boolean;
  session?: string;
  at?: string;
  recording?: string;
  exhibit?: string;
  json?: boolean;
};

/** Hidden `--exhibit <id>`: the old name of `--recording` (before the rename to LookHere). */
export const OLD_RECORDING_FLAG = () => new Option("--exhibit <id>").hideHelp();

/** `--recording`, else the old `--exhibit`. */
export const recordingOf = (o: { recording?: string; exhibit?: string }) => o.recording ?? o.exhibit;

/** `--at <ms>`: a whole number of ms. */
export function parseAt(at: string | undefined): number | undefined {
  if (at === undefined) return undefined;
  if (!/^\d+$/.test(at)) throw new CliError(EXIT.usage, `--at needs a whole number of ms, not "${at}".`);
  return Number(at);
}

/** A time flag: whole ms (`1500`) or `m:ss` / `m:ss.mmm` (`1:05`, `0:02.5`). */
export function parseTime(flag: string, v: string): number {
  const t = v.trim();
  if (/^\d+$/.test(t)) return Number(t);
  const c = /^(\d+):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(t);
  if (!c) throw new CliError(EXIT.usage, `${flag} takes ms or m:ss, like 1500 or 0:03, not "${v}".`);
  return (Number(c[1]) * 60 + Number(c[2])) * 1000 + Number((c[3] ?? "").padEnd(3, "0"));
}

export function markCommand(program: Command, home: () => string): void {
  program
    .command("mark")
    .description("Add a step mark to the running recording (or to a finished recording with --recording)")
    .argument("<label>", "Step label")
    .option("--narration <t>", 'Text to speak for this step. Casual, first person, short: "Okay, so I hit Save. And, uh, nothing."')
    .option("--expected <t>", "What should happen at this step")
    .option("--actual <t>", "What happens at this step")
    .option("--dull", "The part up to the next mark is dull: the player plays it fast")
    .option("--session <s>", "Session id (default: $LOOKHERE_SESSION or the only running one)")
    .option("--at <ms>", "Time from the recording start (default: now)")
    .option("--recording <id>", "Write to this recording (needs --at)")
    .addOption(OLD_RECORDING_FLAG())
    .option("--json", "Print JSON")
    .action(async (label: string, o: MarkOpts) => {
      const atMs = parseAt(o.at);
      const m = {
        label,
        ...(o.narration !== undefined ? { narration: o.narration } : {}),
        ...(o.expected !== undefined ? { expected: o.expected } : {}),
        ...(o.actual !== undefined ? { actual: o.actual } : {}),
        ...(o.dull ? { dull: true } : {}),
        ...(atMs !== undefined ? { atMs } : {}),
      };
      const mark = await addMark(home(), { recording: recordingOf(o), session: o.session }, m);
      print(o.json, mark, `Mark ${mark.id} at ${clock(mark.atMs)}: ${mark.label}`);
    });
}
