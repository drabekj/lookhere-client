import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COMMENT_MARKER,
  failureOf,
  marksFromSteps,
  recordingFileName,
  reportMarkdown,
  uploadEntries,
  type ReportEntry,
  type StepLike,
} from "../src/playwright/core.js";
import { prNumber, runUrl, upsertPrComment } from "../src/playwright/github.js";

const PW_MESSAGE =
  '\u001b[31mError: expect(locator).toHaveText(expected) failed\u001b[39m\n\nLocator: getByTestId(\'cart-count\')\nExpected: "1"\nReceived: "0"\nTimeout: 3000ms';

const step = (title: string, category: string, at: number, o: Partial<StepLike> = {}): StepLike => ({
  title,
  category,
  startTime: new Date(1_000_000 + at),
  duration: 100,
  steps: [],
  ...o,
});

describe("failureOf", () => {
  it("reads headline, expected, received and the location", () => {
    const f = failureOf({ message: PW_MESSAGE, location: { file: "/repo/tests/cart.spec.ts", line: 8, column: 3 } }, "/repo");
    expect(f).toEqual({ headline: "expect(locator).toHaveText(expected) failed", expected: '"1"', actual: '"0"', where: "tests/cart.spec.ts:8" });
  });
  it("reads 'Expected substring' and 'Received string'", () => {
    const f = failureOf({ message: 'Error: x\nExpected substring: "Paid"\nReceived string:    "Pending"' });
    expect(f.expected).toBe('"Paid"');
    expect(f.actual).toBe('"Pending"');
  });
  it("has a headline without an error", () => {
    expect(failureOf(undefined).headline).toBe("The test failed.");
  });
});

describe("marksFromSteps", () => {
  const lines: Record<number, string> = { 5: '  await page.goto("/");', 8: '  await expect(page.getByTestId("n")).toHaveText("1");' };
  const source = (_f: string, line: number) => lines[line];
  const loc = (line: number) => ({ file: "/repo/tests/a.spec.ts", line, column: 1 });

  it("maps steps to marks on the recording clock, with code lines, and skips fixtures", () => {
    const steps = [
      step("Fixture \"page\"", "fixture", 0, { steps: [step("Create page", "pw:api", 10)] }),
      step("Navigate", "pw:api", 200, { location: loc(5) }),
      step("Open the cart", "test.step", 400, { steps: [step("Click", "pw:api", 450)] }),
      step("Expect toHaveText", "expect", 600, { duration: 3000, location: loc(8), error: { message: PW_MESSAGE, location: loc(8) } }),
    ];
    const marks = marksFromSteps(steps, 1_000_100, 5000, "/repo", source);
    expect(marks.map((m) => [m.atMs, m.label])).toEqual([
      [100, 'page.goto("/")'],
      [300, "Open the cart"],
      [350, "Click"],
      [3500, "Failed: expect(locator).toHaveText(expected) failed"],
    ]);
    expect(marks[3]).toMatchObject({ expected: '"1"', actual: '"0"', narration: 'tests/a.spec.ts:8: expect(page.getByTestId("n")).toHaveText("1")' });
  });

  it("drops steps outside the recording and caps the count", () => {
    const many = Array.from({ length: 100 }, (_, i) => step(`s${i}`, "pw:api", 100 + i));
    many.push(step("late", "pw:api", 99_999));
    const marks = marksFromSteps([step("early", "pw:api", 0), ...many], 1_000_050, 10_000);
    expect(marks[0]!.label).toBe("s0");
    expect(marks).toHaveLength(60);
  });
});

describe("recordingFileName", () => {
  it("is safe and unique", () => {
    const taken = new Set<string>();
    expect(recordingFileName(["cart.spec.ts", "Adds an item!"], 0, taken)).toBe("cart-adds-an-item.lookhere.html");
    expect(recordingFileName(["cart.spec.ts", "Adds an item!"], 0, taken)).toBe("cart-adds-an-item-2.lookhere.html");
    expect(recordingFileName(["cart.spec.ts", "Adds an item!"], 1, taken)).toBe("cart-adds-an-item-retry1.lookhere.html");
  });
});

const entry = (o: Partial<ReportEntry> = {}): ReportEntry => ({
  title: "cart.spec.ts › adds an item",
  file: "tests/cart.spec.ts",
  status: "failed",
  retry: 0,
  flaky: false,
  failure: { headline: "expect(locator).toHaveText(expected) failed", expected: '"1"', actual: '"0"', where: "tests/cart.spec.ts:8" },
  fileName: "cart-adds-an-item.lookhere.html",
  ...o,
});

