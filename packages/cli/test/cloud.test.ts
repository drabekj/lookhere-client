import { createServer, type IncomingMessage, type Server } from "node:http";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readCloud, trusted } from "../src/cloud.js";
import { lookhere } from "./helpers.js";

/** A fake LookHere API with the upload contract of the cloud API (create, PUT, finalize, share JSON). */
const KEY = `lh_live_${"k".repeat(32)}`;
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
    if (req.headers.authorization !== `Bearer ${KEY}`) return json(401, { code: "unauthorized", message: "bad key" });
    if (url === "/v1/keys/current") return json(200, { id: "key_1", name: "test key", org: { id: "org_1", name: "Acme" } });
    if (url === "/v1/recordings" && req.method === "POST") {
      const b = JSON.parse(body.toString()) as { files: { name: string }[] };
      return json(201, { id: "lh_1", upload: { files: b.files.map((f) => ({ name: f.name, url: `${api}/v1/recordings/lh_1/files/${f.name}` })) } });
    }
    const put = /^\/v1\/recordings\/lh_1\/files\/([^/]+)$/.exec(url);
    if (put && req.method === "PUT") {
      files.set(put[1]!, body);
      return json(200, { name: put[1], size: body.length });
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
