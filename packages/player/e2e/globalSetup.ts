// Exports the CLI sample (and two variants) with the built CLI into a temp folder.
// The CLI build also builds the single-file player when it is out of date.
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../../cli", import.meta.url));
export const SAMPLE = join(cli, "test/sample");

/** Title and console text that try to break out of the data slot. */
export const NASTY_TITLE = "Bug </script><script>window.__pwned=1</script> <!-- x";
export const NASTY_TEXT = "</script><b>x</b> <!--<script>";

/** The scroll gesture added to the sounds variant (schema 1.4.0 fields). */
export const SCROLL = { t: 1800, type: "action", kind: "scroll", selector: "html", x: 0, y: 300, fromX: 0, fromY: 0, durMs: 240, ticks: [0, 120, 240] };

/** A URL typed in the address bar (1.4.1 `startT` = submit), between the first click and the scroll. */
export const TYPED_NAV = { t: 1650, type: "navigation", kind: "load", url: "http://127.0.0.1:4173/page2", cause: "typed", startT: 1400 };

function exportTo(src: string, out: string): void {
  execFileSync(process.execPath, [join(cli, "dist/main.js"), "export", src, "--out", out], { stdio: "pipe" });
}

export default function setup(): () => void {
  execFileSync(process.execPath, ["build.mjs"], { cwd: cli, stdio: "inherit" });
  const dir = mkdtempSync(join(tmpdir(), "lookhere-e2e-"));
  exportTo(SAMPLE, join(dir, "sample.lookhere.html"));

  const nasty = join(dir, "nasty");
  cpSync(SAMPLE, nasty, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(nasty, "manifest.json"), "utf8")) as { title: string };
  manifest.title = NASTY_TITLE;
  writeFileSync(join(nasty, "manifest.json"), JSON.stringify(manifest));
  const line = JSON.stringify({ t: 5, type: "console", level: "error", text: NASTY_TEXT });
  writeFileSync(join(nasty, "events.jsonl"), `${line}\n${readFileSync(join(nasty, "events.jsonl"), "utf8")}`);
  exportTo(nasty, join(dir, "nasty.lookhere.html"));

  const novideo = join(dir, "novideo");
  cpSync(SAMPLE, novideo, { recursive: true });
  rmSync(join(novideo, "video.mp4"));
  exportTo(novideo, join(dir, "novideo.lookhere.html"));

  // Action sounds: a 1.4.0 scroll gesture and a 1.4.1 typed navigation between the two clicks.
  const sounds = join(dir, "sounds");
  cpSync(SAMPLE, sounds, { recursive: true });
  const m = JSON.parse(readFileSync(join(sounds, "manifest.json"), "utf8")) as { version: string };
  m.version = "1.4.1";
  writeFileSync(join(sounds, "manifest.json"), JSON.stringify(m));
  const lines = readFileSync(join(sounds, "events.jsonl"), "utf8").trim().split("\n");
  lines.push(JSON.stringify(SCROLL), JSON.stringify(TYPED_NAV));
  lines.sort((a, b) => (JSON.parse(a) as { t: number }).t - (JSON.parse(b) as { t: number }).t);
  writeFileSync(join(sounds, "events.jsonl"), `${lines.join("\n")}\n`);
  exportTo(sounds, join(dir, "sounds.lookhere.html"));

  process.env.LOOKHERE_E2E_DIR = dir;
  return () => rmSync(dir, { recursive: true, force: true });
}
