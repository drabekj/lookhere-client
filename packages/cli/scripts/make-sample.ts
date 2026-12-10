/**
 * Records the recorder fixture page into test/sample/ (see make-sample.mjs).
 *
 * Steps: click Load (/api/ok 200, /api/fail 500), type an email and a password, POST
 * /api/save (404, bodies read), a console error, an uncaught exception, 3 marks. Headless Chrome with a temp profile and a temp home.
 *
 * Stable output: the fixture runs on a random port, so every `127.0.0.1:<port>` in the text
 * files is rewritten to the fixed origin `127.0.0.1:4173` before the files are written.
 * Other volatile values (id, createdAt, t, durations, browser version) stay as recorded: the
 * sample is committed, so tests see the same values until someone runs this script again.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readRecording } from "@lookhere/format";
import { startRecording } from "@lookhere/recorder";
import { chromium } from "playwright-core";
import { launchChrome } from "../../recorder/test/chrome.js";
import { startFixture } from "../../recorder/test/fixture/server.js";

const OUT = fileURLToPath(new URL("../test/sample/", import.meta.url));
const FIXED_ORIGIN = "127.0.0.1:4173";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const home = await mkdtemp(join(tmpdir(), "lookhere-sample-"));
const fixture = await startFixture();
const chrome = await launchChrome();
try {
  const rec = await startRecording({
    cdp: String(chrome.port),
    title: "Load fails with 500",
    url: fixture.url,
    home,
    author: { kind: "agent", name: "make-sample" },
  });
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${chrome.port}`);
  const page = browser.contexts()[0]!.pages()[0]!;
  await page.waitForLoadState("load");
  await sleep(800);

  await page.click("#load");
  await page.locator("#out").filter({ hasText: "fail=500" }).waitFor();
  rec.addMark({ label: "1. Load data", narration: "Click Load. The second request fails with 500." });
  await sleep(800);

  await page.locator("#email").pressSequentially("jane@example.com", { delay: 30 });
  await page.locator("#pw").pressSequentially("hunter2", { delay: 30 });
  // A failed request whose bodies are read (the fixture never reads the /api/fail body).
  await page.evaluate(() =>
    fetch("/api/save", { method: "POST", headers: { "content-type": "application/json" }, body: '{"draft":true}' }).then((r) => r.text()),
  );
  rec.addMark({ label: "2. Fill login", narration: "Type the email and the password. Save fails with 404." });
  await sleep(800);

  await page.evaluate(() => console.error("Load failed: /api/fail returned 500"));
  await page.click("#crash");
  rec.addMark({ label: "3. Crash", narration: "Click Crash. The page throws." });
  await sleep(1000);

  await browser.close();
  const res = await rec.stop();
  if (res.incomplete) throw new Error("the sample recording is incomplete");

  const port = new URL(fixture.url).host;
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  for (const f of readdirSync(res.dir)) {
    const src = join(res.dir, f);
    if (f.endsWith(".mp4")) {
      copyFileSync(src, join(OUT, f));
    } else {
      let text = readFileSync(src, "utf8").replaceAll(port, FIXED_ORIGIN);
      if (f === "manifest.json") {
        const m = JSON.parse(text);
        m.links.jira = ["https://example.atlassian.net/browse/DEMO-1"];
        text = `${JSON.stringify(m, null, 2)}\n`;
      }
      writeFileSync(join(OUT, f), text);
    }
  }
  await readRecording(OUT); // still valid after the rewrite
  const video = join(OUT, "video.mp4");
  console.log(`sample: ${OUT} (${res.durationMs} ms, video ${existsSync(video) ? statSync(video).size : 0} bytes)`);
} finally {
  await chrome.close();
  await fixture.close();
  rmSync(home, { recursive: true, force: true });
}
