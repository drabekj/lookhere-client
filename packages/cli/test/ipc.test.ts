import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ipcRequest, sessionsDir, socketPath, type IpcRequest } from "@lookhere/recorder/ipc";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveIpc } from "../src/ipc.js";

describe("serveIpc annotate checks", () => {
  let home: string;
  let server: Server;
  const seen: IpcRequest[] = [];

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-ipc-"));
    await mkdir(sessionsDir(home), { recursive: true });
    server = await serveIpc(socketPath("a1b2c3d4", home), async (req) => {
      seen.push(req);
      if (req.op !== "annotate") return { ok: true };
      const rect = req.rect ?? { x: 0, y: 0, w: 1, h: 1 };
      return { ok: true, annotation: { id: "a1", fromMs: 0, toMs: req.forMs, shape: req.shape, rect, author: "agent" } };
    });
  });

  afterAll(async () => {
    server?.close();
    if (home) await rm(home, { recursive: true, force: true });
  });

  const send = (req: Record<string, unknown>) => ipcRequest("a1b2c3d4", req as unknown as IpcRequest, { home });
  const rect = { x: 1, y: 2, w: 3, h: 4 };

  it("mark: expected/actual/dull reach the handler; bad types are refused", async () => {
    expect(await send({ op: "mark", label: "x", expected: "a", actual: "b", dull: true })).toEqual({ ok: true });
    expect(seen.at(-1)).toEqual({ op: "mark", label: "x", expected: "a", actual: "b", dull: true });
    expect(await send({ op: "mark", label: "x", expected: 5 })).toEqual({ ok: false, error: "Bad request: expected must be a string" });
    expect(await send({ op: "mark", label: "x", dull: "yes" })).toEqual({ ok: false, error: "Bad request: dull must be true or false" });
  });

  it("a good rect or selector request reaches the handler", async () => {
    expect(await send({ op: "annotate", shape: "box", forMs: 3000, rect })).toMatchObject({ ok: true, annotation: { id: "a1" } });
    expect(await send({ op: "annotate", shape: "spotlight", forMs: 1, selector: "#x", text: "t", color: "#f00", atMs: 0 })).toMatchObject({
      ok: true,
    });
    expect(seen.filter((r) => r.op === "annotate")).toHaveLength(2);
  });

  it.each([
    [{ shape: "circle", forMs: 1000, rect }, "Bad request: shape must be one of box, arrow, text, blur, spotlight"],
    [{ forMs: 1000, rect }, "Bad request: shape must be one of box, arrow, text, blur, spotlight"],
    [{ shape: "box", forMs: 0, rect }, "Bad request: forMs must be a whole number > 0"],
    [{ shape: "box", forMs: 1.5, rect }, "Bad request: forMs must be a whole number > 0"],
    [{ shape: "box", rect }, "Bad request: forMs must be a whole number > 0"],
    [{ shape: "box", forMs: 1000, rect, selector: "#x" }, "Bad request: give exactly one of rect or selector"],
    [{ shape: "box", forMs: 1000 }, "Bad request: give exactly one of rect or selector"],
    [{ shape: "box", forMs: 1000, selector: "" }, "Bad request: selector must be a non-empty string"],
    [{ shape: "box", forMs: 1000, rect: { x: 0, y: 0, w: 0, h: 4 } }, "Bad request: rect needs finite x, y and w, h > 0"],
    [{ shape: "box", forMs: 1000, rect: { x: null, y: 0, w: 1, h: 4 } }, "Bad request: rect needs finite x, y and w, h > 0"],
    [{ shape: "box", forMs: 1000, rect: "1,2,3,4" }, "Bad request: rect needs finite x, y and w, h > 0"],
    [{ shape: "box", forMs: 1000, rect, atMs: -1 }, "Bad request: atMs must be a whole number >= 0"],
    [{ shape: "box", forMs: 1000, rect, text: 5 }, "Bad request: text must be a string"],
    [{ shape: "box", forMs: 1000, rect, color: 5 }, "Bad request: color must be a string"],
  ])("bad annotate %j -> %s", async (body, error) => {
    const before = seen.length;
    expect(await send({ op: "annotate", ...body })).toEqual({ ok: false, error });
    expect(seen.length).toBe(before);
  });
});
