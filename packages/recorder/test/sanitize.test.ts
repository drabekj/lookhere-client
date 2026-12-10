import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_RULES, Sanitizer, isSensitiveInput, loadRules } from "../src/sanitize.js";

describe("Sanitizer.headers", () => {
  it("redacts authorization and counts it", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.headers({ Authorization: "Bearer abc", Accept: "x" })).toEqual({
      Authorization: "[redacted]",
      Accept: "x",
    });
    expect(s.report.headers).toBe(1);
  });

  it("redacts api key, csrf and other token-like headers", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(
      s.headers({ "x-api-key": "a", "X-CSRFToken": "b", "X-Amz-Signature": "c", "Content-Type": "d", ":authority": "h" }),
    ).toEqual({
      "x-api-key": "[redacted]",
      "X-CSRFToken": "[redacted]",
      "X-Amz-Signature": "[redacted]",
      "Content-Type": "d",
      ":authority": "h",
    });
  });

  it("redacts x-*-token headers", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.headers({ "x-csrf-token": "t", "X-Auth-Token": "u" })).toEqual({
      "x-csrf-token": "[redacted]",
      "X-Auth-Token": "[redacted]",
    });
  });
});

describe("Sanitizer.url", () => {
  it("redacts sensitive query params", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.url("https://a.com/cb?code=123&page=2")).toBe("https://a.com/cb?code=%5Bredacted%5D&page=2");
    expect(s.report.params).toBe(1);
  });

  it("leaves urls without sensitive params unchanged", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.url("https://a.com/x?page=2&q=a%20b")).toBe("https://a.com/x?page=2&q=a%20b");
    expect(s.url("not a url")).toBe("not a url");
  });

  it("redacts params in relative urls", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.url("/cb?code=1&page=2")).toBe("/cb?code=%5Bredacted%5D&page=2");
    expect(s.url("/cb#access_token=a")).toBe("/cb#access_token=%5Bredacted%5D");
    expect(s.report.params).toBe(2);
  });

  it("redacts tokens in a fragment", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.url("https://a.com/cb#access_token=abc&state=1")).toBe(
      "https://a.com/cb#access_token=%5Bredacted%5D&state=1",
    );
  });

  it("matches keys case-insensitively and by token-like words", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.url("https://a.com/?Access_Token=1&tokens=2&page=3")).toBe(
      "https://a.com/?Access_Token=%5Bredacted%5D&tokens=%5Bredacted%5D&page=3",
    );
  });

  it("redacts auth_token and access-token params", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.url("https://a.com/x?auth_token=s1&access-token=s2&q=1")).toBe(
      "https://a.com/x?auth_token=%5Bredacted%5D&access-token=%5Bredacted%5D&q=1",
    );
    expect(s.report.params).toBe(2);
  });

  it("redacts the query of a hash route", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.url("https://a.com/app#/route?token=abc&tab=2")).toBe(
      "https://a.com/app#/route?token=%5Bredacted%5D&tab=2",
    );
    expect(s.url("/app#/route?token=abc")).toBe("/app#/route?token=%5Bredacted%5D");
    expect(s.url("https://a.com/app#/route?tab=2")).toBe("https://a.com/app#/route?tab=2");
  });
});

