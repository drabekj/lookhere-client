import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lookhere as runCli } from "./helpers.js";

const SAMPLE = fileURLToPath(new URL("./sample", import.meta.url));

describe("identity hiding (hide, export and upload check)", () => {
  let home: string;
  let rec: string;
  const cli = async (args: string[], extraEnv: Record<string, string> = {}) => {
    const r = await runCli(home, args, { cwd: home, extraEnv });
    return { exitCode: r.exitCode, stdout: String(r.stdout), stderr: String(r.stderr) };
  };

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-identity-"));
    rec = join(home, "rec");
    await cp(SAMPLE, rec, { recursive: true });
    const comment = { id: "c1", body: "Seen by Jane Doe", author: "Jane Doe", createdAt: "2026-01-01T00:00:00.000Z" };
    await writeFile(join(rec, "comments.json"), JSON.stringify([comment]));
  });

  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("hide add / list / remove keep the config.json hide list", async () => {
    expect((await cli(["hide", "add", "Jane Doe"])).exitCode).toBe(0);
    expect((await cli(["hide", "add", "jane doe"])).exitCode).toBe(0); // same value, not added twice
    expect((await cli(["hide", "add", "jdoe@example.com"])).exitCode).toBe(0);
    const config = JSON.parse(await readFile(join(home, "config.json"), "utf8")) as { hide: string[] };
    expect(config.hide).toEqual(["Jane Doe", "jdoe@example.com"]);
    const list = JSON.parse((await cli(["hide", "list", "--json"])).stdout) as { on: boolean; values: { value: string; source: string }[] };
    expect(list.on).toBe(true);
    expect(list.values).toEqual(expect.arrayContaining([{ value: "Jane Doe", source: "config hide" }]));
    expect((await cli(["hide", "remove", "jdoe@example.com"])).exitCode).toBe(0);
    expect((await cli(["hide", "remove", "nobody"])).exitCode).toBe(3);
  });

  it("export with the name in a comment -> stops, says what and where; --allow-identity goes on", async () => {
    const out = join(home, "x.lookhere.html");
    const r = await cli(["export", rec, "--out", out]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('"Jane Doe" in comments[0].body: Seen by Jane Doe');
    expect(r.stderr).toContain("Not exported");
    expect(r.stderr).toContain("--allow-identity");
    const ok = await cli(["export", rec, "--out", out, "--allow-identity"]);
    expect(ok.exitCode).toBe(0);
    expect(ok.stderr).toContain("Going on (--allow-identity).");
  });

  it("upload with the name in a comment -> stops before any request", async () => {
    const env = { LOOKHERE_API_KEY: "lh_test", LOOKHERE_API_URL: "http://127.0.0.1:9" };
    const r = await cli(["upload", rec], env);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("Not uploaded: your name or email is in the recording");
    const allowed = await cli(["upload", rec, "--allow-identity"], env);
    expect(allowed.stderr).not.toContain("Not uploaded");
    expect(allowed.stderr).toContain("Cannot reach");
  });

  it("recorder hid hits -> note that the video is not changed", async () => {
    const m = JSON.parse(await readFile(join(rec, "manifest.json"), "utf8")) as { sanitizer: Record<string, number> };
    m.sanitizer.identity = 4;
    await writeFile(join(rec, "manifest.json"), JSON.stringify(m));
    const r = await cli(["export", rec, "--out", join(home, "y.lookhere.html"), "--allow-identity"]);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain("replaced your name or email 4 time(s)");
    expect(r.stderr).toContain("The video is not changed");
  });

  it("hide off (or LOOKHERE_HIDE_IDENTITY=0) -> no check", async () => {
    expect((await cli(["export", rec, "--out", join(home, "z.lookhere.html")], { LOOKHERE_HIDE_IDENTITY: "0" })).exitCode).toBe(0);
    expect((await cli(["hide", "off"])).exitCode).toBe(0);
    const r = await cli(["export", rec, "--out", join(home, "z.lookhere.html")]);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain("Jane Doe");
    expect((await cli(["hide", "on"])).exitCode).toBe(0);
  });
});
