import type { RecordingEvent } from "@lookhere/format";
import type { CDPSession } from "playwright-core";
import type { SanitizeRules, Sanitizer } from "../sanitize.js";
import type { Clock } from "./clock.js";
import { withTimeout } from "./timeout.js";

type NetworkEvent = Extract<RecordingEvent, { type: "network" }>;
type BodyNote = NonNullable<NetworkEvent["bodyNote"]>;

export type NetworkOptions = {
  bodies: boolean;
  maxBodyBytes: number;
  rules: SanitizeRules;
  /**
   * Wait this long after a response for `loadingFinished`, then emit anyway. Chrome sends no
   * `loadingFinished` while the page has not read a fetch body. Default 1500 ms.
   */
  unreadGraceMs?: number;
};
export type NetworkCapture = {
  /**
   * Waits for in-flight body reads, then emits every open request. Requests with no response
   * get `failed: "unfinished"`.
   */
  flush(): Promise<void>;
  /** Requests seen but not emitted yet (open or reading a body). */
  pending(): number;
};

type Entry = {
  id: string;
  t: number;
  startTs: number;
  method: string;
  url: string;
  resourceType: string;
  reqHeaders: Record<string, string>;
  /** Raw (not yet sanitized) request body text, if Chrome sent it. */
  postData?: string;
  hasPostData: boolean;
  status?: number;
  /** CDP monotonic seconds of `responseReceived`. */
  responseTs?: number;
  /** Grace timer for a response with no `loadingFinished`. */
  timer?: ReturnType<typeof setTimeout>;
  mimeType?: string;
  resHeaders: Record<string, string>;
  dataBytes: number;
  /**
   * Error response body, streamed with `Network.streamResourceContent`. Chrome keeps no body
   * for a response the page never reads, so this is the only copy then.
   */
  stream?: Stream;
};
type Stream = {
  /** Resolves when `streamResourceContent` answered (or failed / timed out). */
  ready: Promise<void>;
  chunks: Buffer[];
  bytes: number;
  /** Over `maxBodyBytes`, or the stream could not start. */
  state: "ok" | "too-large" | "failed";
  /** `Content-Length`, if the server sent one. */
  length?: number;
};
type RawBody = { body: string; base64Encoded: boolean };

const BODY_TYPES = new Set(["XHR", "Fetch"]);
const DEFAULT_UNREAD_GRACE_MS = 1500;
/** Body reads can wait (unfinished request, stuck Chrome); do not let them block `flush()`. */
const BODY_READ_TIMEOUT_MS = 2000;
/** Header values that hold a URL (and so can hold a token in the query). */
const URL_HEADERS = new Set(["referer", "location", "content-location", "origin"]);
const TEXT_MIME = /^text\/|[/+](json|xml|javascript|ecmascript|x-www-form-urlencoded|graphql)\b/i;

/** True when the URL host is a drop host or a subdomain of one. */
export function isDroppedHost(url: string, dropHosts: readonly string[]): boolean {
  if (dropHosts.length === 0) return false;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  if (!host) return false;
  return dropHosts.some((d) => {
    const drop = d.toLowerCase().replace(/^\.|\.$/g, "");
    return drop !== "" && (host === drop || host.endsWith(`.${drop}`));
  });
}

/**
 * Emits one `network` event per request when it finishes or fails. `t` is the request start.
 * Bodies are read only for XHR/Fetch; headers, URLs and bodies go through the sanitizer.
 */
