// Node-free part of the sanitizer: the lookhere.dev HAR sanitizer tool bundles it.
import type { Manifest } from "@lookhere/format";

export type SanitizeRules = {
  /** Header names, exact (case-insensitive). */
  headers: string[];
  /** JSON keys, query / form / multipart param names, exact after normalizing (see `normalizeKey`). */
  keys: string[];
  /** Regex sources (flag `i`), tested on raw key, header and param names. */
  regexes: string[];
  dropHosts: string[];
  /**
   * Names never redacted, even when a default rule or pattern matches (e.g. Jira issue `key`).
   * `keys` normalize like `keys` above. Token-like names and secret headers are rejected.
   */
  allow?: { headers: string[]; keys: string[] };
};

export const REDACTED = "[redacted]";
const REDACTED_ENC = encodeURIComponent(REDACTED);

/**
 * Header names that match this pattern are always redacted, in addition to `rules.headers`
 * and the token-like key rule. Examples: `X-Auth-Token`, `X-CSRFToken`, `x-api-key`, `X-Amz-Signature`.
 */
const HEADER_PATTERN = /^(x-)?.*(token|api-?key|secret|auth|signature|session)$/i;

/**
 * Token-like words: a normalized key (lower-case, no `-` / `_`) that contains one is redacted.
 * `auth` does not match `author` / `authority` (common, harmless keys; also the HTTP/2
 * `:authority` header), but matches `authorization`, `authToken`, `oauth`.
 * `token` does not match `tokenOwner` (for example a user URL) / `tokenType` (`Bearer`), but a
 * later word still does (`tokenOwnerToken`, `tokenTypeSecret`).
 * Over-redaction (e.g. `passwordPolicy`, `isAuthenticated`) is accepted: G6 prefers safe.
 */
const TOKEN_LIKE = /token(?!owner|type)|secret|passw|apikey|accesskey|privatekey|sessionid|credential|signature|csrf|xsrf|jwt|auth(?!or(?!iz))/;

/** Auth challenge headers: they name a scheme and realm, never a secret. */
const SAFE_HEADERS = new Set(["www-authenticate", "proxy-authenticate"]);
/** `allow.headers` in the rules file cannot un-redact these. */
const ALWAYS_REDACTED_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "set-cookie"]);

export const DEFAULT_RULES: SanitizeRules = {
  headers: ["authorization", "cookie", "set-cookie", "proxy-authorization"],
  // Exact keys (normalized). `key` is a common login / token response (`{"key": "<token>"}`).
  // `pin` is left out on purpose: it is also a map pin or a "pinned" flag. PIN inputs are still
  // masked by the input rule; add "pin" to `keys` in lookhere.sanitize.json if an API needs it.
  keys: ["key", "sid", "code", "session", "otp", "password", "passwd", "secret", "token"],
  regexes: [],
  dropHosts: [],
  allow: { headers: [], keys: [] },
};

const MULTIPART_START = /^--[^\r\n]+\r?\nContent-Disposition:/i;

/** `accessToken`, `access_token` and `access-token` all become `accesstoken`. */
export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[-_]/g, "");
}

/**
 * Allow only names that a broad default catches by accident (e.g. exact `key`), never
 * token-like names or secret headers. Throws on a bad entry.
 */
export function checkAllow(allow: { headers: string[]; keys: string[] }, prefix = ""): void {
  const badKey = allow.keys.find((k) => TOKEN_LIKE.test(normalizeKey(k)));
  if (badKey) throw new Error(`${prefix}"allow.keys" cannot hold token-like ${JSON.stringify(badKey)}`);
  const badHeader = allow.headers.find(
    (h) => ALWAYS_REDACTED_HEADERS.has(h.toLowerCase()) || HEADER_PATTERN.test(h) || TOKEN_LIKE.test(normalizeKey(h)),
  );
  if (badHeader) {
    throw new Error(`${prefix}"allow.headers" cannot hold secret-like ${JSON.stringify(badHeader)} (always redacted)`);
  }
}

export function cloneRules(r: SanitizeRules): SanitizeRules {
  return {
    headers: [...r.headers],
    keys: [...r.keys],
    regexes: [...r.regexes],
    dropHosts: [...r.dropHosts],
    allow: { headers: [...(r.allow?.headers ?? [])], keys: [...(r.allow?.keys ?? [])] },
  };
}

