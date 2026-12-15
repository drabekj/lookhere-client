import { collectIdentity, configFile, identityHidingOn, readConfig, writeConfig } from "@lookhere/recorder";
import type { Command } from "commander";
import { CliError, EXIT, print } from "../errors.js";

/** Config errors (bad JSON) become usage errors. */
function config(home: string) {
  try {
    return readConfig(home);
  } catch (err) {
    throw new CliError(EXIT.usage, (err as Error).message);
  }
}

/** `lookhere hide list|add|remove|off|on`: the name and email values that recordings hide. */
export function hideCommand(program: Command, home: () => string): void {
  const hide = program
    .command("hide")
    .description("Your name and email: recordings replace them with [name] / [email] (default on)");

  hide
    .command("list")
    .description("Show the values to hide and where each comes from")
    .option("--json", "Print JSON")
    .action((o: { json?: boolean }) => {
      const h = home();
      config(h);
      const on = identityHidingOn(h);
      const values = collectIdentity(h);
      const text = [
        `Hiding is ${on ? "on" : "off"} (${configFile(h)}).`,
        ...(values.length ? values.map((v) => `  ${v.value}  (${v.source})`) : ["  (no values found)"]),
      ].join("\n");
      print(o.json, { on, values }, text);
    });

  hide
    .command("add <value>")
    .description('Also hide this value, e.g. "Jane Doe" or jane@example.com (saved in config.json "hide")')
    .action((value: string) => {
      const v = value.trim();
      if (!v) throw new CliError(EXIT.usage, "Give a value to hide.");
      const h = home();
      const c = config(h);
      const list = c.hide ?? [];
      if (!list.some((x) => x.toLowerCase() === v.toLowerCase())) writeConfig({ ...c, hide: [...list, v] }, h);
      print(false, null, `Hiding "${v}".`);
    });

  hide
    .command("remove <value>")
    .description("Remove a value that hide add saved")
    .action((value: string) => {
      const h = home();
      const c = config(h);
      const list = c.hide ?? [];
      const next = list.filter((x) => x.toLowerCase() !== value.trim().toLowerCase());
      if (next.length === list.length) throw new CliError(EXIT.notFound, `"${value}" is not in the hide list.`);
      writeConfig({ ...c, hide: next }, h);
      print(false, null, `Removed "${value}".`);
    });

  for (const [name, on] of [["off", false], ["on", true]] as const) {
    hide
      .command(name)
      .description(on ? "Hide your name and email again (default)" : "Stop hiding your name and email in new recordings")
      .action(() => {
        const h = home();
        writeConfig({ ...config(h), hideIdentity: on }, h);
        print(false, null, `Hiding is ${name}.`);
      });
  }
}