describe("reportMarkdown", () => {
  it("lists failed and flaky tests with the agent prompt", () => {
    const md = reportMarkdown([entry(), entry({ title: "b | c", flaky: true, retry: 1, fileName: "b.lookhere.html" })], {
      folder: "lookhere-report",
      runUrl: "https://github.com/o/r/actions/runs/1",
    });
    expect(md.startsWith(COMMENT_MARKER)).toBe(true);
    expect(md).toContain("1 failed, 1 flaky");
    expect(md).toContain("b \\| c _(flaky: failed once, then passed)_");
    expect(md).toContain('expected `"1"`, received `"0"` `tests/cart.spec.ts:8`');
    expect(md).toContain("[lookhere-report artifact](https://github.com/o/r/actions/runs/1#artifacts)");
    expect(md).toContain("npx -y @lookhere/cli read summary lookhere-report/cart-adds-an-item.lookhere.html");
  });
  it("counts failed retries", () => {
    expect(reportMarkdown([entry({ failedTries: 2, retry: 1 })], { folder: "r" })).toContain("_(failed all 2 tries)_");
  });
  it("links share URLs and drops the download hint when all are uploaded", () => {
    const md = reportMarkdown([entry({ shareUrl: "https://lookhere.dev/r/abc" })], { folder: "lookhere-report" });
    expect(md).toContain("[▶ Open](https://lookhere.dev/r/abc)");
    expect(md).toContain("read summary https://lookhere.dev/r/abc");
    expect(md).not.toContain("Download");
    expect(md).toContain("links expire after 90 days");
  });
  it("says green when nothing failed", () => {
    expect(reportMarkdown([], { folder: "x" })).toContain("all e2e tests pass now");
  });
});

describe("uploadEntries", () => {
  const limitErr = () =>
    Object.assign(new Error("402 plan_limit: The free plan has 25 uploads per month. Upgrade: https://app.test/u"), {
      apiCode: "plan_limit",
      upgradeUrl: "https://app.test/u",
    });

  it("reporter: 3 failed tests, 402 on first upload -> 1 upload call, comment has the skip line, no throw", async () => {
    const entries = [entry(), entry({ title: "b", fileName: "b.lookhere.html" }), entry({ title: "c", fileName: "c.lookhere.html" })];
    const calls: string[] = [];
    const logs: string[] = [];
    const skipped = await uploadEntries(
      entries.map((e) => ({ entry: e, path: e.fileName })),
      async (path) => {
        calls.push(path);
        throw limitErr();
      },
      (line) => logs.push(line),
    );
    expect(calls).toHaveLength(1);
    expect(logs).toHaveLength(1);
    expect(skipped).toEqual({ message: limitErr().message, upgradeUrl: "https://app.test/u" });
    expect(entries.every((e) => e.uploadError === undefined && e.shareUrl === undefined)).toBe(true);
    const md = reportMarkdown(entries, { folder: "lookhere-report", uploadSkipped: skipped });
    expect(md).toContain("Upload skipped: free plan limit reached. Recordings are in the job artifacts. [Upgrade](https://app.test/u)");
    expect(md).toContain("Download, then double-click");
  });

  it("other upload errors: each test gets its error, the next uploads still run", async () => {
    const entries = [entry(), entry({ title: "b", fileName: "b.lookhere.html" })];
    let n = 0;
    const skipped = await uploadEntries(
      entries.map((e) => ({ entry: e, path: e.fileName })),
      async () => {
        if (n++ === 0) throw new Error("500 boom");
        return { share_url: "https://lookhere.dev/r/b" };
      },
      () => {},
    );
    expect(skipped).toBeUndefined();
    expect(entries[0]!.uploadError).toBe("500 boom");
    expect(entries[1]!.shareUrl).toBe("https://lookhere.dev/r/b");
    expect(reportMarkdown(entries, { folder: "r" })).not.toContain("Upload skipped");
  });
});

