import { existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { envVar } from "@lookhere/format";

/**
 * Narrate changes many files that must match (video, events, marks, manifest with the holds).
 * It writes all new files as `<name>.next` first, then this journal (the list of renames), then
 * does the renames. A crash before the journal leaves only `.next` files (the old state is whole);
 * a crash after it is finished by `recover` on the next run.
 */
export const JOURNAL = "narrate.commit.json";
export const NEXT = ".next";

/** One rename in the folder: `[from, to]`, file names only. */
export type Rename = [string, string];

function apply(dir: string, ops: Rename[]): void {
  // Test hook: stop after this many renames, as a crash would.
  const crashAfter = Number(envVar("TEST_CRASH_AFTER") ?? NaN);
  let done = 0;
  for (const [from, to] of ops) {
    // A rename done before a crash has no `from` any more: skip it, so a second pass is safe.
    if (!existsSync(join(dir, from))) continue;
    renameSync(join(dir, from), join(dir, to));
    if (++done === crashAfter) process.exit(70);
  }
  rmSync(join(dir, JOURNAL), { force: true });
}

/** Writes the journal, then does the renames. */
export function commit(dir: string, ops: Rename[]): void {
  writeFileSync(join(dir, `${JOURNAL}.tmp`), JSON.stringify(ops));
  renameSync(join(dir, `${JOURNAL}.tmp`), join(dir, JOURNAL));
  apply(dir, ops);
}

/** Finishes a narrate that stopped part way (true when there was one); removes `.next` files of a run that stopped before its journal. */
export function recover(dir: string): boolean {
  const journal = join(dir, JOURNAL);
  const had = existsSync(journal);
  if (had) apply(dir, JSON.parse(readFileSync(journal, "utf8")) as Rename[]);
  for (const f of readdirSync(dir)) if (f.endsWith(NEXT) || f === `${JOURNAL}.tmp`) rmSync(join(dir, f), { force: true });
  return had;
}
