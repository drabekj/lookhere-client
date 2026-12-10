import type { RecordingEvent } from "@lookhere/format";
import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Clock } from "../src/capture/clock.js";
import { attachConsole } from "../src/capture/console.js";
import { attachNavigation } from "../src/capture/navigation.js";
import { attachNetwork, isDroppedHost } from "../src/capture/network.js";
import { DEFAULT_RULES, Sanitizer, type SanitizeRules } from "../src/sanitize.js";
import { launchChrome, type LaunchedChrome } from "./chrome.js";
import { startFixture, type Fixture } from "./fixture/server.js";

type NetworkEvent = Extract<RecordingEvent, { type: "network" }>;
type NavEvent = Extract<RecordingEvent, { type: "navigation" }>;
type Opts = { bodies?: boolean; rules?: SanitizeRules; unreadGraceMs?: number };

const MAX_BODY = 262144;

describe("Clock", () => {
  it("returns integer ms since start", () => {
    const c = new Clock();
    c.start();
    const t = c.now();
    expect(Number.isInteger(t)).toBe(true);
    expect(t).toBeGreaterThanOrEqual(0);
  });

  it("maps CDP monotonic seconds to recording ms after calibration", () => {
    const c = new Clock();
    c.start();
    const wallS = (Date.now() + 1500.4) / 1000;
    c.calibrate(100, wallS); // monotonic 100 s == wall time 1.5 s after start
    const t = c.fromCdpMonotonic(100.25);
    expect(Number.isInteger(t)).toBe(true);
    expect(Math.abs(t - 1750)).toBeLessThanOrEqual(5);
  });

  it("maps CDP wall ms and clamps times before start to 0", () => {
    const c = new Clock();
    c.start();
    expect(c.fromWallMs(Date.now() - 10_000)).toBe(0);
    expect(Math.abs(c.fromWallMs(Date.now() + 200) - 200)).toBeLessThanOrEqual(5);
  });
});

describe("isDroppedHost", () => {
  it("matches the host and its subdomains only", () => {
    const drop = ["sentry.io"];
    expect(isDroppedHost("https://sentry.io/x", drop)).toBe(true);
    expect(isDroppedHost("https://o1.ingest.sentry.io/api/1/envelope", drop)).toBe(true);
    expect(isDroppedHost("https://SENTRY.io/", drop)).toBe(true);
    expect(isDroppedHost("https://notsentry.io/", drop)).toBe(false);
    expect(isDroppedHost("https://sentry.io.evil.com/", drop)).toBe(false);
    expect(isDroppedHost("data:text/plain,hi", drop)).toBe(false);
  });
});

