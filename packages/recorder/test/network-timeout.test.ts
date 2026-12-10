import { EventEmitter } from "node:events";
import type { RecordingEvent } from "@lookhere/format";
import type { CDPSession } from "playwright-core";
import { describe, expect, it } from "vitest";
import { Clock } from "../src/capture/clock.js";
import { attachNetwork } from "../src/capture/network.js";
import { DEFAULT_RULES, Sanitizer } from "../src/sanitize.js";

/** CDP stub: `Network.enable` answers, every other command never does (a stuck Chrome). */
function stuckCdp(): CDPSession & EventEmitter {
  const cdp = new EventEmitter() as CDPSession & EventEmitter;
  (cdp as unknown as { send: (m: string) => Promise<unknown> }).send = (m: string) =>
    m === "Network.enable" ? Promise.resolve({}) : new Promise(() => {});
  return cdp;
}

describe("network: stuck CDP", () => {
  it("flush() resolves when getRequestPostData / getResponseBody never answer", async () => {
    const cdp = stuckCdp();
    const clock = new Clock();
    clock.start();
    const events: RecordingEvent[] = [];
    const net = await attachNetwork(cdp, clock, (e) => events.push(e), new Sanitizer(DEFAULT_RULES), {
      bodies: true,
      maxBodyBytes: 262144,
      rules: DEFAULT_RULES,
    });
    const ts = performance.now() / 1000;
    cdp.emit("Network.requestWillBeSent", {
      requestId: "1",
      timestamp: ts,
      wallTime: Date.now() / 1000,
      type: "Fetch",
      request: { url: "http://x.test/api", method: "POST", headers: {}, hasPostData: true },
    });
    cdp.emit("Network.responseReceived", {
      requestId: "1",
      timestamp: ts + 0.01,
      type: "Fetch",
      response: { status: 200, mimeType: "application/json", headers: {} },
    });
    cdp.emit("Network.loadingFinished", { requestId: "1", timestamp: ts + 0.02 });
    const t0 = Date.now();
    await net.flush();
    expect(Date.now() - t0).toBeLessThan(4000);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "network", status: 200, bodyNote: "not-captured" });
  }, 10_000);
});
