/** Pure helpers for the Playwright fixture and reporter (no Playwright import, so tests stay light). */

/** Test attachment from the fixture to the reporter: `{ dir }` of the recording folder. */
export const ATTACHMENT = "lookhere-recording";

/** The parts of a Playwright `TestStep` that we use. */
export type StepLike = {
  title: string;
  category: string;
  startTime: Date;
  duration: number;
  error?: ErrorLike;
  location?: { file: string; line: number; column: number };
  steps: StepLike[];
};

/** Source line of a step (`page.getByRole(...).click()`), or undefined. */
export type SourceLine = (file: string, line: number) => string | undefined;

/** The parts of a Playwright `TestError` that we use. */
export type ErrorLike = {
  message?: string;
  location?: { file: string; line: number; column: number };
};

export type MarkLike = { atMs: number; label: string; expected?: string; actual?: string; narration?: string };

export type Failure = {
  /** First line of the error, no colors. */
  headline: string;
  expected?: string;
  actual?: string;
  /** `tests/cart.spec.ts:14` (relative to the root dir). */
  where?: string;
};

/** Steps that become marks: the user's `test.step`, `expect` calls and page actions. */
const MARK_CATEGORIES = new Set(["test.step", "expect", "pw:api"]);
/** More marks than this make the timeline noisy: keep the first ones and the failed one. */
export const MAX_MARKS = 60;

