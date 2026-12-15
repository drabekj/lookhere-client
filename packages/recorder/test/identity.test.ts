import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  IdentityScrubber,
  collectIdentity,
  findIdentity,
  identityHidingOn,
  identityScrubber,
  identityTerms,
  readConfig,
} from "../src/index.js";

const texts = (values: string[]) => identityTerms(values).map((t) => `${t.kind}:${t.text}`);
const scrub = (values: string[]) => new IdentityScrubber(identityTerms(values));

describe("identityTerms", () => {
  it("name -> full name and each part of 3+ letters", () => {
    expect(texts(["Jane Doe"])).toEqual(expect.arrayContaining(["name:Jane Doe", "name:Jane", "name:Doe", "name:Jane%20Doe"]));
  });

  it("skips parts under 3 letters and common words", () => {
    const t = texts(["Jo van Doe"]);
    expect(t).toContain("name:Doe");
    expect(t).not.toContain("name:Jo");
    expect(t).not.toContain("name:van");
  });

  it("email -> email, local part and its pieces; URL-encoded form", () => {
    const t = texts(["jane.doe@example.com"]);
    expect(t).toEqual(
      expect.arrayContaining(["email:jane.doe@example.com", "email:jane.doe%40example.com", "name:jane.doe", "name:jane", "name:doe"]),
    );
  });

  it("common local part (info@) -> only the email", () => {
    expect(texts(["info@example.com"])).toEqual(["email:info@example.com", "email:info%40example.com"]);
  });

  it("accents -> also without accents and JSON-escaped", () => {
    const t = texts(["José Doe"]);
    expect(t).toEqual(expect.arrayContaining(["name:José", "name:Jose", "name:Jos\\u00e9"]));
  });

  it("hyphen name -> whole and each part; empty values ignored", () => {
    expect(texts(["Mary-Jane Doe", "  "])).toEqual(expect.arrayContaining(["name:Mary-Jane", "name:Mary", "name:Jane"]));
  });
});

describe("IdentityScrubber", () => {
  const s = () => scrub(["Jane Doe", "jane@example.com"]);

  it("replaces case-insensitive, email before name, and counts", () => {
    const x = s();
    expect(x.text("JANE DOE <Jane@Example.com> and doe")).toBe("[name] <[email]> and [name]");
    expect(x.count).toBe(3);
  });

  it("whole words only", () => {
    expect(s().text("Janet, Doeville, jane_doe, jane-doe")).toBe("Janet, Doeville, [name]_[name], [name]-[name]");
  });

  it("URL query and path (encoded email)", () => {
    expect(s().text("https://app.test/u/jane/x?email=jane%40example.com&q=Jane+Doe")).toBe(
      "https://app.test/u/[name]/x?email=[email]&q=[name]+[name]",
    );
  });

  it("deep: JSON body text, headers, keys; keep leaves a top-level key alone", () => {
    const ev = {
      url: "https://x.test/?who=Doe",
      reqHeaders: { "x-user": "Jane Doe" },
      resBody: '{"user":{"name":"Jane Doe","email":"jane@example.com"}}',
      byEmail: { "jane@example.com": 1 },
      author: "Jane Doe",
      n: 5,
    };
    expect(s().deep(ev, ["author"])).toEqual({
      url: "https://x.test/?who=[name]",
      reqHeaders: { "x-user": "[name]" },
      resBody: '{"user":{"name":"[name]","email":"[email]"}}',
      byEmail: { "[email]": 1 },
      author: "Jane Doe",
      n: 5,
    });
  });

  it("console text, JSON escapes and no accents", () => {
    const x = scrub(["José Doe"]);
    expect(x.text('Error for Jose: {"n":"Jos\\u00e9"}')).toBe('Error for [name]: {"n":"[name]"}');
  });

  it("no values -> empty, text unchanged", () => {
    const x = scrub([]);
    expect(x.empty).toBe(true);
    expect(x.text("Jane Doe")).toBe("Jane Doe");
  });
});

describe("findIdentity", () => {
  it("lists hits with paths and context; skips author fields", () => {
    const rec = {
      manifest: { title: "ok", author: { kind: "human", name: "Jane Doe" } },
      events: [{ type: "console", text: "hello" }, { type: "network", resBody: '{"mail":"jane@example.com"}' }],
      comments: [{ body: "Doe said hi", author: "Jane Doe" }],
    };
    const hits = findIdentity(rec, scrub(["Jane Doe", "jane@example.com"]));
    expect(hits.map((h) => [h.where, h.match])).toEqual([
      ["events[1].resBody", "jane@example.com"],
      ["comments[0].body", "Doe"],
    ]);
    expect(hits[0]!.context).toContain('"mail":"jane@example.com"');
  });
});

describe("config and collect", () => {
  let home: string;
  const env = process.env.LOOKHERE_HIDE_IDENTITY;
  afterEach(() => {
    if (home) rmSync(home, { recursive: true, force: true });
    if (env === undefined) delete process.env.LOOKHERE_HIDE_IDENTITY;
    else process.env.LOOKHERE_HIDE_IDENTITY = env;
  });
  const newHome = (config?: unknown, cloud?: unknown) => {
    home = mkdtempSync(join(tmpdir(), "lookhere-id-"));
    if (config !== undefined) writeFileSync(join(home, "config.json"), JSON.stringify(config));
    if (cloud !== undefined) writeFileSync(join(home, "cloud.json"), JSON.stringify(cloud));
    return home;
  };

  it("collects config hide values and the cloud login email", () => {
    const h = newHome({ hide: ["Jane Doe"] }, { apiUrl: "x", email: "jane@example.com" });
    const values = collectIdentity(h, {});
    expect(values).toEqual(
      expect.arrayContaining([
        { value: "Jane Doe", source: "config hide" },
        { value: "jane@example.com", source: "lookhere login" },
      ]),
    );
  });

  it("LOOKHERE_IDENTITY_AUTO=0 -> only the config hide list", () => {
    const h = newHome({ hide: ["Jane Doe"] }, { apiUrl: "x", email: "jane@example.com" });
    expect(collectIdentity(h, { LOOKHERE_IDENTITY_AUTO: "0" })).toEqual([{ value: "Jane Doe", source: "config hide" }]);
  });

  it("opt-out: hideIdentity false in config or LOOKHERE_HIDE_IDENTITY=0 -> empty scrubber", () => {
    delete process.env.LOOKHERE_HIDE_IDENTITY;
    const h = newHome({ hide: ["Jane Doe"], hideIdentity: false });
    expect(identityHidingOn(h)).toBe(false);
    expect(identityScrubber(undefined, h).empty).toBe(true);
    process.env.LOOKHERE_HIDE_IDENTITY = "0";
    rmSync(join(h, "config.json"));
    expect(identityHidingOn(h)).toBe(false);
    process.env.LOOKHERE_HIDE_IDENTITY = "1";
    expect(identityHidingOn(h)).toBe(true);
  });

  it("explicit list and false override the config", () => {
    const h = newHome({ hideIdentity: false });
    expect(identityScrubber(["Jane Doe"], h).text("Jane")).toBe("[name]");
    expect(identityScrubber(false, newHome()).empty).toBe(true);
  });

  it("bad config -> clear error", () => {
    expect(() => readConfig(newHome({ hide: "Jane" }))).toThrow(/"hide" must be an array of strings/);
  });
});
