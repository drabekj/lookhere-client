import type { Command } from "commander";
import { addSkip } from "../core/write.js";
import { clock, print } from "../errors.js";
import { parseTime } from "./mark.js";

type SkipOpts = { from: string; to: string; reason?: string; author?: string; json?: boolean };

export function skipCommand(program: Command, home: () => string): void {
  program
    .command("skip")
    .description("Mark a dull part: the player plays it fast (never cut)")
    .argument("<id>", "Recording id or folder")
    .requiredOption("--from <time>", "Start, ms or m:ss")
    .requiredOption("--to <time>", "End, ms or m:ss")
    .option("--reason <text>", "Why it is dull, e.g. loading")
    .option("--author <name>", "Author (default: $LOOKHERE_AUTHOR or Claude)")
    .option("--json", "Print JSON")
    .action(async (recording: string, o: SkipOpts) => {
      const k = await addSkip(home(), recording, {
        fromMs: parseTime("--from", o.from),
        toMs: parseTime("--to", o.to),
        ...(o.reason !== undefined ? { reason: o.reason } : {}),
        ...(o.author !== undefined ? { author: o.author } : {}),
      });
      print(o.json, k, `Skip ${k.id} ${clock(k.fromMs)}-${clock(k.toMs)} (plays fast)${k.reason ? `: ${k.reason}` : ""}`);
    });
}