export async function attachNetwork(
  cdp: CDPSession,
  clock: Clock,
  sink: (e: RecordingEvent) => void,
  s: Sanitizer,
  opts: NetworkOptions,
): Promise<NetworkCapture> {
  const open = new Map<string, Entry>();
  const inFlight = new Set<Promise<void>>();

  const headers = (h: Record<string, unknown>): Record<string, string> => {
    const out = s.headers(stringHeaders(h));
    for (const name of Object.keys(out)) {
      if (URL_HEADERS.has(name.toLowerCase())) out[name] = s.url(out[name]!);
    }
    return out;
  };

  const base = (e: Entry): NetworkEvent => ({
    t: e.t,
    type: "network",
    id: e.id,
    method: e.method,
    url: s.url(e.url),
    resourceType: e.resourceType,
    reqHeaders: e.reqHeaders,
    resHeaders: e.resHeaders,
    ...(e.status !== undefined ? { status: e.status } : {}),
    ...(e.mimeType ? { mimeType: e.mimeType } : {}),
  });

  const emit = (ev: NetworkEvent, endTs?: number, startTs?: number) => {
    if (endTs !== undefined && startTs !== undefined) {
      ev.durationMs = Math.max(0, Math.round((endTs - startTs) * 1000));
    }
    sink(ev);
  };

  /** Track async work so `flush()` can wait for it. */
  const track = (p: Promise<void>) => {
    const done = p.catch(() => {}).finally(() => inFlight.delete(done));
    inFlight.add(done);
  };

  const reqBody = async (e: Entry): Promise<string | undefined> => {
    let text = e.postData;
    if (text === undefined && e.hasPostData) {
      text = await withTimeout(cdp.send("Network.getRequestPostData", { requestId: e.id }), BODY_READ_TIMEOUT_MS)
        .then((r) => r.postData)
        .catch(() => undefined);
    }
    if (text === undefined || Buffer.byteLength(text) > opts.maxBodyBytes) return undefined;
    return s.body(text, headerValue(e.reqHeaders, "content-type"));
  };

  /** Returns the sanitized body text, or the reason there is none. */
  const resBody = async (e: Entry): Promise<{ text?: string; note?: BodyNote }> => {
    if (e.stream) {
      await e.stream.ready;
      if (e.stream.state === "too-large") return { note: "too-large" };
      if (e.stream.state === "ok") {
        return decodeBody(e, { body: Buffer.concat(e.stream.chunks).toString("base64"), base64Encoded: true });
      }
    }
    if (e.mimeType && !TEXT_MIME.test(e.mimeType)) return { note: "binary" };
    if (e.dataBytes > opts.maxBodyBytes) return { note: "too-large" };
    let r: RawBody;
    try {
      r = await withTimeout(cdp.send("Network.getResponseBody", { requestId: e.id }), BODY_READ_TIMEOUT_MS);
    } catch {
      return { note: "not-captured" }; // evicted from Chrome's buffer, or the target closed
    }
    return decodeBody(e, r);
  };

  /** Size, binary and UTF-8 checks, then the sanitizer. */
  const decodeBody = (e: Entry, r: RawBody): { text?: string; note?: BodyNote } => {
    if (e.mimeType && !TEXT_MIME.test(e.mimeType)) return { note: "binary" };
    let text: string;
    if (r.base64Encoded) {
      const bytes = Buffer.from(r.body, "base64");
      if (bytes.length > opts.maxBodyBytes) return { note: "too-large" };
      const decoded = decodeUtf8(bytes);
      if (decoded === undefined) return { note: "binary" };
      text = decoded;
    } else {
      if (Buffer.byteLength(r.body) > opts.maxBodyBytes) return { note: "too-large" };
      // Chrome decodes invalid UTF-8 text to U+FFFD; treat it as binary.
      if (r.body.includes("\uFFFD")) return { note: "binary" };
      text = r.body;
    }
    return { text: s.body(text, e.mimeType) };
  };

  const addChunk = (st: Stream, chunk: Buffer) => {
    if (st.state !== "ok") return;
    st.bytes += chunk.length;
    if (st.bytes > opts.maxBodyBytes) {
      st.state = "too-large";
      st.chunks = [];
    } else {
      st.chunks.push(chunk);
    }
  };

  /**
   * Error responses (4xx/5xx): the page often reads only the status (`if (!r.ok) throw`), and
   * then Chrome keeps no body. Streaming gives the bytes Chrome has, then the rest in
   * `dataReceived`. Nothing is paused: the page gets the response as usual.
   */
  const startStream = (e: Entry, h: Record<string, unknown>) => {
    const len = Number(headerValue(stringHeaders(h), "content-length"));
    const st: Stream = {
      ready: Promise.resolve(),
      chunks: [],
      bytes: 0,
      state: "ok",
      ...(Number.isFinite(len) ? { length: len } : {}),
    };
    if (len > opts.maxBodyBytes) {
      st.state = "too-large";
      e.stream = st;
      return;
    }
    st.ready = withTimeout(cdp.send("Network.streamResourceContent", { requestId: e.id }), BODY_READ_TIMEOUT_MS)
      .then((r) => {
        const early = st.chunks; // `dataReceived` that came before the answer
        st.chunks = [];
        st.bytes = 0;
        addChunk(st, Buffer.from(r.bufferedData, "base64"));
        for (const c of early) addChunk(st, c);
      })
      .catch(() => {
        // Already finished (the page read it): `getResponseBody` has the body.
        if (st.state === "ok") st.state = "failed";
      });
    e.stream = st;
    track(st.ready);
  };

  /** Removes the entry from `open` so no later CDP event can emit it a second time. */
  const close = (e: Entry) => {
    clearTimeout(e.timer);
    open.delete(e.id);
  };

  /** (Re)starts the timer that emits a response whose `loadingFinished` does not come. */
  const armGrace = (e: Entry) => {
    clearTimeout(e.timer);
    e.timer = setTimeout(() => {
      if (open.get(e.id) !== e) return;
      close(e);
      track(finish(e, e.responseTs!));
    }, opts.unreadGraceMs ?? DEFAULT_UNREAD_GRACE_MS);
  };

  /** Emits with the body (if allowed). `endTs` is `loadingFinished`, or the response for unread bodies. */
  const finish = async (e: Entry, endTs: number) => {
    const ev = base(e);
    if (!BODY_TYPES.has(e.resourceType)) {
      ev.bodyNote = "not-captured";
    } else if (!opts.bodies) {
      ev.bodyNote = "disabled";
    } else {
      const [req, res] = await Promise.all([reqBody(e), resBody(e)]);
      if (req !== undefined) ev.reqBody = req;
      addBody(ev, res);
    }
    emit(ev, endTs, e.startTs);
  };

  cdp.on("Network.requestWillBeSent", (p) => {
    if (!clock.calibrated) clock.calibrate(p.timestamp, p.wallTime);
    const prev = open.get(p.requestId);
    if (prev && p.redirectResponse) {
      // A redirect reuses the requestId: emit the previous hop now.
      close(prev);
      prev.status = p.redirectResponse.status;
      prev.mimeType = p.redirectResponse.mimeType;
      prev.resHeaders = headers(p.redirectResponse.headers);
      const ev = base(prev);
      ev.bodyNote = "not-captured";
      emit(ev, p.timestamp, prev.startTs);
    }
    if (isDroppedHost(p.request.url, opts.rules.dropHosts)) return;
    open.set(p.requestId, {
      id: p.requestId,
      t: clock.fromCdpMonotonic(p.timestamp),
      startTs: p.timestamp,
      method: p.request.method,
      url: p.request.url + (p.request.urlFragment ?? ""),
      resourceType: p.type ?? "Other",
      reqHeaders: headers(p.request.headers),
      ...postData(p.request),
      hasPostData: p.request.hasPostData ?? false,
      resHeaders: {},
      dataBytes: 0,
    });
  });

  cdp.on("Network.responseReceived", (p) => {
    const e = open.get(p.requestId);
    if (!e) return;
    e.status = p.response.status;
    e.mimeType = p.response.mimeType;
    e.resHeaders = headers(p.response.headers);
    e.resourceType = p.type;
    e.responseTs = p.timestamp;
    armGrace(e);
    if (opts.bodies && BODY_TYPES.has(e.resourceType) && e.status >= 400 && TEXT_MIME.test(e.mimeType ?? "")) {
      startStream(e, p.response.headers);
    }
  });

  cdp.on("Network.dataReceived", (p) => {
    const e = open.get(p.requestId);
    if (!e) return;
    e.dataBytes += p.dataLength;
    if (e.stream && p.data) addChunk(e.stream, Buffer.from(p.data, "base64"));
    if (e.timer) armGrace(e); // still downloading: not an unread body yet
  });

  cdp.on("Network.loadingFinished", (p) => {
    const e = open.get(p.requestId);
    if (!e) return;
    close(e);
    track(finish(e, p.timestamp));
  });

  cdp.on("Network.loadingFailed", (p) => {
    const e = open.get(p.requestId);
    if (!e) return;
    close(e);
    const ev = base(e);
    ev.bodyNote = BODY_TYPES.has(e.resourceType) && !opts.bodies ? "disabled" : "not-captured";
    if (p.canceled && e.responseTs !== undefined) {
      // Canceled after the response arrived (AbortController, body.cancel(), GC of an unread
      // Response). The server answered: keep the status, do not mark it failed.
      // Chrome also cancels an unread Response it collects (`if (!r.ok) throw`). Use the stream
      // only when it holds all `Content-Length` bytes: a cut-short body is worse than none.
      const st = e.stream;
      if (st?.length !== undefined) {
        track(
          st.ready.then(async () => {
            if (st.state === "ok" && st.bytes === st.length) addBody(ev, await resBody(e));
            emit(ev, e.responseTs, e.startTs);
          }),
        );
        return;
      }
      emit(ev, e.responseTs, e.startTs);
      return;
    }
    ev.failed = p.canceled ? "canceled" : p.errorText || "failed";
    if (p.blockedReason) ev.failed += ` (${p.blockedReason})`;
    emit(ev, p.timestamp, e.startTs);
  });

  await cdp.send("Network.enable", {
    maxPostDataSize: opts.maxBodyBytes,
    maxResourceBufferSize: Math.max(opts.maxBodyBytes * 2, 10 * 1024 * 1024),
    maxTotalBufferSize: 100 * 1024 * 1024,
  });

  return {
    pending: () => open.size + inFlight.size,
    async flush() {
      while (inFlight.size > 0) await Promise.all(inFlight);
      for (const e of [...open.values()]) {
        close(e);
        // With a response but no loadingFinished (unread body, grace time not over yet),
        // the request did not fail: keep the status and skip the body.
        const ev = base(e);
        if (e.status === undefined) ev.failed = "unfinished";
        ev.bodyNote = "not-captured";
        if (e.stream) {
          await e.stream.ready;
          if (e.stream.state !== "failed") addBody(ev, await resBody(e));
        }
        emit(ev, e.responseTs, e.startTs);
      }
    },
  };
}

function addBody(ev: NetworkEvent, res: { text?: string; note?: BodyNote }): void {
  if (res.text !== undefined) {
    ev.resBody = res.text;
    delete ev.bodyNote;
  }
  if (res.note) ev.bodyNote = res.note;
}

function headerValue(h: Record<string, string>, name: string): string | undefined {
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === name) return v;
  return undefined;
}

function stringHeaders(h: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) out[k] = String(v);
  return out;
}

/** `postData` is deprecated in newer Chrome in favor of `postDataEntries` (base64 bytes). */
function postData(req: { postData?: string; postDataEntries?: { bytes?: string }[] }): { postData?: string } {
  if (req.postData !== undefined) return { postData: req.postData };
  const entries = req.postDataEntries;
  if (!entries || entries.length === 0) return {};
  const bytes = Buffer.concat(entries.map((x) => Buffer.from(x.bytes ?? "", "base64")));
  const text = decodeUtf8(bytes);
  return text === undefined ? {} : { postData: text };
}

function decodeUtf8(bytes: Buffer): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
