import { describe, expect, it } from "vitest";
import { bodyError, errorEvents, eventLine, isFailedRequest, type RecordingEvent } from "../src/index.js";

type Net = Extract<RecordingEvent, { type: "network" }>;

function net(resBody: string | undefined, status: number | undefined = 200, extra: Partial<Net> = {}): Net {
  return {
    t: 1000,
    type: "network",
    id: "r1",
    method: "POST",
    url: "http://shop.test/de/product/x",
    status,
    resourceType: "Fetch",
    reqHeaders: {},
    resHeaders: {},
    ...(resBody !== undefined && { resBody }),
    ...extra,
  };
}

describe("bodyError", () => {
  it("finds a Next.js server action line with success false", () => {
    const body = '0:{"a":"$@1","f":"","b":"abc"}\n1:{"success":false,"error":null,"reason":"The currency \\"EUR\\" is not available in the current Channel"}\n';
    expect(bodyError(net(body))).toBe('The currency "EUR" is not available in the current Channel');
  });

  it("finds a GraphQL errors list", () => {
    expect(bodyError(net('{"data":null,"errors":[{"message":"Forbidden","path":["me"]}]}'))).toBe("Forbidden");
  });

  it("finds error strings and objects", () => {
    expect(bodyError(net('{"error":"invalid_price"}'))).toBe("invalid_price");
    expect(bodyError(net('{"error":{"code":42,"message":"Out of stock"}}'))).toBe("Out of stock");
    expect(bodyError(net('{"status":"error","message":"Try again"}'))).toBe("Try again");
    expect(bodyError(net('{"ok":false}'))).toBe("ok: false");
    expect(bodyError(net('[{"success":false,"message":"Nope"}]'))).toBe("Nope");
  });

  it("keeps false positives low", () => {
    expect(bodyError(net('{"error":null}'))).toBeUndefined();
    expect(bodyError(net('{"errors":[]}'))).toBeUndefined();
    expect(bodyError(net('{"success":true,"error":null,"reason":"cached"}'))).toBeUndefined();
    expect(bodyError(net('{"message":"Saved","reason":"ok"}'))).toBeUndefined();
    expect(bodyError(net('{"error":false,"errors":null}'))).toBeUndefined();
    expect(bodyError(net('{"error":""}'))).toBeUndefined();
    expect(bodyError(net('{"data":{"errors_seen":3,"lastError":"x"}}'))).toBeUndefined();
    expect(bodyError(net("<html>error</html>"))).toBeUndefined();
    expect(bodyError(net("1:I[123,[],\"error\"]"))).toBeUndefined();
    expect(bodyError(net('{"status":"ok"}'))).toBeUndefined();
  });

  it("checks only 2xx responses with a body", () => {
    expect(bodyError(net('{"error":"x"}', 500))).toBeUndefined();
    expect(bodyError(net('{"error":"x"}', 302))).toBeUndefined();
    expect(bodyError({ ...net('{"error":"x"}'), status: undefined })).toBeUndefined();
    expect(bodyError(net(undefined))).toBeUndefined();
    expect(bodyError(net('{"error":"x"}', 200, { failed: "net::ERR_ABORTED" }))).toBeUndefined();
  });

  it("shortens long messages", () => {
    const m = bodyError(net(JSON.stringify({ error: "x".repeat(400) })))!;
    expect(m.length).toBe(160);
    expect(m.endsWith("…")).toBe(true);
  });

  it("counts as a failed request and an error, with the message in the line", () => {
    const e = net('1:{"success":false,"reason":"EUR not available"}');
    expect(isFailedRequest(e)).toBe(true);
    expect(errorEvents([e, net('{"ok":true}')])).toEqual([e]);
    expect(eventLine(e, 3)).toBe("[0:01 #3] POST http://shop.test/de/product/x → 200, error in body: EUR not available (Fetch)");
  });
});