describe("GitHub", () => {
  const eventFile = () => {
    const path = join(mkdtempSync(join(tmpdir(), "lh-gh-")), "event.json");
    writeFileSync(path, JSON.stringify({ pull_request: { number: 7 } }));
    return path;
  };
  const env = () => ({ GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", GITHUB_EVENT_PATH: eventFile(), GITHUB_API_URL: "https://api.test" });

  /** A fake GitHub API: records calls, answers the comment list. */
  const fake = (comments: { id: number; body: string }[]) => {
    const calls: { method: string; url: string; body?: string }[] = [];
    const impl = (async (url: string, init: RequestInit = {}) => {
      calls.push({ method: init.method ?? "GET", url, ...(init.body ? { body: String(init.body) } : {}) });
      const data = (init.method ?? "GET") === "GET" ? comments : {};
      return new Response(JSON.stringify(data), { status: 200 });
    }) as typeof fetch;
    return { calls, impl };
  };

  it("reads the PR number and run URL", () => {
    expect(prNumber(env())).toBe(7);
    expect(prNumber({})).toBeUndefined();
    expect(runUrl({ GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "9" })).toBe("https://github.com/o/r/actions/runs/9");
  });
  it("creates a comment on the first failure", async () => {
    const f = fake([{ id: 1, body: "other" }]);
    expect(await upsertPrComment(`${COMMENT_MARKER} x`, { hasFailures: true, env: env(), fetchImpl: f.impl })).toBe("created");
    expect(f.calls.at(-1)).toMatchObject({ method: "POST", url: "https://api.test/repos/o/r/issues/7/comments" });
  });
  it("updates its own comment", async () => {
    const f = fake([{ id: 5, body: `${COMMENT_MARKER} old` }]);
    expect(await upsertPrComment(`${COMMENT_MARKER} new`, { hasFailures: false, env: env(), fetchImpl: f.impl })).toBe("updated");
    expect(f.calls.at(-1)).toMatchObject({ method: "PATCH", url: "https://api.test/repos/o/r/issues/comments/5" });
  });
  it("posts nothing on a green PR without a comment, or without a token", async () => {
    const f = fake([]);
    expect(await upsertPrComment("x", { hasFailures: false, env: env(), fetchImpl: f.impl })).toBe("skipped");
    expect(await upsertPrComment("x", { hasFailures: true, env: { ...env(), GITHUB_TOKEN: "" }, fetchImpl: f.impl })).toBe("skipped");
    expect(f.calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });
});

// The real thing: Playwright runs the demo shop tests (one fails) with the fixture and reporter.
const demo = fileURLToPath(new URL("../../../examples/ci-demo/", import.meta.url));
const PW_CLI = fileURLToPath(new URL("../../../examples/node_modules/@playwright/test/cli.js", import.meta.url));
// Needs Playwright's Chromium: npx playwright install chromium-headless-shell (or LOOKHERE_SKIP_E2E=1).
const hasBrowser = existsSync(PW_CLI);

describe.skipIf(!hasBrowser || process.env.LOOKHERE_SKIP_E2E === "1")("Playwright demo run", () => {
  it("keeps only failed tries, one .lookhere.html each, one entry per test, flaky marked", () => {
    const run = spawnSync(process.execPath, [PW_CLI, "test", "--reporter=line,@lookhere/playwright/reporter"], {
      cwd: demo,
      encoding: "utf8",
      env: { ...process.env, CI: "", GITHUB_ACTIONS: "", LOOKHERE_API_KEY: "" },
      timeout: 120_000,
    });
    expect(run.status).toBe(1);
    const report = join(demo, "lookhere-report");
    const files = readdirSync(report).sort();
    expect(files).toEqual([
      "cart-adds-the-desk-lamp-to-the-cart-retry1.lookhere.html",
      "cart-adds-the-desk-lamp-to-the-cart.lookhere.html",
      "index.md",
      "recommendations-shows-recommendations.lookhere.html",
      "summary.json",
    ]);
    const summary = JSON.parse(readFileSync(join(report, "summary.json"), "utf8")) as { tests: ReportEntry[] };
    expect(summary.tests.map((t) => [t.title, t.flaky, t.failedTries])).toEqual([
      ["cart.spec.ts › adds the desk lamp to the cart", false, 2],
      ["recommendations.spec.ts › shows recommendations", true, 1],
    ]);
    expect(summary.tests[0]!.failure).toMatchObject({ expected: '"1"', actual: '"0"', where: "tests/cart.spec.ts:8" });
    const text = execFileSync(process.execPath, [fileURLToPath(new URL("../dist/main.js", import.meta.url)), "read", "summary", join(report, files[0]!)], {
      encoding: "utf8",
    });
    expect(text).toContain("409");
    expect(text).toContain("Price changed");
    expect(text).toMatch(/Failed: expect\(locator\)\.toHaveText/);
    expect(existsSync(join(report, "index.md"))).toBe(true);
  });
});
