import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appUrlOf, cloudFetch, endSentence, readCloud, trusted } from "../src/cloud.js";
import { CliError } from "../src/errors.js";
import { lookhere } from "./helpers.js";

/** A fake LookHere API with the upload contract of the cloud API (create, PUT, finalize, share JSON). */
const KEY = `lh_live_${"k".repeat(32)}`;
/** An old key: recordings scopes only, no billing scopes. */
const OLD_KEY = `lh_live_${"o".repeat(32)}`;
const BILLING = {
  plan: "free",
  seats: 1,
  interval: null,
  status: null,
  period_end: null,
  cancel_at_period_end: false,
  usage: { uploads_this_month: 3, storage_bytes: 5 * 1024 * 1024, members: 1 },
  limits: { uploads_per_month: 25, retention_days: 30, ci_retention_days: 30, max_recording_bytes: 500 * 1024 * 1024, max_storage_bytes: 2048 * 1024 * 1024, members: 1 },
  upgrade_url: "https://app.test/app/billing?upgrade=pro",
};
const checkouts: unknown[] = [];
const SAMPLE = new URL("./sample/", import.meta.url).pathname;
let server: Server;
let api = "";
const seen: { method: string; url: string; auth?: string; size: number }[] = [];
const files = new Map<string, Buffer>();

