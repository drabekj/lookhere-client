/**
 * LookHere reporter for Playwright Test. Add it next to your reporter:
 *
 *   reporter: [["list"], ["@lookhere/playwright/reporter"]]
 *
 * For each failed test that the fixture recorded, it writes `lookhere-report/<test>.lookhere.html`
 * (marks from the test steps, the failed assertion last), then `index.md` and `summary.json`.
 * In GitHub Actions it also writes the job summary. With `LOOKHERE_API_KEY` it uploads each file
 * and links it; with `GITHUB_TOKEN` in a pull request it posts one PR comment.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { FullConfig, FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { lookhereHome } from "@lookhere/format";
import { exportRecording } from "../commands/export.js";
import { uploadRecording } from "../commands/cloud.js";
import { ATTACHMENT, failureOf, marksFromSteps, recordingFileName, reportMarkdown, type ReportEntry } from "./core.js";
import { inGitHubActions, runUrl, upsertPrComment, writeJobSummary } from "./github.js";

export type LookHereReporterOptions = {
  /** Report folder. Default `lookhere-report` (in the config folder). */
  outputDir?: string;
  /** Upload each file and link it. `auto` (default): when `LOOKHERE_API_KEY` is set. */
  upload?: "auto" | "off";
  /** Share link visibility. Default `org` (members of your LookHere org). `public` = anyone with the link. */
  share?: "org" | "public";
  /** Days the uploaded copies are kept (1-365). Default 90. Local files and artifacts are not touched. */
  expireDays?: number;
  /** PR comment in GitHub Actions. `auto` (default): when `GITHUB_TOKEN` is set in a pull request run. */
  comment?: "auto" | "off";
};

type Job = { test: TestCase; entry: ReportEntry; path: string };

export default class LookHereReporter implements Reporter {
  private readonly o: LookHereReporterOptions;
  private outDir = "";
  private rootDir = "";
  /** One project: leave its name out of titles and file names. */
  private skipProject = 1;
  private readonly taken = new Set<string>();
  private readonly jobs: Job[] = [];
  /** Exports run one at a time (ffmpeg is heavy), next to the tests. */
  private chain: Promise<void> = Promise.resolve();

  constructor(options: LookHereReporterOptions = {}) {
    this.o = options;
  }

  printsToStdio(): boolean {
    return false;
  }