describe("capture", () => {
  let chrome: LaunchedChrome;
  let fixture: Fixture;
  let browser: Browser;
  let page: Page | undefined;

  beforeAll(async () => {
    [chrome, fixture] = await Promise.all([launchChrome(), startFixture()]);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
  }, 45_000); // > launchChrome 30 s timeout, so it cleans up a stuck start

  afterAll(async () => {
    await browser?.close().catch(() => {});
    await chrome?.close();
    await fixture?.close();
  });

  afterEach(async () => {
    await page?.close().catch(() => {});
    page = undefined;
  });

  /** New page with all captures attached on a separate CDP session. */
  async function record(opts: Opts = {}) {
    const context = browser.contexts()[0]!;
    page = await context.newPage();
    const cdp: CDPSession = await context.newCDPSession(page);
    const clock = new Clock();
    clock.start();
    const s = new Sanitizer(opts.rules ?? DEFAULT_RULES);
    const events: RecordingEvent[] = [];
    const sink = (e: RecordingEvent) => events.push(e);
    await attachConsole(cdp, clock, sink, s);
    const net = await attachNetwork(cdp, clock, sink, s, {
      bodies: opts.bodies ?? true,
      maxBodyBytes: MAX_BODY,
      rules: opts.rules ?? DEFAULT_RULES,
      ...(opts.unreadGraceMs !== undefined ? { unreadGraceMs: opts.unreadGraceMs } : {}),
    });
    await attachNavigation(cdp, clock, sink, s);
    const p = page;
    const net$ = () => events.filter((e): e is NetworkEvent => e.type === "network");
    const byPath = (path: string) => net$().find((e) => new URL(e.url).pathname === path);
    return { page: p, events, net, net$, byPath, clock };
  }

  it("console: captures 'fixture ready' (log) and 'fixture warn' (warn)", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    const ready = await waitFor(() =>
      r.events.find((e) => e.type === "console" && e.text === "fixture ready"),
    );
    const warn = await waitFor(() =>
      r.events.find((e) => e.type === "console" && e.text === "fixture warn"),
    );
    expect(ready).toMatchObject({ type: "console", level: "log" });
    expect(warn).toMatchObject({ type: "console", level: "warn" });
    expect(Number.isInteger(ready.t)).toBe(true);
    expect(ready.type === "console" && ready.source?.url).toContain("/app.js");
  });

  it("error: click #crash -> error event with text containing 'fixture crash'", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    await r.page.click("#crash");
    const err = await waitFor(() => r.events.find((e) => e.type === "error"));
    expect(err.type === "error" && err.text).toContain("fixture crash");
    expect(err.type === "error" && err.stack).toContain("app.js");
  });

  it("network: click #load -> /api/ok 200 with body, /api/fail 500", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    await r.page.click("#load");    const ok = await waitFor(() => r.byPath("/api/ok"));
    const fail = await waitFor(() => r.byPath("/api/fail"));
    expect(ok).toMatchObject({ method: "GET", status: 200, resourceType: "Fetch", resBody: '{"ok":true}' });
    expect(ok.bodyNote).toBeUndefined();
    expect(ok.mimeType).toBe("application/json");
    expect(Number.isInteger(ok.t)).toBe(true);
    expect(ok.durationMs).toBeGreaterThanOrEqual(0);
    expect(ok.resHeaders["content-type"]).toBe("application/json");
    // The page reads only the status of /api/fail; the body comes from the Fetch response stage.
    expect(fail).toMatchObject({ status: 500, resBody: '{"error":"boom"}' });
    expect(fail.bodyNote).toBeUndefined();
    expect(fail.failed).toBeUndefined();
    const doc = await waitFor(() => r.byPath("/"));
    expect(doc).toMatchObject({ resourceType: "Document", bodyNote: "not-captured" });
    expect(doc.resBody).toBeUndefined();
  });

  it("network: /api/big -> too-large; /api/bin -> binary; invalid UTF-8 -> binary", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    await r.page.evaluate(async () => {
      for (const p of ["/api/big", "/api/bin", "/api/badutf8"]) {
        const res = await fetch(p);
        await res.arrayBuffer();
      }
    });
    const big = await waitFor(() => r.byPath("/api/big"));
    const bin = await waitFor(() => r.byPath("/api/bin"));
    const bad = await waitFor(() => r.byPath("/api/badutf8"));
    expect(big).toMatchObject({ status: 200, bodyNote: "too-large" });
    expect(big.resBody).toBeUndefined();
    expect(bin).toMatchObject({ status: 200, bodyNote: "binary" });
    expect(bin.resBody).toBeUndefined();
    expect(bad).toMatchObject({ status: 200, bodyNote: "binary" });
    expect(bad.resBody).toBeUndefined();
  });

  it("network: POST /api/login with password -> reqBody and resBody redacted", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    await r.page.evaluate(() =>
      fetch("/api/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ user: "u", password: "p" }),
      }).then((res) => res.text()),
    );
    const login = await waitFor(() => r.byPath("/api/login"));
    expect(login.method).toBe("POST");
    expect(login.reqBody).toContain("[redacted]");
    expect(login.reqBody).toContain('"user":"u"');
    expect(login.reqBody).not.toContain('"p"');
    expect(login.resBody).toContain("[redacted]");
    expect(login.resBody).not.toContain('"p"');
  });

  it("navigation: /?token=SECRET has no SECRET anywhere; #spa -> spa /page2", async () => {
    const r = await record();
    await r.page.goto(`${fixture.url}/?token=SECRET`);
    const load = await waitFor(() =>
      r.events.find((e): e is NavEvent => e.type === "navigation" && e.kind === "load"),
    );
    expect(load.url).toContain("token=");
    await r.page.click("#spa");
    const spa = await waitFor(() =>
      r.events.find((e): e is NavEvent => e.type === "navigation" && e.kind === "spa"),
    );
    expect(spa.url.endsWith("/page2")).toBe(true);
    // Requests made from the page send Referer: /?token=SECRET.
    await r.page.goto(`${fixture.url}/?token=SECRET`);
    await r.page.click("#load");
    await waitFor(() => r.byPath("/api/fail"));
    await r.net.flush();
    expect(JSON.stringify(r.events)).not.toContain("SECRET");
  });

  it("navigation: goto a slow page -> startT at the goto, t at the commit (after the server wait)", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    await r.page.click("#spa");
    await waitFor(() => r.events.find((e) => e.type === "navigation" && e.kind === "spa"));
    const before = r.clock.now();
    await r.page.goto(`${fixture.url}/slow`);
    const load = await waitFor(() =>
      r.events.find((e): e is NavEvent => e.type === "navigation" && e.kind === "load" && e.url.endsWith("/slow")),
    );
    expect(load.cause).toBe("typed");
    expect(load.startT).toBeGreaterThanOrEqual(before);
    // Loose: the CDP event can be late on a busy machine (the full suite runs in parallel).
    expect(load.startT! - before).toBeLessThan(250);
    // The server waits 300 ms before it answers: the commit comes after that.
    expect(load.t - load.startT!).toBeGreaterThanOrEqual(290);
    // A link click and an spa change: the spa has no startT.
    for (const e of r.events) if (e.type === "navigation" && e.kind === "spa") expect(e).not.toHaveProperty("startT");
  });

  it("secrets: token-like keys, headers, params, multipart and hash routes leave no secret in events", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    await r.page.evaluate(async () => {
      const json = (body: unknown) => ({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      await fetch(
        "/api/login",
        json({ accessToken: "S3CR3T_a", refreshToken: "S3CR3T_b", clientSecret: "S3CR3T_c", auth_token: "S3CR3T_d" }),
      ).then((x) => x.text());
      await fetch("/api/token", {
        method: "POST",
        headers: { "x-api-key": "S3CR3T_e", "X-CSRFToken": "S3CR3T_f" },
      }).then((x) => x.text());
      await fetch("/api/ok?auth_token=S3CR3T_g&access-token=S3CR3T_h&page=1").then((x) => x.text());
      const form = new FormData();
      form.append("username", "jan");
      form.append("password", "S3CR3T_i");
      await fetch("/api/login", { method: "POST", body: form }).then((x) => x.text());
      // No DOM lib in the test tsconfig.
      (globalThis as unknown as { location: { hash: string } }).location.hash = "#/route?token=S3CR3T_j";
    });
    await waitFor(() => r.events.find((e) => e.type === "navigation" && e.kind === "spa"));
    await waitFor(() => r.net$().filter((e) => e.url.includes("/api/login")).length === 2);
    await waitFor(() => r.byPath("/api/token"));
    await waitFor(() => r.byPath("/api/ok"));
    await r.net.flush();
    const all = JSON.stringify(r.events);
    expect(all.match(/S3CR3T_\w+/g) ?? []).toEqual([]);
    // The non-secret parts survive.
    expect(all).toContain("x.example.app");
    expect(all).toContain("page=1");
    const multipart = r.net$().find((e) => e.reqBody?.includes("username"));
    expect(multipart?.reqBody).toContain("jan");
  });

  it("network: bodies:false -> bodyNote 'disabled' for /api/ok", async () => {
    const r = await record({ bodies: false });
    await r.page.goto(fixture.url);
    await r.page.click("#load");
    const ok = await waitFor(() => r.byPath("/api/ok"));
    expect(ok).toMatchObject({ status: 200, bodyNote: "disabled" });
    expect(ok.resBody).toBeUndefined();
  });

  it("network: dropHosts skips the host and its subdomains", async () => {
    // Chrome resolves every *.localhost name to loopback.
    const rules = { ...DEFAULT_RULES, dropHosts: ["ingest.localhost"] };
    const r = await record({ rules });
    await r.page.goto(fixture.url);
    const port = new URL(fixture.url).port;
    await r.page.evaluate(async (port) => {
      for (const h of ["ingest.localhost", "o1.ingest.localhost", "keep.localhost"]) {
        await fetch(`http://${h}:${port}/api/ok`).then((res) => res.text());
      }
    }, port);
    await waitFor(() => r.net$().find((e) => new URL(e.url).hostname === "keep.localhost"));
    await r.net.flush();
    const hosts = r.net$().map((e) => new URL(e.url).hostname);
    expect(hosts).not.toContain("ingest.localhost");
    expect(hosts).not.toContain("o1.ingest.localhost");
  });

  it("network: flush emits requests that did not finish", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    await waitFor(() => r.byPath("/app.js"));
    // Server never answers. The page closes with the fetch still open, so ignore that rejection.
    r.page.evaluate(() => fetch("/api/hang").catch(() => {})).catch(() => {});
    await waitFor(() => r.net.pending() > 0);
    await r.net.flush();
    expect(r.net.pending()).toBe(0);
    expect(r.byPath("/api/hang")).toMatchObject({ method: "GET", failed: "unfinished" });
  });

  it("network: a response whose body the page never read is emitted without flush", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    // Chrome sends no loadingFinished until the page reads the body.
    await r.page.evaluate(async () => {
      (globalThis as { keep?: unknown }).keep = await fetch("/api/fail");
    });
    const fail = await waitFor(() => r.byPath("/api/fail"));
    expect(fail).toMatchObject({ status: 500, mimeType: "application/json" });
    expect(fail.failed).toBeUndefined();
    expect(fail.durationMs).toBeGreaterThanOrEqual(0);
    // Chrome may or may not give the body of an unread response.
    if (fail.resBody === undefined) expect(fail.bodyNote).toBe("not-captured");
    else expect(fail.resBody).toBe('{"error":"boom"}');
    await r.net.flush();
    expect(r.net$().filter((e) => new URL(e.url).pathname === "/api/fail")).toHaveLength(1);
  });

  it("network: error bodies the page never reads are captured (fetch and XHR), sanitized, size-limited", async () => {
    const r = await record();
    await r.page.goto(fixture.url);
    await r.page.evaluate(async () => {
      const g = globalThis as { keep?: unknown[] };
      g.keep = [await fetch("/api/fail"), await fetch("/api/bigfail")];
    });
    // XHR: wait for the headers only (no DOM types in this tsconfig, so a string).
    await r.page.evaluate(`new Promise((res) => {
      const xhr = new XMLHttpRequest();
      xhr.open("GET", "/api/denied");
      xhr.onreadystatechange = () => xhr.readyState >= 2 && res(null);
      xhr.send();
    })`);
    const fail = await waitFor(() => r.byPath("/api/fail"));
    expect(fail).toMatchObject({ status: 500, resBody: '{"error":"boom"}' });
    expect(fail.bodyNote).toBeUndefined();
    const denied = await waitFor(() => r.byPath("/api/denied"));
    expect(denied).toMatchObject({ status: 401, resourceType: "XHR" });
    expect(JSON.parse(denied.resBody!)).toEqual({ error: "denied", token: "[redacted]" });
    const big = await waitFor(() => r.byPath("/api/bigfail"));
    expect(big).toMatchObject({ status: 500, bodyNote: "too-large" });
    expect(big.resBody).toBeUndefined();
    await r.net.flush();
    expect(JSON.stringify(r.events)).not.toContain("S3CR3T");
  });

  it("network: the page's own page.route still works (200, 404, fulfill) with the recorder on", async () => {
    const r = await record();
    // Playwright tries the last route first.
    await r.page.route("**/api/*", (route) => route.continue());
    await r.page.route("**/api/mocked", (route) =>
      route.fulfill({ status: 503, contentType: "application/json", body: '{"mock":1}' }),
    );
    await r.page.goto(fixture.url);
    const got = await r.page.evaluate(async () =>
      Promise.all(
        ["/api/ok", "/api/nope", "/api/mocked"].map(async (u) => {
          const res = await fetch(u);
          return `${res.status} ${await res.text()}`;
        }),
      ),
    );
    expect(got).toEqual(['200 {"ok":true}', "404 not found", '503 {"mock":1}']);
    await r.net.flush();
    expect(r.byPath("/api/ok")).toMatchObject({ status: 200, resBody: '{"ok":true}' });
    expect(r.byPath("/api/mocked")).toMatchObject({ status: 503 });
  });

  it("network: canceled after the response keeps the status and is not failed", async () => {
    const r = await record({ unreadGraceMs: 60_000 });
    await r.page.goto(fixture.url);
    // Abort after the headers arrived: Chrome sends loadingFailed canceled:true.
    // (A navigation away sends nothing; the grace timer covers that case.)
    await r.page.evaluate(async () => {
      const ac = new AbortController();
      await fetch("/api/fail", { signal: ac.signal });
      ac.abort();
    });
    const fail = await waitFor(() => r.byPath("/api/fail"));
    expect(fail.status).toBe(500);
    // Aborted at once: the body may not be there yet. Never a partial body.
    if (fail.resBody === undefined) expect(fail.bodyNote).toBe("not-captured");
    else expect(fail.resBody).toBe('{"error":"boom"}');
    expect(fail.failed).toBeUndefined();
    expect(fail.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("network: an unread error response canceled after its body arrived keeps the body", async () => {
    const r = await record({ unreadGraceMs: 60_000 });
    await r.page.goto(fixture.url);
    // Like Chrome dropping an unread `if (!r.ok) throw` Response: canceled after all bytes came.
    // Needs Content-Length to know the body is whole.
    await r.page.evaluate(async () => {
      const ac = new AbortController();
      await fetch("/api/fail-len", { signal: ac.signal });
      await new Promise((res) => setTimeout(res, 300));
      ac.abort();
    });
    const fail = await waitFor(() => r.byPath("/api/fail-len"));
    expect(fail).toMatchObject({ status: 500, resBody: '{"error":"boom"}' });
    expect(fail.bodyNote).toBeUndefined();
    expect(fail.failed).toBeUndefined();
  });
});

async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 5000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error("waitFor: timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}
