import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRecording, type Annotation, type Comment } from "@lookhere/format";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchChrome, type LaunchedChrome } from "../../recorder/test/chrome.js";
import { startFixture, type Fixture } from "../../recorder/test/fixture/server.js";
import { parseFor, parseRect } from "../src/commands/annotate.js";
import { addAnnotation, addComment } from "../src/core/write.js";
import { cleanupSessions, lookhere as runCli } from "./helpers.js";

const SAMPLE = fileURLToPath(new URL("./sample", import.meta.url));

async function lookhere(home: string, args: string[], extraEnv?: Record<string, string>) {
  const r = await runCli(home, args, extraEnv ? { extraEnv } : {});
  return { exitCode: r.exitCode, stdout: String(r.stdout), stderr: String(r.stderr).trim() };
}

describe("--for and --rect parsing", () => {
  it.each([
    ["1500", 1500],
    ["1500ms", 1500],
    ["3s", 3000],
    ["2.5s", 2500],
    ["0.25s", 250],
  ])("--for %s -> %i ms", (v, ms) => {
    expect(parseFor(v)).toBe(ms);
  });

  it.each(["", "0", "0s", "-1", "3m", "1.5", "s", "abc", "1.0001s"])("--for %j is refused", (v) => {
    expect(() => parseFor(v)).toThrow(/--for/);
  });

  it("--rect x,y,w,h", () => {
    expect(parseRect("10,20,30,40")).toEqual({ x: 10, y: 20, w: 30, h: 40 });
    expect(parseRect(" 1.5, 2 ,3,4")).toEqual({ x: 1.5, y: 2, w: 3, h: 4 });
    for (const bad of ["1,2,3", "1,2,3,0", "1,2,-3,4", "a,b,c,d", "1,2,3,4,5"]) expect(() => parseRect(bad)).toThrow(/--rect/);
  });
});