  onBegin(config: FullConfig): void {
    const base = config.configFile ? resolve(config.configFile, "..") : process.cwd();
    // Paths in messages are relative to the config folder (the repo part people know), not testDir.
    this.rootDir = base;
    this.skipProject = config.projects.length > 1 ? 1 : 2;
    this.outDir = resolve(base, this.o.outputDir ?? "lookhere-report");
    rmSync(this.outDir, { recursive: true, force: true });
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const att = result.attachments.find((a) => a.name === ATTACHMENT);
    if (!att?.body) return;
    let dir: string;
    try {
      dir = (JSON.parse(att.body.toString("utf8")) as { dir: string }).dir;
    } catch {
      return;
    }
    const titles = test.titlePath().slice(this.skipProject).filter(Boolean);
    const fileName = recordingFileName(titles, result.retry, this.taken);
    const failure = failureOf(result.errors[0] ?? result.error, this.rootDir);
    const entry: ReportEntry = {
      title: titles.join(" › "),
      file: relative(this.rootDir, test.location.file),
      status: result.status,
      retry: result.retry,
      flaky: false,
      failure,
      fileName,
    };
    const path = join(this.outDir, fileName);
    this.chain = this.chain.then(async () => {
      try {
        addMarks(dir, result, this.rootDir);
        mkdirSync(this.outDir, { recursive: true });
        await exportRecording(dir, path);
        this.jobs.push({ test, entry, path });
      } catch (err) {
        console.error(`[lookhere] Could not export ${entry.title}: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }

  async onEnd(_result: FullResult): Promise<void> {
    await this.chain;
    // One entry per test: its last failed try. Retries of the same test are counted, not listed.
    const byTest = new Map<string, Job[]>();
    for (const j of this.jobs) byTest.set(j.test.id, [...(byTest.get(j.test.id) ?? []), j]);
    const last: Job[] = [];
    for (const list of byTest.values()) {
      list.sort((a, b) => a.entry.retry - b.entry.retry);
      const j = list[list.length - 1]!;
      j.entry.flaky = j.test.outcome() === "flaky";
      j.entry.failedTries = list.length;
      if (list.length > 1) j.entry.earlierFiles = list.slice(0, -1).map((x) => x.entry.fileName);
      last.push(j);
    }
    const entries = last.map((j) => j.entry);

    const apiKey = process.env.LOOKHERE_API_KEY;
    if (entries.length > 0 && apiKey && this.o.upload !== "off") {
      for (const j of last) {
        try {
          const done = await uploadRecording(j.path, { share: this.o.share ?? "org", home: lookhereHome(), folder: "CI", expiresInDays: this.o.expireDays ?? 90 });
          if (done.share_url) j.entry.shareUrl = done.share_url;
        } catch (err) {
          j.entry.uploadError = err instanceof Error ? err.message : String(err);
          console.error(`[lookhere] Upload failed for ${j.entry.title}: ${j.entry.uploadError}`);
        }
      }
    }

    const folder = relative(process.cwd(), this.outDir) || "lookhere-report";
    const markdown = reportMarkdown(entries, { folder, runUrl: runUrl() });
    if (entries.length > 0) {
      mkdirSync(this.outDir, { recursive: true });
      writeFileSync(join(this.outDir, "index.md"), markdown);
      writeFileSync(join(this.outDir, "summary.json"), `${JSON.stringify({ tests: entries }, null, 2)}\n`);
      console.log(`\n[lookhere] ${entries.length} recording${entries.length === 1 ? "" : "s"} of failed tests in ${folder}/`);
      for (const e of entries) console.log(`  ${e.shareUrl ?? join(folder, e.fileName)}  ${e.title}`);
      console.log(`  Agents: npx -y @lookhere/cli read summary ${entries[0]!.shareUrl ?? join(folder, entries[0]!.fileName)}`);
    }

    if (inGitHubActions()) {
      if (entries.length > 0) writeJobSummary(markdown);
      if (this.o.comment !== "off") {
        try {
          const what = await upsertPrComment(markdown, { hasFailures: entries.length > 0 });
          if (what !== "skipped") console.log(`[lookhere] PR comment ${what}.`);
        } catch (err) {
          console.error(`[lookhere] PR comment failed (needs permissions: pull-requests: write): ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }
}

const titleOf = (m: { title: string }) => m.title.replace(/[.!?]?$/, ".");

const sources = new Map<string, string[] | null>();
/** Line `line` (1-based) of a test source file. */
function sourceLine(file: string, line: number): string | undefined {
  if (!sources.has(file)) {
    try {
      sources.set(file, readFileSync(file, "utf8").split("\n"));
    } catch {
      sources.set(file, null);
    }
  }
  return sources.get(file)?.[line - 1];
}

/** Writes the step marks into the recording folder (after any marks the test added itself). */
function addMarks(dir: string, result: TestResult, rootDir: string): void {
  const manifestPath = join(dir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { createdAt: string; durationMs: number; title: string; intro?: { text: string; durMs: number } };
  const startedAt = Date.parse(manifest.createdAt);
  const marksPath = join(dir, "marks.json");
  const own = JSON.parse(readFileSync(marksPath, "utf8")) as { atMs: number }[];
  const steps = marksFromSteps(result.steps, startedAt, manifest.durationMs, rootDir, sourceLine);
  if (!steps.some((m) => m.label.startsWith("Failed:")) && result.status !== "passed") {
    const f = failureOf(result.errors[0] ?? result.error, rootDir);
    steps.push({
      atMs: manifest.durationMs,
      label: result.status === "timedOut" ? "Failed: test timed out" : "Failed",
      narration: f.where ? `${f.headline} (${f.where})` : f.headline,
      ...(f.expected !== undefined && { expected: f.expected }),
      ...(f.actual !== undefined && { actual: f.actual }),
    });
  }
  // Short intro card: a CI video is often only a few seconds long.
  manifest.intro = { text: `Test failed: ${titleOf(manifest)}`, durMs: Math.min(1500, Math.round(manifest.durationMs / 3)) };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const all = [...own, ...steps.map((m) => ({ ...m, author: "LookHere CI" }))]
    .sort((a, b) => a.atMs - b.atMs)
    .map((m, i) => ({ ...m, id: `m${i + 1}` }));
  writeFileSync(marksPath, `${JSON.stringify(all, null, 2)}\n`);
}
