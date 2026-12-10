import { describe, expect, it } from "vitest";
import type { Recording, RecordingEvent } from "@lookhere/format";
import { readNetwork, readSummary } from "../src/core/read.js";

type Net = Extract<RecordingEvent, { type: "network" }>;

const net = (id: string, status: number, resBody?: string, method = "GET"): Net => ({
  t: 1000,
  type: "network",
  id,
  method,
  url: `http://shop.test/${id}`,
  status,
  resourceType: "Fetch",
  reqHeaders: {},
  resHeaders: {},
  ...(resBody !== undefined && { resBody }),
});

const rec = (events: RecordingEvent[]): Recording =>
  ({
    manifest: {
      id: "lh_test",
      title: "t",
      createdAt: "2026-12-08T00:00:00Z",
      durationMs: 5000,
      author: { name: "Claude", kind: "agent" },
      env: { url: "http://shop.test/", browser: "Chrome", os: "darwin", viewport: { width: 1440, height: 900 } },
      links: { jira: [] },
    },
    events,
    marks: [],
    annotations: [],
    comments: [],
  }) as unknown as Recording;

const ex = rec([
  net("ok", 200, '{"error":null,"items":[]}'),
  net("cart", 200, '1:{"success":false,"error":null,"reason":"EUR is not available"}', "POST"),
  net("gone", 404),
  net("boom", 500),
]);

describe("read network: errors in 2xx bodies", () => {
  it("--status 4xx,5xx also lists a 200 whose body says error", () => {
    const out = readNetwork(ex, { status: "4xx,5xx" });
    const ids = (out.json as Net[]).map((e) => e.id);
    expect(ids).toEqual(["cart", "gone", "boom"]);
    expect(out.text).toContain("POST http://shop.test/cart → 200, error in body: EUR is not available");
  });

  it("an exact code does not add body errors", () => {
    expect((readNetwork(ex, { status: "404" }).json as Net[]).map((e) => e.id)).toEqual(["gone"]);
    expect((readNetwork(ex, { status: "2xx" }).json as Net[]).map((e) => e.id)).toEqual(["ok", "cart"]);
  });

  it("the summary counts it as an error", () => {
    const s = readSummary(ex);
    expect((s.json as { counts: { errors: number } }).counts.errors).toBe(3);
    expect(s.text).toContain("error in body: EUR is not available");
  });
});
