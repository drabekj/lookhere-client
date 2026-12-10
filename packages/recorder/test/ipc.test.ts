import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { annotate, ipcRequest, mark, sessionsDir, socketPath } from "../src/ipc.js";

describe("ipc client", () => {
  let home: string | undefined;
  let server: Server | undefined;
  const env = process.env.LOOKHERE_SESSION;

  afterEach(async () => {
    server?.close();
    if (home) await rm(home, { recursive: true, force: true });
    if (env === undefined) delete process.env.LOOKHERE_SESSION;
    else process.env.LOOKHERE_SESSION = env;
  });

  it("socketPath is <home>/sessions/<session>.sock", () => {
    expect(socketPath("a1b2c3d4", "/h")).toBe("/h/sessions/a1b2c3d4.sock");
  });

  it("mark() without $LOOKHERE_SESSION rejects with a hint", async () => {
    delete process.env.LOOKHERE_SESSION;
    await expect(mark("x")).rejects.toThrow("lookhere record run");
  });

  it("annotate() without $LOOKHERE_SESSION rejects with a hint", async () => {
    delete process.env.LOOKHERE_SESSION;
    await expect(annotate({ shape: "box", rect: { x: 0, y: 0, w: 1, h: 1 } })).rejects.toThrow("lookhere record run");
  });

  it("annotate() sends forMs 3000 by default and returns the annotation", async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-ipc-"));
    await mkdir(sessionsDir(home), { recursive: true });
    const seen: unknown[] = [];
    const annotation = { id: "a1", fromMs: 0, toMs: 3000, shape: "box", rect: { x: 0, y: 0, w: 1, h: 1 }, author: "agent" };
    server = createServer((sock) => {
      sock.setEncoding("utf8");
      sock.on("data", (d: string) => {
        seen.push(JSON.parse(d.trim()));
        sock.end(`${JSON.stringify({ ok: true, annotation })}\n`);
      });
    });
    await new Promise<void>((r) => server!.listen(socketPath("a1b2c3d4", home), r));
    process.env.LOOKHERE_SESSION = "a1b2c3d4";
    const prevHome = process.env.LOOKHERE_HOME;
    process.env.LOOKHERE_HOME = home;
    try {
      expect(await annotate({ shape: "box", selector: "#x" })).toEqual(annotation);
    } finally {
      if (prevHome === undefined) delete process.env.LOOKHERE_HOME;
      else process.env.LOOKHERE_HOME = prevHome;
    }
    expect(seen).toEqual([{ op: "annotate", shape: "box", selector: "#x", forMs: 3000 }]);
  });

  it("no socket -> rejects with ENOENT", async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-ipc-"));
    await expect(ipcRequest("deadbeef", { op: "ping" }, { home })).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("sends one JSON line and reads one JSON line", async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-ipc-"));
    await mkdir(sessionsDir(home), { recursive: true });
    const seen: unknown[] = [];
    server = createServer((sock) => {
      sock.setEncoding("utf8");
      sock.on("data", (d: string) => {
        seen.push(JSON.parse(d.trim()));
        sock.end(`${JSON.stringify({ ok: true, mark: { id: "m1", atMs: 5, label: "x", author: "agent" } })}\n`);
      });
    });
    await new Promise<void>((r) => server!.listen(socketPath("a1b2c3d4", home), r));
    const res = await ipcRequest("a1b2c3d4", { op: "mark", label: "x" }, { home });
    expect(seen).toEqual([{ op: "mark", label: "x" }]);
    expect(res).toMatchObject({ ok: true, mark: { id: "m1" } });
  });
});
