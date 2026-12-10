import { introBody, introKind, type RecordingKind } from "@lookhere/format";

/** `casual`: a developer reporting on a laptop mic ("Okay, so..."). `plain`: short, clear, neutral. */
export type Style = "casual" | "plain";
export const STYLES: readonly Style[] = ["casual", "plain"];

const LEAD: Record<RecordingKind, string> = {
  bug: "Okay, so, here's a bug.",
  feature: "Okay, so, quick idea.",
  demo: "Okay, so, quick demo.",
};

/**
 * The intro as it is spoken. `plain`: the text as is ("Bug report: Save fails."). `casual`: the
 * kind prefix becomes a casual lead ("Okay, so, here's a bug. Save fails."). A text without a
 * prefix (the agent wrote its own) or that starts with "okay" stays as it is.
 */
export function spokenIntro(text: string, style: Style): string {
  const kind = introKind(text);
  if (style === "plain" || !kind) return text;
  const body = introBody(text).trim();
  if (/^ok(ay)?\b/i.test(body)) return body;
  return body ? `${LEAD[kind]} ${body}` : LEAD[kind];
}