describe("lookhere annotate / comment on a finished recording", () => {
  let home: string;
  let id: string;
  let dir: string;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "lookhere-annotate-"));
    id = (JSON.parse(await readFile(join(SAMPLE, "manifest.json"), "utf8")) as { id: string }).id;
    dir = join(home, "recordings", id);
    await cp(SAMPLE, dir, { recursive: true });
  });

  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("annotate --recording --at 1000 --rect --for 2s writes a1 (1000 to 3000 ms), author = manifest author", async () => {
    const r = await lookhere(home, ["annotate", "--recording", id, "--at", "1000", "--rect", "10,20,30,40", "--for", "2s", "--json"]);
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    const a = JSON.parse(r.stdout) as Annotation;
    expect(a).toEqual({ id: "a1", fromMs: 1000, toMs: 3000, shape: "box", rect: { x: 10, y: 20, w: 30, h: 40 }, author: "make-sample" });
    expect((await readRecording(dir)).annotations).toEqual([a]);
  });

  it("annotate on a folder: next id a2, default --for 3s, text and color kept, text output", async () => {
    const r = await lookhere(home, [
      "annotate", "--recording", dir, "--at", "500", "--rect", "1,2,3,4", "--shape", "text", "--text", "Here", "--color", "#f00",
    ]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toMatch(/^Annotation \[\S+-\S+ a2\] text "Here" at 1,2 3x4$/);
    const ann = (await readRecording(dir)).annotations;
    expect(ann.map((a) => a.id)).toEqual(["a2", "a1"]);
    expect(ann[0]).toMatchObject({ fromMs: 500, toMs: 3500, shape: "text", text: "Here", color: "#f00" });
  });

  it("annotate --selector on a finished recording -> exit 1 with the fixed text, nothing written", async () => {
    const r = await lookhere(home, ["annotate", "--recording", id, "--at", "1000", "--selector", "#load"]);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toBe("--selector needs a running recording; use --rect on a finished recording.");
    expect((await readRecording(dir)).annotations).toHaveLength(2);
  });

  it("annotate: refusals (html, no --at, no rect, both, bad shape, past the end, not found)", async () => {
    const html = await lookhere(home, ["annotate", "--recording", join(home, "x.lookhere.html"), "--at", "1", "--rect", "1,2,3,4"]);
    expect(html.exitCode).toBe(1);
    expect(html.stderr).toBe("HTML exports are read-only; use the recording folder or id.");
    const noAt = await lookhere(home, ["annotate", "--recording", id, "--rect", "1,2,3,4"]);
    expect(noAt.exitCode).toBe(1);
    expect(noAt.stderr).toBe("--recording needs --at <ms>.");
    const none = await lookhere(home, ["annotate", "--recording", id, "--at", "1"]);
    expect(none.exitCode).toBe(1);
    expect(none.stderr).toBe("Use --rect x,y,w,h or --selector <css>.");
    const both = await lookhere(home, ["annotate", "--recording", id, "--at", "1", "--rect", "1,2,3,4", "--selector", "a"]);
    expect(both.exitCode).toBe(1);
    expect(both.stderr).toBe("Use --rect x,y,w,h or --selector <css>, not both.");
    const shape = await lookhere(home, ["annotate", "--recording", id, "--at", "1", "--rect", "1,2,3,4", "--shape", "circle"]);
    expect(shape.exitCode).toBe(1);
    expect(shape.stderr).toBe('--shape takes box, arrow, text, blur, spotlight, not "circle".');
    const late = await lookhere(home, ["annotate", "--recording", id, "--at", "9000", "--rect", "1,2,3,4"]);
    expect(late.exitCode).toBe(1);
    expect(late.stderr).toBe("--at 9000 is after the end of the recording (4480 ms).");
    const missing = await lookhere(home, ["annotate", "--recording", "ex_nope", "--at", "1", "--rect", "1,2,3,4"]);
    expect(missing.exitCode).toBe(3);
    expect(missing.stderr).toBe("Recording ex_nope not found.");
    expect((await readRecording(dir)).annotations).toHaveLength(2);
  });

  it("annotate --recording . (a relative folder) works", async () => {
    const r = await runCli(home, ["annotate", "--recording", ".", "--at", "100", "--rect", "1,1,2,2", "--json"], { cwd: dir });
    expect(String(r.stderr)).toBe("");
    expect((JSON.parse(String(r.stdout)) as Annotation).id).toBe("a3");
    const back = await lookhere(home, ["read", "annotations", dir, "--json"]);
    expect((JSON.parse(back.stdout) as Annotation[]).map((a) => a.id)).toEqual(["a3", "a2", "a1"]);
  });

  it("a session that is starting or stopping (live pid, no ping) -> refused, nothing written", async () => {
    const sessions = join(home, "sessions");
    await mkdir(sessions, { recursive: true });
    const info = { session: "cafe0001", id, dir, pid: process.pid, title: "x", cdp: "", startedAt: new Date().toISOString() };
    await writeFile(join(sessions, "cafe0001.json"), JSON.stringify(info));
    try {
      const before = await readFile(join(dir, "annotations.json"), "utf8");
      for (const target of [id, dir]) {
        const r = await lookhere(home, ["annotate", "--recording", target, "--at", "1", "--rect", "1,2,3,4"]);
        expect(r.exitCode).toBe(1);
        expect(r.stderr).toBe("Session cafe0001 is starting or stopping; try again.");
        const m = await lookhere(home, ["mark", "x", "--recording", target, "--at", "1"]);
        expect(m.exitCode).toBe(1);
        expect(m.stderr).toBe("Session cafe0001 is starting or stopping; try again.");
      }
      expect(await readFile(join(dir, "annotations.json"), "utf8")).toBe(before);
    } finally {
      await rm(join(sessions, "cafe0001.json"), { force: true });
    }
  });

  it("annotate without a session: exit 1 (none running); --session of an unknown one: exit 3", async () => {
    const none = await lookhere(home, ["annotate", "--selector", "#load"]);
    expect(none.exitCode).toBe(1);
    expect(none.stderr).toBe("No recording is running. Start one with: lookhere record start");
    const unknown = await lookhere(home, ["annotate", "--selector", "#load", "--session", "deadbeef"]);
    expect(unknown.exitCode).toBe(3);
    expect(unknown.stderr).toBe("Session deadbeef is not running.");
  });

  it("comment writes c1 (author from $LOOKHERE_AUTHOR), then c2 (default Claude, --author wins)", async () => {
    const r = await lookhere(home, ["comment", "Looks like a race", "--recording", id, "--at", "1200", "--json"], { LOOKHERE_AUTHOR: "Jan" });
    expect(r.stderr).toBe("");
    expect(r.exitCode).toBe(0);
    const c = JSON.parse(r.stdout) as Comment;
    expect(c).toMatchObject({ id: "c1", atMs: 1200, body: "Looks like a race", author: "Jan" });
    expect(Number.isNaN(Date.parse(c.createdAt))).toBe(false);
    const d = await lookhere(home, ["comment", "No time", "--recording", dir]);
    expect(d.exitCode).toBe(0);
    expect(d.stdout.trim()).toBe("Comment c2 by Claude");
    const e = await lookhere(home, ["comment", "Named", "--recording", id, "--author", "Eve", "--json"], { LOOKHERE_AUTHOR: "Jan" });
    expect((JSON.parse(e.stdout) as Comment).author).toBe("Eve");
    const all = (await readRecording(dir)).comments;
    expect(all.map((x) => [x.id, x.author])).toEqual([["c1", "Jan"], ["c2", "Claude"], ["c3", "Eve"]]);
    expect(all[1]!.atMs).toBeUndefined();
  });

  it("the old --exhibit flag and $EXHIBIT_AUTHOR still work (hidden in --help)", async () => {
    const c = await lookhere(home, ["comment", "Old flag", "--exhibit", id, "--json"], { EXHIBIT_AUTHOR: "Old" });
    expect(c.exitCode).toBe(0);
    expect((JSON.parse(c.stdout) as Comment).author).toBe("Old");
    const a = await lookhere(home, ["annotate", "--exhibit", id, "--at", "10", "--rect", "1,2,3,4", "--json"]);
    expect(a.exitCode).toBe(0);
    const help = await lookhere(home, ["comment", "--help"]);
    expect(help.stdout).toContain("--recording <id>");
    expect(help.stdout).not.toContain("--exhibit");
  });

  it("comment refusals: html, not found, no --recording, past the end", async () => {
    const html = await lookhere(home, ["comment", "x", "--recording", join(home, "x.lookhere.html")]);
    expect(html.exitCode).toBe(1);
    expect(html.stderr).toBe("HTML exports are read-only; use the recording folder or id.");
    expect((await lookhere(home, ["comment", "x", "--recording", "ex_nope"])).exitCode).toBe(3);
    expect((await lookhere(home, ["comment", "x", "--recording", "./nope"])).exitCode).toBe(3);
    expect((await lookhere(home, ["comment", "x"])).exitCode).toBe(1);
    const late = await lookhere(home, ["comment", "x", "--recording", id, "--at", "9000"]);
    expect(late.exitCode).toBe(1);
    expect(late.stderr).toBe("--at 9000 is after the end of the recording (4480 ms).");
  });
  it("parallel writes in one process get distinct ids (no lost write)", async () => {
    const before = (await readRecording(dir)).comments.length;
    const cs = await Promise.all(Array.from({ length: 8 }, (_, i) => addComment(home, id, { body: `p${i}` })));
    const as = await Promise.all(
      Array.from({ length: 5 }, (_, i) => addAnnotation(home, { recording: id }, { shape: "box", forMs: 100, atMs: i, rect: { x: 1, y: 1, w: 1, h: 1 } })),
    );
    expect(new Set(cs.map((c) => c.id)).size).toBe(8);
    expect(new Set(as.map((a) => a.id)).size).toBe(5);
    const ex = await readRecording(dir);
    expect(ex.comments).toHaveLength(before + 8);
    expect(existsSync(join(dir, ".write.lock"))).toBe(false);
  });

  it("parallel writes from several processes get distinct ids", async () => {
    const before = (await readRecording(dir)).annotations.length;
    const rs = await Promise.all(
      Array.from({ length: 4 }, (_, i) => lookhere(home, ["annotate", "--recording", id, "--at", String(10 + i), "--rect", "1,1,1,1", "--json"])),
    );
    for (const r of rs) expect(r.exitCode).toBe(0);
    expect(new Set(rs.map((r) => (JSON.parse(r.stdout) as Annotation).id)).size).toBe(4);
    expect((await readRecording(dir)).annotations).toHaveLength(before + 4);
  });

});

