import type { Command } from "commander";
import { setIntro } from "../core/write.js";
import { print } from "../errors.js";

type IntroOpts = { kind?: string; json?: boolean };

export function introCommand(program: Command, home: () => string): void {
  program
    .command("intro")
    .description("Set the intro text and kind of a finished recording (spoken by lookhere narrate)")
    .argument("<id>", "Recording id or folder")
    .argument("[text]", 'Intro text (default: from kind + title, e.g. "Bug report: <title>.")')
    .option("--kind <kind>", "bug, feature or demo")
    .option("--json", "Print JSON")
    .action(async (recording: string, text: string | undefined, o: IntroOpts) => {
      const r = await setIntro(home(), recording, { ...(text !== undefined && { text }), ...(o.kind !== undefined && { kind: o.kind }) });
      if (r.narrated) process.stderr.write("Run lookhere narrate again to speak the new intro.\n");
      print(o.json, { kind: r.kind, intro: r.intro }, `Intro (${r.kind}): ${r.intro.text}`);
    });
}
