/**
 * LookHere for Playwright Test: records each test page, keeps the failed ones.
 *
 *   import { test, expect } from "@lookhere/playwright";
 *
 * Add the reporter too: it turns each kept recording into one `.lookhere.html` file.
 *   reporter: [["list"], ["@lookhere/playwright/reporter"]]
 */
import { rmSync } from "node:fs";
import {
  test as base,
  expect,
  type Fixtures,
  type PlaywrightTestArgs,
  type PlaywrightTestOptions,
  type PlaywrightWorkerArgs,
  type PlaywrightWorkerOptions,
} from "@playwright/test";
import { recordPage, type LiveRecording } from "@lookhere/recorder";
import { ATTACHMENT } from "./core.js";

/** `retain-on-failure` (default): keep failed tests only. `on`: keep all. `off`: no recording. */
export type LookHereMode = "retain-on-failure" | "on" | "off";

export type LookHereFixtures = { lookhere: LookHereMode };

function defaultMode(): LookHereMode {
  const env = process.env.LOOKHERE_RECORD;
  return env === "on" || env === "off" || env === "retain-on-failure" ? env : "retain-on-failure";
}

let warned = false;
const warnOnce = (text: string) => {
  if (warned) return;
  warned = true;
  console.warn(`[lookhere] ${text}`);
};

/** For your own fixtures file: `export const test = base.extend(lookhereFixtures)`. */
export const lookhereFixtures: Fixtures<
  LookHereFixtures,
  object,
  PlaywrightTestArgs & PlaywrightTestOptions,
  PlaywrightWorkerArgs & PlaywrightWorkerOptions
> = {
  lookhere: [defaultMode(), { option: true }],
  page: async ({ page, lookhere, browserName }, use, testInfo) => {
    if (lookhere === "off") return use(page);
    if (browserName !== "chromium") {
      warnOnce(`Recording needs Chromium; ${browserName} tests run without it.`);
      return use(page);
    }
    let rec: LiveRecording | undefined;
    try {
      rec = await recordPage(page, {
        title: testInfo.titlePath.join(" › "),
        home: testInfo.outputPath("lookhere"),
        author: { kind: "agent", name: "LookHere CI", agent: "other" },
        kind: "bug",
        cwd: testInfo.config.rootDir,
      });
    } catch (err) {
      warnOnce(`Could not start the recording: ${err instanceof Error ? err.message : String(err)}`);
    }
    await use(page);
    if (!rec) return;
    const result = await rec.stop();
    const failed = testInfo.status !== testInfo.expectedStatus;
    if (!failed && lookhere === "retain-on-failure") {
      rmSync(result.dir, { recursive: true, force: true });
      return;
    }
    testInfo.attachments.push({ name: ATTACHMENT, contentType: "application/json", body: Buffer.from(JSON.stringify({ dir: result.dir })) });
  },
};

export const test = base.extend<LookHereFixtures>(lookhereFixtures);
export { expect };
