import { lookhereHome } from "@lookhere/format";
import { Command, CommanderError } from "commander";
import pkg from "../package.json" with { type: "json" };
import { annotateCommand } from "./commands/annotate.js";
import { browserCommand } from "./commands/browser.js";
import { cloudCommands } from "./commands/cloud.js";
import { commentCommand } from "./commands/comment.js";
import { exportCommand } from "./commands/export.js";
import { hideCommand } from "./commands/hide.js";
import { introCommand } from "./commands/intro.js";
import { listCommand } from "./commands/list.js";
import { markCommand } from "./commands/mark.js";
import { narrateCommand } from "./commands/narrate.js";
import { mcpCommand } from "./commands/mcp.js";
import { readCommand } from "./commands/read.js";
import { recordCommand } from "./commands/record.js";
import { skipCommand } from "./commands/skip.js";
import { CliError, EXIT } from "./errors.js";

const program = new Command("lookhere")
  .description("Record bug repros from Chrome: video, console, network, actions, marks")
  .version(pkg.version)
  .enablePositionalOptions()
  .exitOverride()
  .configureOutput({ outputError: (str, write) => write(str.replace(/^error: /, "")) });

const home = () => lookhereHome();
recordCommand(program, home);
markCommand(program, home);
narrateCommand(program, home);
annotateCommand(program, home);
commentCommand(program, home);
skipCommand(program, home);
introCommand(program, home);
listCommand(program, home);
readCommand(program);
exportCommand(program);
browserCommand(program);
mcpCommand(program, home);
cloudCommands(program, home);
hideCommand(program, home);

try {
  await program.parseAsync(process.argv);
} catch (err) {
  if (err instanceof CommanderError) {
    // Help and --version exit 0; usage errors (already printed) exit 1.
    process.exitCode = err.exitCode === 0 ? EXIT.ok : EXIT.usage;
  } else {
    process.stderr.write(`${err instanceof Error ? err.message.split("\n")[0] : String(err)}\n`);
    process.exitCode = err instanceof CliError ? err.exitCode : EXIT.usage;
  }
}