describe("Sanitizer.body", () => {
  it("redacts nested JSON keys", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    const out = JSON.parse(
      s.body('{"user":"j","password":"p","nested":{"api_key":"k"}}', "application/json"),
    );
    expect(out.password).toBe("[redacted]");
    expect(out.nested.api_key).toBe("[redacted]");
    expect(out.user).toBe("j");
    expect(s.report.bodyKeys).toBe(2);
  });

  it("redacts keys inside JSON arrays", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    const out = JSON.parse(s.body('[{"token":"a"},{"x":1}]', "application/json; charset=utf-8"));
    expect(out).toEqual([{ token: "[redacted]" }, { x: 1 }]);
  });

  it("redacts form bodies", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.body("password=p&x=1", "application/x-www-form-urlencoded")).toBe(
      "password=%5Bredacted%5D&x=1",
    );
    expect(s.report.bodyKeys).toBe(1);
  });

  it("redacts JSON sent as text/plain", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(JSON.parse(s.body('{"password":"p"}', "text/plain;charset=UTF-8")).password).toBe("[redacted]");
  });

  it("redacts camelCase and snake_case secret keys", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    const out = JSON.parse(
      s.body(
        '{"accessToken":"s1","refreshToken":"s2","clientSecret":"s3","auth_token":"s4","author":"Jan","name":"n"}',
        "application/json",
      ),
    );
    expect(out).toEqual({
      accessToken: "[redacted]",
      refreshToken: "[redacted]",
      clientSecret: "[redacted]",
      auth_token: "[redacted]",
      author: "Jan",
      name: "n",
    });
  });

  it("redacts the login response key", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(JSON.parse(s.body('{"key":"0123abcd","domain":"x.example.app"}', "application/json"))).toEqual({
      key: "[redacted]",
      domain: "x.example.app",
    });
  });

  it("redacts multipart parts by name", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    const b = "----WebKitFormBoundaryAbc";
    const body = [
      `--${b}`,
      'Content-Disposition: form-data; name="username"',
      "",
      "jan",
      `--${b}`,
      'Content-Disposition: form-data; name="password"',
      "",
      "hunter2",
      `--${b}--`,
      "",
    ].join("\r\n");
    const out = s.body(body, `multipart/form-data; boundary=${b}`);
    expect(out).not.toContain("hunter2");
    expect(out).toContain("jan");
    expect(out).toContain('name="password"\r\n\r\n[redacted]\r\n');
    expect(s.report.bodyKeys).toBe(1);
    // No boundary in the mime: read it from the first line.
    expect(new Sanitizer(DEFAULT_RULES).body(body, "multipart/form-data")).not.toContain("hunter2");
    // A server that echoes the form under another mime type.
    expect(new Sanitizer(DEFAULT_RULES).body(body, "application/json")).not.toContain("hunter2");
  });

  it("returns non-JSON text unchanged", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    expect(s.body("hello password=p", "text/plain")).toBe("hello password=p");
    expect(s.body("{broken", "application/json")).toBe("{broken");
  });
});

describe("Sanitizer defaults: no over-redaction of harmless names", () => {
  it("keeps token_owner, token_type and www-authenticate; still redacts real secrets", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    const body = JSON.stringify({
      token_owner: "https://x.example.app/api/v1/users/1",
      tokenType: "Bearer",
      token: "t1",
      access_token: "t2",
      tokenOwnerToken: "t3",
      tokenTypeSecret: "t4",
    });
    expect(JSON.parse(s.body(body, "application/json"))).toEqual({
      token_owner: "https://x.example.app/api/v1/users/1",
      tokenType: "Bearer",
      token: "[redacted]",
      access_token: "[redacted]",
      tokenOwnerToken: "[redacted]",
      tokenTypeSecret: "[redacted]",
    });
    expect(s.headers({ "WWW-Authenticate": 'Bearer realm="x"', "Proxy-Authenticate": "Basic", Authorization: "a" })).toEqual({
      "WWW-Authenticate": 'Bearer realm="x"',
      "Proxy-Authenticate": "Basic",
      Authorization: "[redacted]",
    });
  });
});

describe("Sanitizer.report", () => {
  it("counts inputs", () => {
    const s = new Sanitizer(DEFAULT_RULES);
    s.countInput();
    expect(s.report).toEqual({ headers: 0, params: 0, bodyKeys: 0, inputs: 1 });
  });
});

describe("isSensitiveInput", () => {
  it("detects sensitive fields", () => {
    expect(isSensitiveInput({ type: "password" })).toBe(true);
    expect(isSensitiveInput({ name: "card_number" })).toBe(true);
    expect(isSensitiveInput({ autocomplete: "one-time-code" })).toBe(true);
    expect(isSensitiveInput({ type: "text", name: "email" })).toBe(false);
  });
});

