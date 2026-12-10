import { EventEmitter } from "node:events";
import type { RecordingEvent } from "@lookhere/format";
import type { CDPSession } from "playwright-core";
import { describe, expect, it } from "vitest";
import { Clock } from "../src/capture/clock.js";
import { attachNetwork } from "../src/capture/network.js";
import { DEFAULT_RULES, Sanitizer } from "../src/sanitize.js";

const BODY = '{"error":"boom"}';

/** CDP stub: `streamResourceContent` returns `buffered`; other commands answer `{}`. */
function stubCdp(buffered: string): CDPSession & EventEmitter {
  const cdp = new EventEmitter() as CDPSession & EventEmitter;
  (cdp as unknown as { send: (m: string) => Promise<unknown> }).send = async (m: string) =>
    m === "Network.streamResourceContent" ? { bufferedData: Buffer.from(buffered).toString("base64") } : {};
  return cdp;
}

/** 500 fetch, then `loadingFailed canceled` (Chrome drops an unread Response). */
async function canceled(buffered: string, contentLength?: number) {
  const cdp = stubCdp(buffered);
  const clock = new Clock();
  clock.start();
  const events: RecordingEvent[] = [];
  const net = await attachNetwork(cdp, clock, (e) => events.push(e), new Sanitizer(DEFAULT_RULES), {
    bodies: true,
    maxBodyBytes: 262144,
    rules: DEFAULT_RULES,
    unreadGraceMs: 60_000,
  });
  const ts = performance.now() / 1000;
  cdp.emit("Network.requestWillBeSent", {
    requestId: "1",
    timestamp: ts,
    wallTime: Date.now() / 1000,
    type: "Fetch",
    request: { url: "http://x.test/api", method: "GET", headers: {} },
  });
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (contentLength !== undefined) headers["content-length"] = String(contentLength);
  cdp.emit("Network.responseReceived", {
    requestId: "1",
    timestamp: ts + 0.01,
    type: "Fetch",
    response: { status: 500, mimeType: "application/json", headers },
  });
  await new Promise((r) => setTimeout(r, 10)); // stream answer
  cdp.emit("Network.loadingFailed", { requestId: "1", timestamp: ts + 0.5, canceled: true, errorText: "" });
  await net.flush();
  expect(events).toHaveLength(1);
  return events[0] as Extract<RecordingEvent, { type: "network" }>;
}

describe("network: canceled unread error response", () => {
  it("keeps the streamed body when it has all Content-Length bytes", async () => {
    const ev = await canceled(BODY, Buffer.byteLength(BODY));
    expect(ev).toMatchObject({ status: 500, resBody: BODY });
    expect(ev.bodyNote).toBeUndefined();
    expect(ev.failed).toBeUndefined();
  });

  it("drops a partial body", async () => {
    const ev = await canceled(BODY.slice(0, 5), Buffer.byteLength(BODY));
    expect(ev).toMatchObject({ status: 500, bodyNote: "not-captured" });
    expect(ev.resBody).toBeUndefined();
  });

  it("drops the body when there is no Content-Length", async () => {
    const ev = await canceled(BODY);
    expect(ev).toMatchObject({ status: 500, bodyNote: "not-captured" });
    expect(ev.resBody).toBeUndefined();
  });
});