const ANSI = /\u001b\[[0-9;]*m/g;
export const stripAnsi = (s: string): string => s.replace(ANSI, "");

function relative(file: string, rootDir?: string): string {
  if (rootDir && file.startsWith(rootDir)) return file.slice(rootDir.length).replace(/^[\\/]+/, "");
  return file;
}

/**
 * The failed assertion in plain words. Playwright messages look like
 * "Error: expect(locator).toHaveText(expected) failed\n\nLocator: ...\nExpected: \"1\"\nReceived: \"0\"".
 */
export function failureOf(error: ErrorLike | undefined, rootDir?: string): Failure {
  const text = stripAnsi(error?.message ?? "The test failed.");
  const lines = text.split("\n").map((l) => l.trimEnd());
  const headline = (lines.find((l) => l.trim() !== "") ?? "The test failed.").replace(/^Error:\s*/, "").trim();
  const field = (re: RegExp) => {
    const line = lines.find((l) => re.test(l));
    return line?.replace(re, "").trim() || undefined;
  };
  const expected = field(/^\s*Expected(?: \w+)?:\s*/);
  const actual = field(/^\s*Received(?: \w+)?:\s*/);
  const loc = error?.location;
  return {
    headline,
    ...(expected !== undefined && { expected }),
    ...(actual !== undefined && { actual }),
    ...(loc && { where: `${relative(loc.file, rootDir)}:${loc.line}` }),
  };
}

/**
 * Marks from the test steps, on the recording clock (`startedAt` = recording start, wall ms).
 * Steps before the recording (fixtures, hooks) and after it are left out. The failed step gets
 * a "Failed:" label with expected / actual.
 */
export function marksFromSteps(
  steps: StepLike[],
  startedAt: number,
  durationMs: number,
  rootDir?: string,
  source?: SourceLine,
): MarkLike[] {
  const flat: StepLike[] = [];
  const walk = (list: StepLike[]) => {
    for (const st of list) {
      if (MARK_CATEGORIES.has(st.category)) flat.push(st);
      // Inside an expect or a page action, the inner steps repeat the outer one.
      // Fixture steps (open / close the page) are setup noise.
      if (st.category === "test.step" || st.category === "hook") walk(st.steps);
    }
  };
  walk(steps);
  flat.sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
  const marks: MarkLike[] = [];
  let failedAdded = false;
  const codeOf = (st: StepLike) => {
    const loc = st.location;
    if (!loc || !source || /node_modules/.test(loc.file)) return undefined;
    const text = source(loc.file, loc.line)?.trim().replace(/^await\s+/, "").replace(/;$/, "");
    return text || undefined;
  };
  for (const st of flat) {
    const atMs = Math.round(st.startTime.getTime() - startedAt);
    if (atMs < 0 || atMs > durationMs + 1000) continue;
    const failed = st.error !== undefined && st.category !== "test.step";
    if (marks.length >= MAX_MARKS && !failed) continue;
    if (failed && !failedAdded) {
      const f = failureOf(st.error, rootDir);
      failedAdded = true;
      const line = codeOf(st);
      marks.push({
        // When it failed (an expect waits for its timeout first), not when it started.
        atMs: Math.min(atMs + Math.max(0, Math.round(st.duration)), durationMs),
        label: `Failed: ${oneLine(f.headline)}`,
        narration: [f.where, line].filter(Boolean).join(": ") || oneLine(st.title),
        ...(f.expected !== undefined && { expected: f.expected }),
        ...(f.actual !== undefined && { actual: f.actual }),
      });
      continue;
    }
    const line = st.category === "test.step" ? undefined : codeOf(st);
    marks.push({ atMs: Math.min(atMs, durationMs), label: oneLine(line ?? st.title) });
  }
  return marks;
}

const oneLine = (s: string, max = 120) => {
  const t = stripAnsi(s).replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** `cart-adds-an-item-retry1.lookhere.html`: safe, short, unique per attempt. */
export function recordingFileName(titlePath: string[], retry: number, taken: Set<string>): string {
  const base =
    titlePath
      .join(" ")
      .toLowerCase()
      .replace(/\.(spec|test)\.[cm]?[jt]sx?/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "test";
  let name = `${base}${retry > 0 ? `-retry${retry}` : ""}`;
  for (let n = 2; taken.has(name); n++) name = `${base}${retry > 0 ? `-retry${retry}` : ""}-${n}`;
  taken.add(name);
  return `${name}.lookhere.html`;
}

export type ReportEntry = {
  /** "cart.spec.ts › adds an item". */
  title: string;
  file: string;
  status: string;
  retry: number;
  /** Failed, then passed on a retry. */
  flaky: boolean;
  failure: Failure;
  /** File name in the report folder (the last failed try). */
  fileName: string;
  /** Failed tries of this test (retries). Default 1. */
  failedTries?: number;
  /** Files of the earlier failed tries. */
  earlierFiles?: string[];
  shareUrl?: string;
  uploadError?: string;
};

export const COMMENT_MARKER = "<!-- lookhere-ci -->";

export type MarkdownContext = {
  /** Folder name of the report (artifact name). */
  folder: string;
  /** Link to the CI run (its artifacts). */
  runUrl?: string;
  /** Set when a plan limit stopped the uploads of this run. */
  uploadSkipped?: UploadSkipped;
};

export type UploadSkipped = { message: string; upgradeUrl?: string };

/**
 * Uploads the recordings one at a time. The first `plan_limit` error stops all later uploads
 * (one log line, not one per test). Other errors go on the entry, and the next uploads still run.
 * Never throws: a plan limit must not fail the CI job.
 */
export async function uploadEntries(
  jobs: { entry: ReportEntry; path: string }[],
  upload: (path: string) => Promise<{ share_url?: string | null }>,
  log: (line: string) => void,
): Promise<UploadSkipped | undefined> {
  for (const j of jobs) {
    try {
      const done = await upload(j.path);
      if (done.share_url) j.entry.shareUrl = done.share_url;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const e = err as { apiCode?: unknown; upgradeUrl?: unknown };
      if (e?.apiCode === "plan_limit") {
        log(`[lookhere] Upload skipped: free plan limit reached. Recordings are in the job artifacts. ${message}`);
        return { message, ...(typeof e.upgradeUrl === "string" && { upgradeUrl: e.upgradeUrl }) };
      }
      j.entry.uploadError = message;
      log(`[lookhere] Upload failed for ${j.entry.title}: ${message}`);
    }
  }
  return undefined;
}

const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
const code = (s: string) => `\`${s.replace(/`/g, "'")}\``;

/** The PR comment and job summary. */
export function reportMarkdown(entries: ReportEntry[], ctx: MarkdownContext): string {
  if (entries.length === 0) {
    return `${COMMENT_MARKER}\n### ✅ LookHere: all e2e tests pass now\n\nNo failed test, so no recording.\n`;
  }
  const failed = entries.filter((e) => !e.flaky);
  const flaky = entries.filter((e) => e.flaky);
  const head = [
    failed.length > 0 ? `${failed.length} failed` : "",
    flaky.length > 0 ? `${flaky.length} flaky (failed, then passed on retry)` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const where = ctx.runUrl ? `the [${ctx.folder} artifact](${ctx.runUrl}#artifacts)` : `the ${code(ctx.folder)} folder`;
  const rows = entries.map((e) => {
    const f = e.failure;
    const why = [f.headline, f.expected !== undefined ? `expected ${code(f.expected)}` : "", f.actual !== undefined ? `received ${code(f.actual)}` : ""]
      .filter(Boolean)
      .join(", ");
    const link = e.shareUrl ? `[▶ Open](${e.shareUrl})` : code(e.fileName);
    const tries = e.failedTries ?? 1;
    const tag = e.flaky
      ? ` _(flaky: failed ${tries === 1 ? "once" : `${tries} times`}, then passed)_`
      : tries > 1
        ? ` _(failed all ${tries} tries)_`
        : "";
    return `| ${cell(e.title)}${tag} | ${cell(why)}${f.where ? ` ${code(f.where)}` : ""} | ${link} |`;
  });
  const first = entries[0]!;
  const src = first.shareUrl ?? `${ctx.folder}/${first.fileName}`;
  return [
    COMMENT_MARKER,
    `### 🔴 LookHere: ${head}`,
    "",
    "| Test | Why it failed | Recording |",
    "|---|---|---|",
    ...rows,
    "",
    `Each recording is one file: video, test steps, console, network and the failed assertion. ${
      entries.some((e) => !e.shareUrl) ? `Files are in ${where}. Download, then double-click to open (works offline).` : ""
    }`.trim(),
    "",
    ...(ctx.uploadSkipped
      ? [
          `Upload skipped: free plan limit reached. Recordings are in the job artifacts.${ctx.uploadSkipped.upgradeUrl ? ` [Upgrade](${ctx.uploadSkipped.upgradeUrl})` : ""}`,
          "",
        ]
      : []),
    "<details><summary>🤖 Fix it with a coding agent</summary>",
    "",
    "Paste this into Claude Code, Codex, Cursor or any agent with a shell:",
    "",
    "```text",
    `Read the LookHere recording of the failed e2e test with \`npx -y @lookhere/cli read summary ${src}\`,`,
    "then `read network` and `read console` on it if needed. Find why the test failed and fix the app or the test.",
    "```",
    "",
    "</details>",
    "",
    `<sub>Recorded by [LookHere](https://lookhere.dev/use-cases/ci-test-failures) · only failed tests are kept${entries.some((e) => e.shareUrl) ? " · links expire after 90 days" : ""}</sub>`,
    "",
  ].join("\n");
}
