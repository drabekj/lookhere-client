import { cp, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readRecording } from "@lookhere/format";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { cliEnv, lookhere, MAIN } from "./helpers.js";

const SAMPLE = fileURLToPath(new URL("./sample", import.meta.url));

type Content = { type: string; text?: string; data?: string; mimeType?: string };
type Result = { content: Content[]; isError?: boolean };

describe("lookhere mcp (stdio)", () => {
  let home: string;
  let id: string;
  let dir: string;
  let client: Client;

  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Result;
  const text = (r: Result) => r.content.find((c) => c.type === "text")?.text ?? "";

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-mcp-"));
    id = (JSON.parse(await readFile(join(SAMPLE, "manifest.json"), "utf8")) as { id: string }).id;
    dir = join(home, "recordings", id);
    await cp(SAMPLE, dir, { recursive: true });
    await mkdir(join(home, "tmp"));
    const env = Object.fromEntries(Object.entries(cliEnv(home, { TMPDIR: join(home, "tmp") })).filter((e): e is [string, string] => e[1] !== undefined));
    client = new Client({ name: "lookhere-test", version: "0.0.0" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [MAIN, "mcp"], env, stderr: "pipe" }));
  });

  afterAll(async () => {
    await client?.close();
    await rm(home, { recursive: true, force: true });
  });

  it("server info and the 12 tools", async () => {
    expect(client.getServerVersion()).toMatchObject({ name: "lookhere", version: pkg.version });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "read_summary", "read_console", "read_network", "read_actions", "read_marks", "read_annotations", "read_frames",
        "add_mark", "add_annotation", "add_comment", "add_skip", "set_intro",
      ].sort(),
    );
  });

  it("read tools give the same JSON as the CLI --json", async () => {
    const cases: [string, Record<string, unknown>, string[]][] = [
      ["read_summary", {}, ["summary"]],
      ["read_console", { level: "error", after: 3000, limit: 1 }, ["console", "--level", "error", "--after", "3000", "--limit", "1"]],
      ["read_network", { status: "4xx", bodies: true }, ["network", "--status", "4xx", "--bodies"]],
      ["read_network", { host: "127.0.0.1", method: "get" }, ["network", "--host", "127.0.0.1", "--method", "get"]],
      ["read_actions", {}, ["actions"]],
      ["read_marks", {}, ["marks"]],
      ["read_annotations", {}, ["annotations"]],
    ];
    for (const [tool, args, cli] of cases) {
      const r = await call(tool, { src: id, ...args });
      expect(r.isError, tool).toBeFalsy();
      const c = await lookhere(home, ["read", cli[0]!, id, ...cli.slice(1), "--json"]);
      expect(c.exitCode).toBe(0);
      expect(JSON.parse(text(r)), tool).toEqual(JSON.parse(String(c.stdout)));
    }
  });

  it("read_frames returns base64 JPEG images", async () => {
    const r = await call("read_frames", { src: SAMPLE, at: [1000, 4000] });
    expect(r.isError).toBeFalsy();
    const images = r.content.filter((c) => c.type === "image");
    expect(images).toHaveLength(2);
    for (const img of images) {
      expect(img.mimeType).toBe("image/jpeg");
      expect(Buffer.from(img.data!, "base64").subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    }
    const grid = await call("read_frames", { src: SAMPLE, overview: true });
    expect(grid.content.filter((c) => c.type === "image")).toHaveLength(1);
  });

  it("add_annotation, add_mark, add_comment write to the recording folder", async () => {
    const a = await call("add_annotation", { recording: id, atMs: 1000, rect: { x: 10, y: 20, w: 30, h: 40 }, forMs: 2000, shape: "blur" });
    expect(a.isError).toBeFalsy();
    expect(JSON.parse(text(a))).toMatchObject({ id: "a1", fromMs: 1000, toMs: 3000, shape: "blur", author: "make-sample" });
    const m = await call("add_mark", { recording: dir, atMs: 2000, label: "4. Extra" });
    expect(JSON.parse(text(m))).toMatchObject({ id: "m4", atMs: 2000, label: "4. Extra" });
    const c = await call("add_comment", { recording: id, body: "Hello", atMs: 100 });
    expect(JSON.parse(text(c))).toMatchObject({ id: "c1", body: "Hello", author: "Claude" });
    const ex = await readRecording(dir);
    expect(ex.annotations.map((x) => x.id)).toEqual(["a1"]);
    expect(ex.marks.map((x) => x.id)).toEqual(["m1", "m4", "m2", "m3"]);
    expect(ex.comments.map((x) => x.id)).toEqual(["c1"]);
  });

  it("add_skip, set_intro, add_mark with expected/actual/dull", async () => {
    const k = await call("add_skip", { recording: id, fromMs: 500, toMs: 1500, reason: "loading" });
    expect(JSON.parse(text(k))).toEqual({ id: "s1", fromMs: 500, toMs: 1500, source: "agent", reason: "loading", author: "Claude" });
    const i = await call("set_intro", { recording: id, kind: "demo" });
    expect(JSON.parse(text(i))).toEqual({ kind: "demo", intro: { text: "Demo: Load fails with 500.", durMs: 3500 } });
    const m = await call("add_mark", { recording: id, atMs: 3000, label: "5. Save", expected: "Saved", actual: "500", dull: true });
    expect(JSON.parse(text(m))).toMatchObject({ id: "m5", expected: "Saved", actual: "500", dull: true });
    const bad = await call("add_skip", { recording: id, fromMs: 2000, toMs: 1000 });
    expect(bad.isError).toBe(true);
  });

  it("a .lookhere.html file: decoded once per file (one temp folder), same JSON as the folder", async () => {
    const file = join(home, "sample.lookhere.html");
    expect((await lookhere(home, ["export", SAMPLE, "--out", file])).exitCode).toBe(0);
    const a = await call("read_summary", { src: file });
    const b = await call("read_marks", { src: file });
    await call("read_summary", { src: file });
    expect(a.isError).toBeFalsy();
    expect(JSON.parse(text(b))).toHaveLength(3);
    const dirs = (await readdir(join(home, "tmp"))).filter((d) => d.startsWith("lookhere-html-"));
    expect(dirs).toHaveLength(1);
    const frames = await call("read_frames", { src: file, at: [1000] });
    expect(frames.content.filter((c) => c.type === "image")).toHaveLength(1);
    const ro = await call("add_comment", { recording: file, body: "x" });
    expect(ro.isError).toBe(true);
    expect(text(ro)).toBe("HTML exports are read-only; use the recording folder or id.");
  });

  it("errors -> isError with the CLI error text", async () => {
    const bad = await call("read_summary", { src: "ex_nope" });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toBe("Recording ex_nope not found.");
    const sel = await call("add_annotation", { recording: id, atMs: 1, selector: "#load" });
    expect(sel.isError).toBe(true);
    expect(text(sel)).toBe("--selector needs a running recording; use --rect on a finished recording.");
    const live = await call("add_mark", { label: "x" });
    expect(live.isError).toBe(true);
    expect(text(live)).toBe("No recording is running. Start one with: lookhere record start");
    const level = await call("read_console", { src: id, level: "loud" });
    expect(level.isError).toBe(true);
    expect(text(level)).toBe('--level takes log, info, warn, error, debug, not "loud".');
  });
});