export class Sanitizer {
  private readonly headerNames: Set<string>;
  private readonly keyNames: Set<string>;
  private readonly regexes: RegExp[];
  private readonly allowHeaders: Set<string>;
  private readonly allowKeys: Set<string>;
  private readonly counts: Manifest["sanitizer"] = { headers: 0, params: 0, bodyKeys: 0, inputs: 0 };

  constructor(readonly rules: SanitizeRules) {
    this.headerNames = new Set(rules.headers.map((h) => h.toLowerCase()));
    this.keyNames = new Set(rules.keys.map(normalizeKey));
    this.regexes = (rules.regexes ?? []).map((r) => new RegExp(r, "i"));
    if (rules.allow) checkAllow(rules.allow);
    this.allowHeaders = new Set((rules.allow?.headers ?? []).map((h) => h.toLowerCase()));
    this.allowKeys = new Set((rules.allow?.keys ?? []).map(normalizeKey));
  }

  headers(h: Record<string, string>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(h)) {
      if (this.isSecretHeader(name)) {
        out[name] = REDACTED;
        this.counts.headers++;
      } else {
        out[name] = value;
      }
    }
    return out;
  }

  /** Redacts sensitive params in the query and in a `#a=b&c=d` fragment (OAuth implicit flow). */
  url(u: string): string {
    let parsed: URL;
    try {
      parsed = new URL(u);
    } catch {
      return this.relativeUrl(u);
    }
    let changed = false;
    if (parsed.search.length > 1) {
      const q = this.redactQuery(parsed.search.slice(1), "params");
      if (q !== null) {
        parsed.search = q;
        changed = true;
      }
    }
    if (parsed.hash.length > 1) {
      const h = this.redactHash(parsed.hash.slice(1));
      if (h !== null) {
        parsed.hash = h;
        changed = true;
      }
    }
    return changed ? parsed.toString() : u;
  }

  /** Redacts JSON, form-urlencoded and multipart/form-data bodies. Other text is returned unchanged. */
  body(text: string, mimeType?: string): string {
    const mime = (mimeType ?? "").toLowerCase();
    if (mime.includes("x-www-form-urlencoded")) {
      return this.redactQuery(text, "bodyKeys") ?? text;
    }
    // Also by content: a server can echo a form under another mime type.
    if (mime.includes("multipart/form-data") || MULTIPART_START.test(text)) {
      return this.redactMultipart(text, mimeType ?? "") ?? text;
    }
    // Any mime: fetch with a string body and no Content-Type sends JSON as text/plain.
    if (!/^\s*[[{]/.test(text)) return text;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return text;
    }
    const before = this.counts.bodyKeys;
    const out = this.walk(data);
    return this.counts.bodyKeys === before ? text : JSON.stringify(out);
  }

  /** Called by the actions capture when it masks a sensitive input value. */
  countInput(): void {
    this.counts.inputs++;
  }

  get report(): Manifest["sanitizer"] {
    return { ...this.counts };
  }

  /** Relative or unparsable URL (e.g. `/cb?code=1#x=2`): redact the query and fragment as text. */
  private relativeUrl(u: string): string {
    const hashAt = u.indexOf("#");
    const beforeHash = hashAt < 0 ? u : u.slice(0, hashAt);
    let hash = hashAt < 0 ? "" : u.slice(hashAt + 1);
    const qAt = beforeHash.indexOf("?");
    let path = beforeHash;
    if (qAt >= 0) {
      const q = beforeHash.slice(qAt + 1);
      path = `${beforeHash.slice(0, qAt)}?${this.redactQuery(q, "params") ?? q}`;
    }
    hash = this.redactHash(hash) ?? hash;
    return hashAt < 0 ? path : `${path}#${hash}`;
  }

  /** `#a=b&c=d` (OAuth implicit flow) or a hash route `#/route?token=x`. Null when nothing changed. */
  private redactHash(hash: string): string | null {
    const q = hash.indexOf("?");
    if (q >= 0) {
      const rest = this.redactQuery(hash.slice(q + 1), "params");
      return rest === null ? null : `${hash.slice(0, q + 1)}${rest}`;
    }
    return hash.includes("=") ? this.redactQuery(hash, "params") : null;
  }

  /**
   * Replaces the content of each part whose `name` is sensitive. The boundary comes from the
   * mime type, or from the first line. Null when nothing changed.
   */
  private redactMultipart(text: string, mimeType: string): string | null {
    const boundary =
      /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(mimeType)?.slice(1).find(Boolean) ?? /^--([^\r\n]+)\r?\n/.exec(text)?.[1];
    if (!boundary) return null;
    const delim = `--${boundary}`;
    let changed = false;
    const parts = text.split(delim).map((part) => {
      const headEnd = part.search(/\r?\n\r?\n/);
      if (headEnd < 0) return part;
      const name = /\bname="([^"]*)"/i.exec(part.slice(0, headEnd))?.[1];
      if (name === undefined || !this.isKey(name)) return part;
      const sep = /\r?\n\r?\n/.exec(part.slice(headEnd))![0];
      const bodyStart = headEnd + sep.length;
      const tail = /\r?\n$/.exec(part)?.[0] ?? "";
      changed = true;
      this.counts.bodyKeys++;
      return `${part.slice(0, bodyStart)}${REDACTED}${tail}`;
    });
    return changed ? parts.join(delim) : null;
  }

  private isSecretHeader(name: string): boolean {
    const lower = name.toLowerCase();
    if (ALWAYS_REDACTED_HEADERS.has(lower)) return true;
    if (this.allowHeaders.has(lower)) return false;
    if (this.headerNames.has(lower)) return true;
    if (SAFE_HEADERS.has(lower)) return false;
    return HEADER_PATTERN.test(name) || this.isKey(name);
  }

  /** Exact rule keys (normalized), token-like words, or a rules regex; minus `allow.keys`. */
  private isKey(key: string): boolean {
    const n = normalizeKey(key);
    if (this.allowKeys.has(n)) return false;
    return this.keyNames.has(n) || TOKEN_LIKE.test(n) || this.regexes.some((r) => r.test(key));
  }

  private walk(value: unknown): unknown {
    if (Array.isArray(value)) return value.map((v) => this.walk(v));
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        if (this.isKey(k)) {
          out[k] = REDACTED;
          this.counts.bodyKeys++;
        } else {
          out[k] = this.walk(v);
        }
      }
      return out;
    }
    return value;
  }

  /**
   * Redacts `k=v` pairs whose decoded key is sensitive. Keeps the other pairs byte-for-byte
   * (URLSearchParams.toString would re-encode them). Returns null when nothing changed.
   */
  private redactQuery(query: string, counter: "params" | "bodyKeys"): string | null {
    let changed = false;
    const parts = query.split("&").map((part) => {
      const eq = part.indexOf("=");
      if (eq < 0) return part;
      const key = [...new URLSearchParams(part).keys()][0] ?? "";
      if (!this.isKey(key)) return part;
      changed = true;
      this.counts[counter]++;
      return `${part.slice(0, eq)}=${REDACTED_ENC}`;
    });
    return changed ? parts.join("&") : null;
  }
}

/** `autocomplete` tokens that make an input sensitive. Exported for the in-page sync test. */
export const SENSITIVE_AUTOCOMPLETE: ReadonlySet<string> = new Set([
  "one-time-code",
  "cc-number",
  "cc-csc",
  "cc-exp",
  "cc-exp-month",
  "cc-exp-year",
  "current-password",
  "new-password",
]);
/** Words in `name` / `id` that make an input sensitive. Exported for the in-page sync test. */
export const SENSITIVE_NAME_WORDS: readonly string[] = ["pass", "otp", "card", "cvv", "cvc", "ssn", "secret", "token"];
const SENSITIVE_NAME = new RegExp(SENSITIVE_NAME_WORDS.join("|"), "i");

export function isSensitiveInput(el: {
  type?: string;
  name?: string;
  id?: string;
  autocomplete?: string;
}): boolean {
  if (el.type?.toLowerCase() === "password") return true;
  const ac = el.autocomplete?.toLowerCase().split(/\s+/) ?? [];
  if (ac.some((t) => SENSITIVE_AUTOCOMPLETE.has(t))) return true;
  return SENSITIVE_NAME.test(el.name ?? "") || SENSITIVE_NAME.test(el.id ?? "");
}
