import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { recordingsDir } from "@lookhere/format";
import type { Command } from "commander";
import { clock, print } from "../errors.js";

export type ListItem = { id: string; title: string; createdAt: string; durationMs: number; incomplete: boolean; dir: string };

/** Recordings in `<home>/recordings`, newest first. Reads only the manifests. */
export function listRecordings(home: string): ListItem[] {
  const root = recordingsDir(home);
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return [];
  }
  const items: ListItem[] = [];
  for (const name of names) {
    const dir = join(root, name);
    try {
      const m = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Partial<ListItem>;
      items.push({
        id: m.id ?? name,
        title: m.title ?? "",
        createdAt: m.createdAt ?? "",
        durationMs: m.durationMs ?? 0,
        incomplete: m.incomplete ?? false,
        dir,
      });
    } catch {
      // Not a recording folder.
    }
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export function listCommand(program: Command, home: () => string): void {
  program
    .command("list")
    .description("List recordings, newest first")
    .option("--json", "Print JSON")
    .action((o: { json?: boolean }) => {
      const items = listRecordings(home());
      const text = items.length
        ? items
            .map((i) => `${i.id}  ${i.createdAt.slice(0, 16).replace("T", " ")}  ${clock(i.durationMs)}  ${i.title}${i.incomplete ? "  (incomplete)" : ""}`)
            .join("\n")
        : "No recordings yet.";
      print(o.json, items, text);
    });
}
