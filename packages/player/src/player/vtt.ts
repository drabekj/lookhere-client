export type Cue = { startMs: number; endMs: number; text: string };

const TIME = /^(?:(\d+):)?(\d{1,2}):(\d{2})\.(\d{3})$/;

function toMs(s: string): number | null {
  const m = TIME.exec(s.trim());
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]);
}

/**
 * Reads the cues of a WebVTT file. Cue ids, NOTE / STYLE / REGION blocks and cue settings are
 * skipped. Text lines of one cue join with "\n". Bad blocks are skipped, not thrown.
 */
export function parseVtt(text: string): Cue[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  if (!lines[0]?.startsWith("WEBVTT")) return [];
  const cues: Cue[] = [];
  const blocks: string[][] = [];
  let block: string[] = [];
  for (const line of lines.slice(1)) {
    if (line.trim() === "") {
      if (block.length) blocks.push(block);
      block = [];
    } else block.push(line);
  }
  if (block.length) blocks.push(block);

  for (const b of blocks) {
    const at = b.findIndex((l) => l.includes("-->"));
    if (at < 0 || at > 1) continue;
    const [from, rest = ""] = b[at]!.split("-->");
    const startMs = toMs(from!);
    const endMs = toMs(rest.trim().split(/\s+/)[0] ?? "");
    if (startMs === null || endMs === null) continue;
    cues.push({ startMs, endMs, text: b.slice(at + 1).join("\n") });
  }
  return cues;
}

/**
 * The cue that shows at `t` (start inclusive, end exclusive). `t` is rounded to whole ms:
 * a seek to 1.019 s can read back as 1.018999 s.
 */
export function cueAt(cues: Cue[], t: number): Cue | undefined {
  const ms = Math.round(t);
  return cues.find((c) => c.startMs <= ms && ms < c.endMs);
}
