import { bodyError, isFailedRequest, type RecordingEvent } from "@lookhere/format/browser";

export type NetworkItem = Extract<RecordingEvent, { type: "network" }>;

/** Failed, a 4xx/5xx status, or a 2xx whose body says error. */
export const isBad = (e: NetworkItem): boolean => isFailedRequest(e);

/** The error message in a 2xx body (see `bodyError` in @lookhere/format), or undefined. */
export const inBodyError = (e: NetworkItem): string | undefined => bodyError(e);

/** Short tag for a 2xx with an error in the body. */
export const BODY_ERROR_TAG = "error in body";

export function isFetchXhr(e: NetworkItem): boolean {
  const r = e.resourceType.toLowerCase();
  return r === "fetch" || r === "xhr";
}

/** Path + query, and the host, of a request URL. */
export function splitUrl(url: string): { path: string; host: string } {
  try {
    const u = new URL(url);
    return { path: `${u.pathname}${u.search}` || "/", host: u.host };
  } catch {
    return { path: url, host: "" };
  }
}

/** "12 ms", "1.4 s". */
export function formatMs(ms: number | undefined): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

/** Long status text: "200 - error in body", "Failed: net::ERR_...", "404", "No response". */
export function statusText(e: NetworkItem): string {
  if (e.failed !== undefined) return `Failed: ${e.failed}`;
  if (e.status === undefined) return "No response";
  return inBodyError(e) !== undefined ? `${e.status} - ${BODY_ERROR_TAG}` : String(e.status);
}

/** The status cell: the code, "failed", or "-" when no response came. */
export function statusLabel(e: NetworkItem): string {
  if (e.failed !== undefined) return "failed";
  return e.status !== undefined ? String(e.status) : "-";
}

/** Text color of a status: 2xx success, failed and 4xx/5xx destructive, the rest muted. */
export function statusTone(e: NetworkItem): string {
  if (isBad(e)) return "text-destructive";
  if (e.status !== undefined && e.status >= 200 && e.status < 300) return "text-success";
  return "text-muted-foreground";
}

const MAX_BODY_KB = 256;

/** A plain line that says why a body is not shown. */
export function bodyNoteText(e: NetworkItem): string | undefined {
  switch (e.bodyNote) {
    case "not-captured":
      return `Body not captured (${e.resourceType.toLowerCase()})`;
    case "too-large":
      return `Body too large (over ${MAX_BODY_KB} KB)`;
    case "binary":
      return "Body not shown (binary)";
    case "disabled":
      return "Bodies not recorded (turned off)";
    default:
      return undefined;
  }
}

/** Second-level labels under a 2-letter country code that are public suffixes (co.uk, com.au). */
const SHARED_SLD = new Set(["co", "com", "net", "org", "gov", "edu", "ac"]);

/**
 * The site of a host: its registrable domain ("app.acme.com" -> "acme.com", "shop.x.co.uk" -> "x.co.uk").
 * A rough rule without the public suffix list. IPs and one-label hosts stay as they are.
 */
function siteOf(hostname: string): string {
  if (/^[\d.]+$/.test(hostname) || hostname.includes(":")) return hostname;
  const labels = hostname.split(".");
  const n = labels.length >= 3 && labels.at(-1)!.length === 2 && SHARED_SLD.has(labels.at(-2)!) ? 3 : 2;
  return labels.slice(-n).join(".");
}

function httpHost(url: string): string | undefined {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when `url` is on the same site as the recorded page `pageUrl` (same registrable domain).
 * When the page or the request is not http(s) (about:blank, data:, blob:), it counts as first-party.
 */
export function isFirstParty(url: string, pageUrl: string): boolean {
  const page = httpHost(pageUrl);
  const host = httpHost(url);
  if (!page || !host) return true;
  return host === page || siteOf(host) === siteOf(page);
}
