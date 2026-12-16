// Node-free part of identity hiding: the recording person's own name and email.

export const NAME = "[name]";
export const EMAIL = "[email]";

export type IdentityTerm = { text: string; kind: "name" | "email" };

/** Parts shorter than this (letters) are never hidden: too many false hits. */
const MIN_PART = 3;
/**
 * Common words that can be a name part or an email local part, but hit too much normal text
 * (e.g. "info@", "Van", a CI user "runner").
 */
const COMMON = new Set([
  "admin", "administrator", "contact", "dev", "developer", "hello", "info", "mail", "noreply", "root", "runner",
  "support", "team", "test", "user", "ubuntu", "the", "and", "van", "von", "der", "den", "del", "des", "dos", "ben",
  // Months and weekdays: "Jan 16" or "Mon" in a date must stay.
  "jan", "feb", "mar", "march", "apr", "april", "may", "jun", "june", "jul", "july", "aug", "august",
  "sep", "sept", "oct", "nov", "dec", "mon", "tue", "wed", "thu", "fri", "sat", "sun",
]);
/**
 * A first (given) name alone is hidden only from this many letters. Short first names ("Jan",
 * "Ann", "Tom") are also normal words and hit too much text; the full name and the last name
 * are always hidden.
 */
const MIN_GIVEN = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const letters = (s: string) => (s.match(/\p{L}/gu) ?? []).length;
const usable = (s: string) => letters(s) >= MIN_PART && !COMMON.has(s.toLowerCase());
const stripMarks = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
/** JSON `á` escapes for non-ASCII characters (servers can send names this way). */
const jsonEscaped = (s: string) => s.replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * The terms to hide for raw identity values (git name and email, OS full name, cloud email,
 * `hide` entries). An email gives the email and its local part ("jane.doe") and the local part
 * pieces ("jane", "doe"). A name gives the full name, the last name, and the other parts of 5+
 * letters (a short first name alone is too common). A one-word value (a `hide` entry, a nickname)
 * is hidden as is. Each term also
 * comes without accents ("Jose" for "José"), URL-encoded and JSON-escaped.
 */
export function identityTerms(values: readonly string[]): IdentityTerm[] {
  const out = new Map<string, IdentityTerm>();
  const add = (text: string, kind: IdentityTerm["kind"]) => {
    for (const t of new Set([text, stripMarks(text)])) {
      for (const form of new Set([t, encodeURIComponent(t), jsonEscaped(t)])) {
        const key = form.toLowerCase();
        // An email form wins over a name form of the same text.
        if (!out.has(key) || kind === "email") out.set(key, { text: form, kind });
      }
    }
  };
  /** The last part (last name) and a lone part as is; earlier parts (given names) only when long. */
  const addParts = (parts: string[]) => {
    parts.forEach((p, i) => {
      const last = i === parts.length - 1;
      if (usable(p) && (last || letters(p) >= MIN_GIVEN)) add(p, "name");
    });
  };
  for (const raw of values) {
    const v = raw.trim().replace(/\s+/g, " ");
    if (!v) continue;
    if (EMAIL_RE.test(v)) {
      add(v, "email");
      const local = v.slice(0, v.lastIndexOf("@"));
      if (usable(local)) add(local, "name");
      addParts(local.split(/[._+-]+/).filter(Boolean));
      continue;
    }
    if (v.includes(" ") && letters(v) >= MIN_PART) add(v, "name");
    const parts = v.split(/[\s,]+/).filter(Boolean);
    addParts(parts);
    for (const p of parts) if (p.includes("-")) addParts(p.split("-").filter(Boolean));
  }
  return [...out.values()];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Replaces identity terms in text with `[name]` / `[email]`. Case-insensitive, whole words only. */
export class IdentityScrubber {
  private readonly re: RegExp | undefined;
  private readonly kinds = new Map<string, IdentityTerm["kind"]>();
  /** Replacements made so far (the manifest `sanitizer.identity` count). */
  count = 0;

  constructor(readonly terms: readonly IdentityTerm[]) {
    for (const t of terms) this.kinds.set(t.text.toLowerCase(), t.kind);
    // Longest first: "jane.doe@example.com" before "jane", "Jane Doe" before "Doe".
    const sorted = [...terms].sort((a, b) => b.text.length - a.text.length);
    if (sorted.length > 0) {
      this.re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${sorted.map((t) => escapeRe(t.text)).join("|")})(?![\\p{L}\\p{N}])`, "giu");
    }
  }

  get empty(): boolean {
    return this.re === undefined;
  }

  text(s: string): string {
    if (!this.re) return s;
    return s.replace(this.re, (m) => {
      this.count++;
      return this.kinds.get(m.toLowerCase()) === "email" ? EMAIL : NAME;
    });
  }

  /** A copy of a JSON value with every string (and object key) scrubbed. Keys in `keep` stay as they are (top level only). */
  deep<T>(value: T, keep: readonly string[] = []): T {
    if (!this.re) return value;
    return this.walk(value, new Set(keep)) as T;
  }

  /** Each match in the text: what was found, with up to 30 characters on each side. */
  find(s: string): { match: string; context: string }[] {
    if (!this.re) return [];
    return [...s.matchAll(this.re)].map((m) => {
      const from = Math.max(0, m.index - 30);
      const to = Math.min(s.length, m.index + m[0].length + 30);
      return { match: m[0], context: `${from > 0 ? "..." : ""}${s.slice(from, to)}${to < s.length ? "..." : ""}`.replace(/\s+/g, " ") };
    });
  }

  private walk(v: unknown, keep: Set<string> = new Set()): unknown {
    if (typeof v === "string") return this.text(v);
    if (Array.isArray(v)) return v.map((x) => this.walk(x));
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v)) out[keep.has(k) ? k : this.text(k)] = keep.has(k) ? x : this.walk(x);
      return out;
    }
    return v;
  }
}

/** One leftover hit in a recording: where (a path like `events[12].responseBody`) and the text around it. */
export type IdentityHit = { where: string; match: string; context: string };

/**
 * Walks a JSON value and lists identity hits with their paths. Fields named in `skipKeys` are
 * not checked (default `author`: the author name is set on purpose).
 */
export function findIdentity(value: unknown, s: IdentityScrubber, skipKeys: readonly string[] = ["author"], path = ""): IdentityHit[] {
  if (s.empty) return [];
  if (typeof value === "string") return s.find(value).map((h) => ({ where: path || "(text)", ...h }));
  if (Array.isArray(value)) return value.flatMap((x, i) => findIdentity(x, s, skipKeys, `${path}[${i}]`));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, x]) => {
      if (skipKeys.includes(k)) return [];
      const p = path ? `${path}.${k}` : k;
      return [...s.find(k).map((h) => ({ where: `${p} (key)`, ...h })), ...findIdentity(x, s, skipKeys, p)];
    });
  }
  return [];
}
