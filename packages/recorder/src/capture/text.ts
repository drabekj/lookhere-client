import type { Sanitizer } from "../sanitize.js";

const URL_IN_TEXT = /\bhttps?:\/\/[^\s"'<>()`]+/g;

/** Runs every absolute URL inside free text (console text, stack traces) through `s.url`. */
export function sanitizeUrlsInText(text: string, s: Sanitizer): string {
  return text.replace(URL_IN_TEXT, (u) => s.url(u));
}