describe("lookhere annotate on a running recording", () => {
  let fixture: Fixture;
  let home: string;
  let chrome: LaunchedChrome | undefined;

  beforeAll(async () => {
    [fixture, home] = await Promise.all([startFixture(), mkdtemp(join(tmpdir(), "lookhere-annotate-live-"))]);
  });

  afterAll(async () => {
    await cleanupSessions(home);
    await chrome?.close();
    await fixture?.close();
    await rm(home, { recursive: true, force: true });
  }, 90_000);

  it("--rect and --selector go to the session; --recording <id> routes live too; saved on stop", async () => {
    chrome = await launchChrome({ timeoutMs: 30_000 });
    const start = await lookhere(home, ["record", "start", "--cdp", String(chrome.port), "--title", "Live", "--url", fixture.url, "--json"]);
    expect(start.exitCode).toBe(0);
    const s = JSON.parse(start.stdout) as { session: string; id: string; dir: string };
    const rect = await lookhere(home, ["annotate", "--rect", "10,20,30,40", "--for", "1s", "--json"]);
    expect(rect.stderr).toBe("");
    expect(rect.exitCode).toBe(0);
    const a = JSON.parse(rect.stdout) as Annotation;
    expect(a).toMatchObject({ id: "a1", shape: "box", rect: { x: 10, y: 20, w: 30, h: 40 } });
    expect(a.toMs - a.fromMs).toBe(1000);
    const sel = await lookhere(home, ["annotate", "--selector", "#load", "--shape", "spotlight", "--session", s.session, "--json"]);
    expect(sel.stderr).toBe("");
    expect(sel.exitCode).toBe(0);
    const b = JSON.parse(sel.stdout) as Annotation;
    expect(b).toMatchObject({ id: "a2", shape: "spotlight", selector: "#load" });
    expect(b.rect.w).toBeGreaterThan(0);
    const byId = await lookhere(home, ["annotate", "--recording", s.id, "--selector", "#crash", "--json"]);
    expect(byId.stderr).toBe("");
    expect((JSON.parse(byId.stdout) as Annotation).id).toBe("a3");
    const miss = await lookhere(home, ["annotate", "--selector", "#nope"]);
    expect(miss.exitCode).toBe(1);
    expect(miss.stderr).toBe('No element matches "#nope".');
    expect((await lookhere(home, ["record", "stop", s.session, "--json"])).exitCode).toBe(0);
    expect((await readRecording(s.dir)).annotations.map((x) => x.id)).toEqual(["a1", "a2", "a3"]);
  });
});
