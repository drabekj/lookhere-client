// Intro text of a recording. Browser-safe (used by the CLI narrate and the player intro card).
import type { RecordingKind, Manifest } from "./schema.js";

/** The label of each kind, also the prefix of the intro text. */
export const KIND_LABELS: Record<RecordingKind, string> = { bug: "Bug report", feature: "Feature idea", demo: "Demo" };

/** How long the intro card shows when there is no narration (narrate sets the real length). */
export const INTRO_DEFAULT_MS = 3500;

/** A kind prefix at the start, any case: "bug report: ", "Demo:". */
const PREFIX = /^(bug report|feature idea|demo):\s*/i;

/** `manifest.kind`, default `bug`. */
export function kindOf(m: Pick<Manifest, "kind">): RecordingKind {
  return m.kind ?? "bug";
}

/** The intro from kind + title: "Bug report: Save fails." (no second period when the title ends with one). */
export function defaultIntroText(kind: RecordingKind, title: string): string {
  const t = title.trim();
  return `${KIND_LABELS[kind]}: ${t}${/[.!?]$/.test(t) ? "" : "."}`;
}

/** `manifest.intro.text`, else the text from kind + title. */
export function introText(m: Pick<Manifest, "intro" | "kind" | "title">): string {
  const text = m.intro?.text.trim();
  return text ? text : defaultIntroText(kindOf(m), m.title);
}

/** The intro text without a kind prefix: "Bug report: Save fails." -> "Save fails.". */
export function introBody(text: string): string {
  return text.replace(PREFIX, "");
}

/** The kind named by the prefix of the text, if it has one: "Feature idea: x" -> `feature`. */
export function introKind(text: string): RecordingKind | undefined {
  const label = PREFIX.exec(text)?.[1]?.toLowerCase();
  return (Object.keys(KIND_LABELS) as RecordingKind[]).find((k) => KIND_LABELS[k].toLowerCase() === label);
}
