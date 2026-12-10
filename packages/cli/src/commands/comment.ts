import type { Command } from "commander";
import { addComment } from "../core/write.js";
import { CliError, EXIT, clock, print } from "../errors.js";
import { OLD_RECORDING_FLAG, parseAt, recordingOf } from "./mark.js";

type CommentOpts = { recording?: string; exhibit?: string; at?: string; author?: string; json?: boolean };

export function commentCommand(program: Command, home: () => string): void {
  program
    .command("comment")
    .description("Add a comment to a recording")
    .argument("<body>", "Comment text")
    .option("--recording <id>", "Recording id or folder (required)")
    .addOption(OLD_RECORDING_FLAG())
    .option("--at <ms>", "Time on the video (ms)")
    .option("--author <name>", "Author (default: $LOOKHERE_AUTHOR or Claude)")
    .option("--json", "Print JSON")
    .action(async (body: string, o: CommentOpts) => {
      const recording = recordingOf(o);
      if (recording === undefined) throw new CliError(EXIT.usage, "error: required option '--recording <id>' not specified");
      const atMs = parseAt(o.at);
      const c = await addComment(home(), recording, {
        body,
        ...(atMs !== undefined ? { atMs } : {}),
        ...(o.author !== undefined ? { author: o.author } : {}),
      });
      print(o.json, c, `Comment ${c.id}${c.atMs !== undefined ? ` at ${clock(c.atMs)}` : ""} by ${c.author}`);
    });
}