function read(req: IncomingMessage): Promise<Buffer> {
  return new Promise((ok) => {
    const parts: Buffer[] = [];
    req.on("data", (d: Buffer) => parts.push(d)).on("end", () => ok(Buffer.concat(parts)));
  });
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await read(req);
    seen.push({ method: req.method!, url: req.url!, ...(req.headers.authorization && { auth: req.headers.authorization }), size: body.length });
    const json = (status: number, v: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(v));
    const url = req.url!;
    if (url === "/r/abc/video.mp4") return res.writeHead(200, { "Content-Type": "video/mp4" }).end(files.get("video.mp4"));
    if (url.startsWith("/r/")) {
      if (req.headers.accept !== "application/json") return json(406, {});
      const rec = JSON.parse(files.get("recording.json")!.toString());
      return json(200, { recording: rec, media: { video_url: `${api}/r/abc/video.mp4` } });
    }
    if (req.headers.authorization === `Bearer ${OLD_KEY}` && url.startsWith("/v1/billing")) {
      return json(403, { code: "missing_scope", message: "This key needs the scope billing:read" });
    }
    if (url === "/v1/limit") {
      return json(402, {
        code: "plan_limit",
        message: "The free plan has 25 uploads per month. This org used 25",
        limit: "uploads_per_month",
        used: 25,
        max: 25,
        plan: "free",
        upgrade_url: "https://app.test/app/billing?upgrade=pro",
        agent_hint: "Show upgrade_url to your human.",
      });
    }
    if (url === "/v1/limit-dot") {
      return json(402, { code: "plan_limit", message: "The free plan has 2 GB of storage. This org used 2 GB.", upgrade_url: "https://app.test/app/billing?upgrade=pro" });
    }
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { code: "unauthorized", message: "bad key" });
    if (url === "/v1/keys/current") return json(200, { id: "key_1", name: "test key", org: { id: "org_1", name: "Acme" } });
    if (url === "/v1/billing") return json(200, BILLING);
    if (url === "/v1/billing/checkout" && req.method === "POST") {
      checkouts.push(JSON.parse(body.toString() || "{}"));
      return json(200, { url: "https://pay.test/checkout/1" });
    }
    if (url === "/v1/recordings" && req.method === "POST") {
      const b = JSON.parse(body.toString()) as { files: { name: string }[] };
      return json(201, { id: "lh_1", upload: { files: b.files.map((f) => ({ name: f.name, url: `${api}/v1/recordings/lh_1/files/${f.name}` })) } });
    }
    const put = /^\/v1\/recordings\/lh_1\/files\/([^/]+)$/.exec(url);
    if (put && req.method === "PUT") {
      files.set(put[1]!, body);
      return json(200, { name: put[1], size: body.length });
    }
    if (req.method === "DELETE" && (url === "/v1/shares/abc" || url === "/v1/recordings/lh_1")) return res.writeHead(204).end();
    if (req.method === "GET" && url.startsWith("/v1/recordings?")) {
      // Two pages: the share "abc" is on the second one.
      return url.includes("cursor=")
        ? json(200, { items: [{ id: "lh_1", shares: [{ id: "abc" }] }], next_cursor: null })
        : json(200, { items: [{ id: "lh_0", shares: [{ id: "zzz" }] }], next_cursor: "c2" });
    }
    if (url === "/v1/recordings/lh_1/finalize") {
      const { share } = JSON.parse(body.toString()) as { share: string };
      return json(200, { id: "lh_1", share_url: `${api}/r/abc`, visibility: share });
    }
    json(404, { code: "not_found", message: "no" });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const addr = server.address() as { port: number };
  api = `http://127.0.0.1:${addr.port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

describe("cloud config", () => {
  it("env first, then the file, then the default; the key only goes to trusted origins", () => {
    const home = mkdtempSync(join(tmpdir(), "lh-cloud-"));
    expect(readCloud(home, {})).toEqual({ apiUrl: "https://api.lookhere.dev" });
    expect(readCloud(home, { LOOKHERE_API_URL: "http://x.test/", LOOKHERE_API_KEY: "k" })).toEqual({ apiUrl: "http://x.test", apiKey: "k" });
    const c = { apiUrl: "https://api.lookhere.dev", apiKey: "k" };
    expect(trusted("https://api.lookhere.dev/v1/x", c, {})).toBe(true);
    expect(trusted("https://lookhere.dev/r/abc", c, {})).toBe(true);
    expect(trusted("https://evil.example/r/abc", c, {})).toBe(false);
  });
});

describe("lookhere login / upload / read <share url>", () => {
  const home = mkdtempSync(join(tmpdir(), "lh-cloud-cli-"));

  it("upload without login: a clear error", async () => {
    const r = await lookhere(home, ["upload", SAMPLE]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("lookhere login");
  });

  it("login with a bad key fails and saves nothing", async () => {
    const r = await lookhere(home, ["login", "--api-key", "lh_live_bad", "--api-url", api]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("401");
    expect(() => statSync(join(home, "cloud.json"))).toThrow();
  });

  it("login saves the key with mode 600", async () => {
    const r = await lookhere(home, ["login", "--api-key", KEY, "--api-url", api]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('as key "test key" (org Acme)');
    expect(statSync(join(home, "cloud.json")).mode & 0o777).toBe(0o600);
  });

  it("upload sends recording.json and the video, prints the link; default share is org", async () => {
    const r = await lookhere(home, ["upload", SAMPLE, "--folder", "Bugs"]);
    expect(r.stderr).toBe("");
    expect(String(r.stdout).trim()).toBe(`${api}/r/abc`);
    const rec = JSON.parse(files.get("recording.json")!.toString());
    expect(rec.manifest.title).toBe(JSON.parse(readFileSync(join(SAMPLE, "manifest.json"), "utf8")).title);
    expect(files.get("video.mp4")!.length).toBeGreaterThan(1000);
    const create = seen.find((s) => s.url === "/v1/recordings")!;
    expect(create.auth).toBe(`Bearer ${KEY}`);
    const fin = await lookhere(home, ["upload", SAMPLE, "--share", "--json"]);
    expect(JSON.parse(String(fin.stdout)).visibility).toBe("public");
    expect((await lookhere(home, ["upload", SAMPLE, "--share", "world"])).exitCode).toBe(1);
  });

  it("read summary and read frames take the share URL", async () => {
    const r = await lookhere(home, ["read", "summary", `${api}/r/abc`, "--json"]);
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(String(r.stdout)).title).toBe(JSON.parse(readFileSync(join(SAMPLE, "manifest.json"), "utf8")).title);
    seen.length = 0;
    files.set("video.mp4", readFileSync(join(SAMPLE, "video.mp4")));
    const f = await lookhere(home, ["read", "frames", `${api}/r/abc`, "--overview", "--json"]);
    expect(f.exitCode).toBe(0);
    expect(JSON.parse(String(f.stdout))[0].times).toHaveLength(9);
  });
});

describe("lookhere unshare / delete", () => {
  const home = mkdtempSync(join(tmpdir(), "lh-unshare-"));
  const env = (key = KEY) => ({ extraEnv: { LOOKHERE_API_URL: api, LOOKHERE_API_KEY: key } });

  it("unshare takes a share URL (also .md) or a share id and sends DELETE /v1/shares/:id", async () => {
    for (const arg of [`${api}/r/abc`, `${api}/r/abc.md`, "abc"]) {
      seen.length = 0;
      const r = await lookhere(home, ["unshare", arg, "--json"], env());
      expect(r.stderr).toBe("");
      expect(JSON.parse(String(r.stdout))).toEqual({ share_id: "abc", revoked: true });
      expect(seen).toEqual([{ method: "DELETE", url: "/v1/shares/abc", auth: `Bearer ${KEY}`, size: 0 }]);
    }
  });

  it("delete takes a cloud id; a share URL is found in the recordings list (next pages too)", async () => {
    seen.length = 0;
    const byId = await lookhere(home, ["delete", "lh_1"], env());
    expect(String(byId.stdout)).toContain("Deleted uploaded recording lh_1");
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(["DELETE /v1/recordings/lh_1"]);
    seen.length = 0;
    const byUrl = await lookhere(home, ["delete", `${api}/r/abc`, "--json"], env());
    expect(JSON.parse(String(byUrl.stdout))).toEqual({ id: "lh_1", deleted: true });
    expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual([
      "GET /v1/recordings?limit=100",
      "GET /v1/recordings?limit=100&cursor=c2",
      "DELETE /v1/recordings/lh_1",
    ]);
  });

  it("unknown share: exit 3; no key: a login hint; not a share URL: exit 1", async () => {
    const r = await lookhere(home, ["delete", `${api}/r/nope`], env());
    expect(r.exitCode).toBe(3);
    expect(String(r.stderr)).toContain("nope");
    expect((await lookhere(home, ["unshare", `${api}/r/nope`], env())).exitCode).toBe(3);
    const noKey = await lookhere(home, ["unshare", "abc"], { extraEnv: { LOOKHERE_API_URL: api } });
    expect(noKey.exitCode).toBe(1);
    expect(String(noKey.stderr)).toContain("lookhere login");
    expect((await lookhere(home, ["unshare", `${api}/app/x`], env())).exitCode).toBe(1);
  });
});

describe("plan limit and billing", () => {
  const home = mkdtempSync(join(tmpdir(), "lh-billing-"));
  const env = (key = KEY) => ({ extraEnv: { LOOKHERE_API_URL: api, LOOKHERE_API_KEY: key } });

  it("cloudFetch plan_limit message has upgrade url", async () => {
    const err = await cloudFetch(`${api}/v1/limit`, { apiUrl: api, apiKey: KEY }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    const e = err as CliError;
    expect(e.exitCode).toBe(1);
    expect(e.apiCode).toBe("plan_limit");
    expect(e.upgradeUrl).toBe("https://app.test/app/billing?upgrade=pro");
    expect(e.message).toContain("The free plan has 25 uploads per month");
    expect(e.message).toContain("Upgrade: https://app.test/app/billing?upgrade=pro");
    expect(e.message).toContain("Show upgrade_url to your human.");
  });

  it("cloudFetch adds no second dot after an API message that ends with . ! or ?", async () => {
    const err = (await cloudFetch(`${api}/v1/limit-dot`, { apiUrl: api, apiKey: KEY }).catch((e: unknown) => e)) as CliError;
    expect(err.message).toContain("This org used 2 GB. Upgrade:");
    expect(err.message).not.toContain("..");
    expect(endSentence("Done")).toBe("Done.");
    expect(endSentence("Done.")).toBe("Done.");
    expect(endSentence("Done!")).toBe("Done!");
    expect(endSentence("Done? ")).toBe("Done?");
  });

  it("app URL comes from the API URL", () => {
    expect(appUrlOf({ apiUrl: "https://api.lookhere.dev" })).toBe("https://api.lookhere.dev/app");
  });

  it("billing --json prints the API JSON; text shows plan, uploads and storage", async () => {
    const j = await lookhere(home, ["billing", "--json"], env());
    expect(j.exitCode).toBe(0);
    expect(JSON.parse(String(j.stdout))).toEqual(BILLING);
    const t = await lookhere(home, ["billing"], env());
    expect(t.stdout).toContain("Plan: free");
    expect(t.stdout).toContain("Uploads: 3/25 this month");
    expect(t.stdout).toContain("Storage: 5.0 MB of 2.0 GB");
    expect(t.stdout).toContain("lookhere upgrade");
  });

  it("billing with an old key (no billing scope): a short hint, usage exit code", async () => {
    const r = await lookhere(home, ["billing"], env(OLD_KEY));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("This key cannot read billing.");
    expect(r.stderr).toContain(`${api}/app/billing`);
  });

  it("upgrade --json prints url; --yearly --seats send the interval and seats", async () => {
    const j = await lookhere(home, ["upgrade", "--json"], env());
    expect(j.exitCode).toBe(0);
    expect(JSON.parse(String(j.stdout))).toEqual({ url: "https://pay.test/checkout/1" });
    const t = await lookhere(home, ["upgrade", "--yearly", "--seats", "3"], env());
    expect(String(t.stdout).trim()).toBe("Open this link to pay: https://pay.test/checkout/1");
    expect(checkouts.at(-1)).toEqual({ interval: "year", seats: 3 });
    expect((await lookhere(home, ["upgrade", "--seats", "x"], env())).exitCode).toBe(1);
  });

  it("upgrade with an old key: prints the billing page link, exit 0", async () => {
    const r = await lookhere(home, ["upgrade", "--json"], env(OLD_KEY));
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(String(r.stdout)).url).toBe(`${api}/app/billing?upgrade=pro`);
    const t = await lookhere(home, ["upgrade"], env(OLD_KEY));
    expect(t.stdout).toContain(`Open this link to pay: ${api}/app/billing?upgrade=pro`);
  });
});