describe("loadRules", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("returns defaults without a rules file", async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-rules-"));
    expect(loadRules(dir)).toEqual(DEFAULT_RULES);
  });

  it("reads the old exhibit.sanitize.json when lookhere.sanitize.json is not there; the new file wins", async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-rules-"));
    await writeFile(join(dir, "exhibit.sanitize.json"), JSON.stringify({ dropHosts: ["old.example"] }));
    expect(loadRules(dir).dropHosts).toEqual(["old.example"]);
    await writeFile(join(dir, "lookhere.sanitize.json"), JSON.stringify({ dropHosts: ["new.example"] }));
    expect(loadRules(dir).dropHosts).toEqual(["new.example"]);
    await writeFile(join(dir, "lookhere.sanitize.json"), "{");
    expect(() => loadRules(dir)).toThrow(/^lookhere\.sanitize\.json: invalid JSON/);
  });

  it("merges lookhere.sanitize.json", async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-rules-"));
    await writeFile(
      join(dir, "lookhere.sanitize.json"),
      JSON.stringify({ dropHosts: ["sentry.io"], keys: ["otp"], headers: ["x-api-key"] }),
    );
    const rules = loadRules(dir);
    expect(rules.dropHosts).toEqual(["sentry.io"]);
    expect(rules.keys).toContain("otp");
    expect(rules.keys).toContain("password");
    expect(rules.headers).toContain("x-api-key");
    expect(rules.headers).toContain("authorization");
    const s = new Sanitizer(rules);
    expect(s.headers({ "X-Api-Key": "k" })).toEqual({ "X-Api-Key": "[redacted]" });
  });

  it("applies regexes to keys, header names and param names", async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-rules-"));
    await writeFile(join(dir, "lookhere.sanitize.json"), JSON.stringify({ regexes: ["^x-tenant$", "^ssn_"] }));
    const s = new Sanitizer(loadRules(dir));
    expect(s.headers({ "X-Tenant": "t", Accept: "a" })).toEqual({ "X-Tenant": "[redacted]", Accept: "a" });
    expect(s.url("https://a.com/?ssn_full=1&q=2")).toBe("https://a.com/?ssn_full=%5Bredacted%5D&q=2");
    expect(JSON.parse(s.body('{"ssn_last4":"1234","q":1}', "application/json"))).toEqual({ ssn_last4: "[redacted]", q: 1 });
  });

  it("allow removes default keys and headers (e.g. Jira issue key)", async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-rules-"));
    await writeFile(
      join(dir, "lookhere.sanitize.json"),
      JSON.stringify({ allow: { keys: ["key", "code"], headers: ["sid"] } }),
    );
    const s = new Sanitizer(loadRules(dir));
    expect(JSON.parse(s.body('{"key":"DEMO-1","token":"t","password":"p"}', "application/json"))).toEqual({
      key: "DEMO-1",
      token: "[redacted]",
      password: "[redacted]",
    });
    expect(s.url("https://a.com/?code=1&otp=2")).toBe("https://a.com/?code=1&otp=%5Bredacted%5D");
    expect(s.headers({ Sid: "h", "X-Auth-Token": "t" })).toEqual({
      Sid: "h",
      "X-Auth-Token": "[redacted]",
    });
  });

  it("allow cannot remove authorization or cookie headers", async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-rules-"));
    await writeFile(join(dir, "lookhere.sanitize.json"), JSON.stringify({ allow: { headers: ["Cookie"] } }));
    expect(() => loadRules(dir)).toThrow(/allow.*cookie/i);
  });

  it.each([
    [{ keys: ["access_token"] }, /allow\.keys.*access_token/],
    [{ keys: ["clientSecret"] }, /allow\.keys.*clientSecret/],
    [{ headers: ["x-api-key"] }, /allow\.headers.*x-api-key/],
    [{ headers: ["X-CSRFToken"] }, /allow\.headers.*X-CSRFToken/],
  ])("allow cannot remove token-like names %j", async (allow, err) => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-rules-"));
    await writeFile(join(dir, "lookhere.sanitize.json"), JSON.stringify({ allow }));
    expect(() => loadRules(dir)).toThrow(err);
  });

  it("Sanitizer built in code also rejects token-like allow entries", () => {
    expect(() => new Sanitizer({ ...DEFAULT_RULES, allow: { keys: ["access_token"], headers: [] } })).toThrow(
      /allow\.keys/,
    );
    expect(() => new Sanitizer({ ...DEFAULT_RULES, allow: { keys: [], headers: ["x-api-key"] } })).toThrow(
      /allow\.headers/,
    );
  });

  it("rejects a bad allow shape", async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-rules-"));
    await writeFile(join(dir, "lookhere.sanitize.json"), JSON.stringify({ allow: { keys: "key" } }));
    expect(() => loadRules(dir)).toThrow(/allow\.keys/);
  });

  it("rejects an invalid regex", async () => {
    dir = await mkdtemp(join(tmpdir(), "lookhere-rules-"));
    await writeFile(join(dir, "lookhere.sanitize.json"), JSON.stringify({ regexes: ["("] }));
    expect(() => loadRules(dir)).toThrow(/regexes/);
  });
});
