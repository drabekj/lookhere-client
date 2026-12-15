import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { release } from "node:os";
import { join } from "node:path";
import {
  FORMAT_VERSION,
  envVar,
  lookhereHome,
  recordingsDir,
  newRecordingId,
  type RecordingEvent,
  type Annotation,
  type Manifest,
  type Mark,
} from "@lookhere/format";
import { Annotations, resolveSelector, type AnnotateInput, type FrameMap } from "./annotate.js";
import type { MarkInput } from "./ipc.js";
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from "playwright-core";
import { MoveFilter, attachActions, scaleAction, type ActionsCapture } from "./capture/actions.js";
import { Clock } from "./capture/clock.js";
import { attachConsole } from "./capture/console.js";
import { attachNavigation, type NavigationCapture } from "./capture/navigation.js";
import { attachNetwork, type NetworkCapture } from "./capture/network.js";
import { startVideo, type FirstFrame, type Video } from "./capture/video.js";
import { Sanitizer, loadRules } from "./sanitize.js";
import { sanitizeUrlsInText } from "./capture/text.js";
import { identityScrubber, type IdentityScrubber } from "./identity.js";
import { TimeoutError, withTimeout } from "./capture/timeout.js";

export type RecordingOptions = {
  /** CDP port (`9222`) or endpoint URL (`http://127.0.0.1:9222`, `ws://...`). */
  cdp: string;
  title: string;
  /** Opened in the recorded tab after capture starts. */
  url?: string;
  /** Capture fetch/XHR bodies. Default true. */
  bodies?: boolean;
  /**
   * Keep the page the tab shows at start. Default false: the tab goes to about:blank before
   * capture starts, so requests and console output of an earlier page (for example an app the
   * tab was left on) never get into the recording.
   */
  keepPage?: boolean;
  author?: Manifest["author"];
  /** What the recording is (bug, feature, demo). */
  kind?: Manifest["kind"];
  /** Intro card text and length at the video start. */
  intro?: Manifest["intro"];
  /** Overrides `lookhereHome()`. */
  home?: string;
  /** Folder with `lookhere.sanitize.json`. Default `process.cwd()`. */
  cwd?: string;
  /**
   * The recording person's name and email to hide (`[name]`, `[email]`) in all text data.
   * Default: collected (git, OS user, cloud login, `hide` in `~/.lookhere/config.json`), unless
   * `hideIdentity: false` is in that config. `false` = off. A list = exactly these values.
   */
  hideIdentity?: false | string[];
};

export type StopResult = {
  id: string;
  dir: string;
  durationMs: number;
  incomplete: boolean;
  /**
   * Event counts by type. `exceptions` = uncaught page exceptions (`error` events) only. Not the
   * same as `errors` in `lookhere read summary` (format `Counts`), which counts all problems
   * (exceptions, console errors, failed requests).
   */
  counts: { console: number; network: number; actions: number; navigations: number; exceptions: number; marks: number };
};

export interface LiveRecording {
  id: string;
  /** `<home>/recordings/<id>`. Readable (manifest `incomplete: true`) from the start. */
  dir: string;
  /** Start warnings for the user (also written as info events), e.g. "2 tabs open; ...". */
  warnings: string[];
  /** `atMs` defaults to now. Writes `marks.json` at once. Throws once finalizing has started. */
  addMark(m: MarkInput): Mark;
  /**
   * `fromMs = atMs ?? now`, `toMs = fromMs + forMs`. A `selector` is resolved to the box of its
   * first match (CSS px -> video px, clipped to the frame); it is kept on the annotation.
   * Writes `annotations.json` at once. Rejects when the selector matches nothing, a hidden
   * element or one off screen, and once finalizing has started.
   */
  addAnnotation(a: AnnotateInput): Promise<Annotation>;
  /**
   * Finalizes the folder and disconnects (Chrome keeps running). Every step has a deadline, so
   * it always resolves. Returns the same promise as `done`: calling it again, or during or
   * after an auto-finalize, gives the same result and runs finalize once.
   */
  stop(): Promise<StopResult>;
  /**
   * Resolves when the folder is final: after `stop()`, or by itself (`incomplete: true`) when
   * the browser disconnects, the recorded tab closes, or it crashes. For daemons: await it.
   */
  done: Promise<StopResult>;
}

const MAX_BODY_BYTES = 256 * 1024;
const NEW_TAB_URL_WAIT_MS = 2000;
const GOTO_TIMEOUT_MS = 30_000;
/** Blanking the tab before capture: an earlier page that does not unload must not block the start. */
const BLANK_TIMEOUT_MS = 10_000;
/** A selector annotation before the first frame waits this long for the scale (then it is held). */
const FIRST_FRAME_WAIT_MS = 1000;
/** Finalize step deadlines (ms). Body reads time out after 2 s each, so 10 s covers a flush. */
const STEP_MS = { actions: 2_000, navigation: 2_000, video: 120_000, network: 10_000, cdp: 3_000 };

/**
 * Records the first page of the browser at `opts.cdp` into `<home>/recordings/<id>/`.
 *
 * Crash safety: `manifest.json` (with `incomplete: true`), `marks.json`, `annotations.json`
 * and `comments.json` are written at start. Each event is appended to `events.jsonl` with a
 * sync write as it arrives (finish order). On finalize, `events.jsonl` is rewritten in `t`
 * order (temp file + rename) and `manifest.json` gets the real duration and `incomplete`.
 * So a killed recorder leaves a readable folder (unsorted events, `incomplete: true`).
 */
export async function startRecording(opts: RecordingOptions): Promise<LiveRecording> {
  const id = newRecordingId();
  const dir = join(recordingsDir(opts.home ?? lookhereHome()), id);
  const author = opts.author ?? { kind: "agent" as const, name: envVar("AUTHOR") || "Claude" };
  const rules = loadRules(opts.cwd ?? process.cwd());
  const s = new Sanitizer(rules);
  const idn = identityScrubber(opts.hideIdentity);
  mkdirSync(dir, { recursive: true });

  let browser: Browser | undefined;
  try {
    browser = await chromium.connectOverCDP(endpoint(opts.cdp));
    // M1 records one tab: the first page of the first context (driver scripts pick the same).
    const tabs = browser.contexts().reduce((n, c) => n + c.pages().length, 0);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    const page = context.pages()[0] ?? (await context.newPage());
    if (!opts.keepPage && page.url() !== "about:blank") {
      await page.goto("about:blank", { timeout: BLANK_TIMEOUT_MS }).catch(() => {});
    }
    const cdp = await context.newCDPSession(page);
    return await record({ opts, id, dir, author, s, idn, browser, context, page, cdp, tabs, ownsBrowser: true });
  } catch (err) {
    await browser?.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

export type PageRecordingOptions = Omit<RecordingOptions, "cdp" | "keepPage">;

/**
 * Records a page that the caller already drives (a Playwright test page in Chromium). Same files
 * as `startRecording`. The page is not blanked and the browser is never closed: `stop()` only
 * detaches. `page` is typed loosely, so a page from another Playwright copy (the user's
 * `@playwright/test`) works too.
 */
export async function recordPage(page: unknown, opts: PageRecordingOptions): Promise<LiveRecording> {
  const p = page as Page;
  const context = p.context();
  const browser = context.browser();
  if (!browser) throw new Error("recordPage needs a page in a browser (not a persistent context without one).");
  const id = newRecordingId();
  const dir = join(recordingsDir(opts.home ?? lookhereHome()), id);
  const author = opts.author ?? { kind: "agent" as const, name: envVar("AUTHOR") || "Claude" };
  const s = new Sanitizer(loadRules(opts.cwd ?? process.cwd()));
  const idn = identityScrubber(opts.hideIdentity);
  mkdirSync(dir, { recursive: true });
  try {
    const cdp = await context.newCDPSession(p);
    return await record({ opts: { ...opts, cdp: "" }, id, dir, author, s, idn, browser, context, page: p, cdp, tabs: 1, ownsBrowser: false });
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

type Setup = {
  opts: RecordingOptions;
  id: string;
  dir: string;
  author: Manifest["author"];
  s: Sanitizer;
  /** Hides the person's name and email in every event, mark, annotation and the manifest. */
  idn: IdentityScrubber;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  /** Open pages in the browser at start. */
  tabs: number;
  /** True: we connected, so we disconnect at the end. False: the caller's browser (a test), never closed. */
  ownsBrowser: boolean;
};

async function record({ opts, id, dir, author, s, idn, browser, context, page, cdp, tabs, ownsBrowser }: Setup): Promise<LiveRecording> {
  const clock = new Clock();
  let log!: EventLog;
  const marks: Mark[] = [];
  /** No more events once set (CDP listeners stay attached until the session detaches). */
  let sealed = false;
  /** Actions with x/y or rect that came before the first frame, so before the scale is known. */
  const held: ActionEvent[] = [];
  let scale: { x: number; y: number } | undefined;
  /** CSS px -> video px now. It changes when the page viewport changes mid-recording. */
  let frame: FrameMap | undefined;
  // After scaling: the 12 video px rule for moves. A held move can come later (timer).
  const moves = new MoveFilter((e) => {
    if (!sealed) log.append(e);
  });
  let frameCame!: () => void;
  const firstFrame = new Promise<void>((r) => (frameCame = r));
  const annotations = new Annotations(author.name, (list) => writeJson(join(dir, "annotations.json"), list));

  const write = (e: RecordingEvent) => {
    if (e.type !== "action") return log.append(e);
    scaleAction(e, frame);
    moves.push(e);
  };
  const sink = (raw: RecordingEvent) => {
    if (sealed) return;
    const e = idn.deep(raw);
    if (e.type === "navigation") onNavigation(e.url);
    if (e.type === "action" && !scale && (e.x !== undefined || e.y !== undefined || e.rect)) {
      held.push(e);
      return;
    }
    write(e);
  };

  const { product } = await cdp.send("Browser.getVersion").catch(() => ({ product: browser.version() }));
  const metrics = await cdp.send("Page.getLayoutMetrics");
  const pageEnv = await pageLocale(cdp);
  const css = metrics.cssVisualViewport;
  const manifest: Manifest = {
    version: FORMAT_VERSION,
    id,
    title: idn.text(opts.title),
    createdAt: "",
    durationMs: 0,
    incomplete: true,
    author,
    ...(opts.kind ? { kind: opts.kind } : {}),
    ...(opts.intro ? { intro: { ...opts.intro, text: idn.text(opts.intro.text) } } : {}),
    env: {
      url: idn.text(s.url(opts.url ?? page.url())),
      browser: browserName(product),
      os: `${process.platform} ${release()}`,
      ...pageEnv,
      // Replaced by the frame size when the first frame comes.
      viewport: { width: Math.max(1, Math.round(css.clientWidth)), height: Math.max(1, Math.round(css.clientHeight)) },
    },
    links: { jira: [] },
    sanitizer: s.report,
    files: { video: "video.mp4" },
  };
  const writeManifest = () => {
    manifest.sanitizer = { ...s.report, ...(idn.empty ? {} : { identity: idn.count }) };
    writeJson(join(dir, "manifest.json"), manifest);
  };

  clock.start();
  manifest.createdAt = new Date().toISOString();
  writeManifest();
  writeJson(join(dir, "marks.json"), marks);
  writeJson(join(dir, "annotations.json"), []);
  writeJson(join(dir, "comments.json"), []);

  const onFirstFrame = (f: FirstFrame) => {
    manifest.env.viewport = { width: f.width, height: f.height };
    try {
      writeManifest();
    } catch {
      // the final write retries
    }
  };
  /** First frame, and each viewport change after it (e.g. a script calls `setViewportSize`). */
  const onFrameMap = (m: FrameMap, css: { width: number; height: number }) => {
    const first = !frame;
    frame = m;
    scale = m.scale;
    if (!first && !sealed) {
      const bars = m.offset ? "; the video shows it smaller, with bars" : "";
      sink({ t: clock.now(), type: "info", text: `Viewport changed to ${css.width}x${css.height} CSS px${bars}.` });
    }
    if (first) {
      if (!sealed) for (const e of held.splice(0)) write(e);
      frameCame();
    }
    try {
      annotations.onFrameMap(m);
    } catch {
      // disk error: the rects stay scaled in memory; the next annotation writes them
    }
  };

  // No `opts.url`: the tab may show anything at start (about:blank, or the page where an earlier
  // recording on the same tab ended). The first main-frame http(s) navigation of this recording
  // (the same event as the first one in events.jsonl) is the real start URL.
  let navUrlSet = opts.url !== undefined;
  function onNavigation(url: string): void {
    if (navUrlSet || !/^https?:/i.test(url)) return;
    navUrlSet = true;
    manifest.env.url = url; // already sanitized by the navigation capture
    try {
      writeManifest();
    } catch {
      // the final write retries
    }
    // A script can set the locale (CDP Emulation) after the start: read it again on the real start page.
    // Wait a little: at commit the new document may not be ready to evaluate yet.
    void new Promise((r) => setTimeout(r, 400).unref()).then(() => pageLocale(cdp)).then((env) => {
      if (sealed || (!env.locale && !env.timezone)) return;
      Object.assign(manifest.env, env);
      try {
        writeManifest();
      } catch {
        // the final write retries
      }
    });
  }

  let network: NetworkCapture;
  let navigation: NavigationCapture;
  let actions: ActionsCapture;
  let video: Video;
  log = new EventLog(join(dir, "events.jsonl"));
  try {
    await attachConsole(cdp, clock, sink, s);
    navigation = await attachNavigation(cdp, clock, sink, s);
    network = await attachNetwork(cdp, clock, sink, s, {
      bodies: opts.bodies ?? true,
      maxBodyBytes: MAX_BODY_BYTES,
      rules: s.rules,
    });
    actions = await attachActions(cdp, clock, sink, s);
    video = await startVideo(cdp, clock, join(dir, "video.mp4"), { onFirstFrame, onFrameMap });
  } catch (err) {
    sealed = true;
    log.close();
    throw err;
  }

  const warnings: string[] = [];
  if (tabs > 1) {
    const text = idn.text(`${tabs} tabs open; recording the first one: ${s.url(page.url())}`);
    warnings.push(text);
    sink({ t: 0, type: "info", text });
  }

  let finalizing: Promise<StopResult> | undefined;
  let resolveDone!: (r: StopResult) => void;
  let rejectDone!: (e: unknown) => void;
  const done = new Promise<StopResult>((res, rej) => ((resolveDone = res), (rejectDone = rej)));
  done.catch(() => {}); // no unhandled rejection when nobody awaits `done`

  const onNewPage = (p: Page) => {
    if (p === page || sealed) return;
    const t = clock.now();
    void p
      .waitForURL((u) => u.href !== "about:blank", { timeout: NEW_TAB_URL_WAIT_MS, waitUntil: "commit" })
      .catch(() => {})
      .then(() => sink({ t, type: "info", text: `New tab opened: ${s.url(p.url())} (not recorded)` }));
  };
  const onBrowserGone = () => void finalize("the browser disconnected");
  // A killed Chrome closes the page before Playwright reports the disconnect: wait one turn.
  const onPageClose = () =>
    setImmediate(() => void finalize(browser.isConnected() ? "the tab was closed" : "the browser disconnected"));
  const onPageCrash = () => void finalize("the tab crashed");
  context.on("page", onNewPage);
  browser.on("disconnected", onBrowserGone);
  page.on("close", onPageClose);
  page.on("crash", onPageCrash);

  const finalize = (crash?: string): Promise<StopResult> =>
    (finalizing ??= (async () => {
      const endT = clock.now();
      let incomplete = false;
      if (crash) {
        incomplete = true;
        sink({ t: endT, type: "info", text: `Recording incomplete: ${crash}.` });
      }
      /** Each step has a deadline, so stop() always resolves (a stuck Chrome or ffmpeg). */
      const timedOut: string[] = [];
      const step = async <T>(name: string, p: Promise<T>, ms: number): Promise<T | Error> => {
        try {
          return await withTimeout(p, ms);
        } catch (e) {
          if (e instanceof TimeoutError) timedOut.push(name);
          return e instanceof Error ? e : new Error(String(e));
        }
      };
      // 1. Inputs inside their debounce (needs the page; fails fast when it is gone).
      await step("input flush", actions.flush(), STEP_MS.actions);
      // 2. Video and open requests, while CDP still works (body reads).
      const [v] = await Promise.all([
        step("video", video.stop(), STEP_MS.video),
        step("network flush", network.flush(), STEP_MS.network),
        step("navigation flush", navigation.flush(), STEP_MS.navigation),
      ]);
      // A stuck ffmpeg would outlive the recorder: kill it (its file is removed below).
      if (timedOut.includes("video")) video.kill();
      // 3. No more CDP events after this.
      await step("CDP detach", cdp.detach(), STEP_MS.cdp);
      // 4. Requests and loads that started during step 2 (no CDP now: emitted as they are).
      await Promise.all([
        step("network flush", network.flush(), STEP_MS.network),
        step("navigation flush", navigation.flush(), STEP_MS.navigation),
      ]);
      if (timedOut.length > 0) {
        incomplete = true;
        sink({ t: endT, type: "info", text: `Recording incomplete: timed out at stop (${[...new Set(timedOut)].join(", ")}).` });
      }

      let durationMs = endT;
      if (v instanceof Error) {
        incomplete = true;
        rmSync(join(dir, "video.mp4"), { force: true });
        sink({ t: endT, type: "info", text: `No video: ${v.message.split("\n")[0]}` });
      } else {
        durationMs = v.durationMs;
      }
      for (const e of held.splice(0)) write(e); // no frame came: x/y stay CSS px
      moves.flush();
      sealed = true;

      context.off("page", onNewPage);
      browser.off("disconnected", onBrowserGone);
      page.off("close", onPageClose);
      page.off("crash", onPageCrash);
      // connectOverCDP: close() disconnects; it does not close the user's Chrome.
      if (ownsBrowser) await step("disconnect", browser.close(), STEP_MS.cdp);

      const events = log.finish();
      // No http(s) start URL and no navigation event (it committed before Page.enable): use the
      // tab's URL now.
      if (!navUrlSet && !/^https?:/i.test(manifest.env.url) && /^https?:/i.test(page.url())) {
        manifest.env.url = idn.text(s.url(page.url()));
      }
      manifest.durationMs = durationMs;
      manifest.incomplete = incomplete;
      writeManifest();
      return {
        id,
        dir,
        durationMs,
        incomplete,
        counts: {
          console: events.filter((e) => e.type === "console").length,
          network: events.filter((e) => e.type === "network").length,
          actions: events.filter((e) => e.type === "action" && e.kind !== "move").length,
          navigations: events.filter((e) => e.type === "navigation").length,
          exceptions: events.filter((e) => e.type === "error").length,
          marks: marks.length,
        },
      };
    })().then(
      (r) => (resolveDone(r), r),
      (e: unknown) => {
        rejectDone(e);
        throw e;
      },
    ));

  if (opts.url) {
    await page.goto(opts.url, { waitUntil: "load", timeout: GOTO_TIMEOUT_MS }).catch((err: Error) => {
      // Playwright puts the raw URL in the message ("net::ERR_... at https://h/?token=...").
      const why = sanitizeUrlsInText(err.message.split("\n")[0] ?? "", s);
      sink({ t: clock.now(), type: "info", text: `Could not open ${s.url(opts.url!)}: ${why}` });
    });
  }

  return {
    id,
    dir,
    warnings,
    done,
    stop: () => finalize(),
    addMark(m) {
      if (finalizing) throw new Error("Recording is stopped");
      const mark: Mark = {
        id: `m${marks.length + 1}`,
        atMs: m.atMs === undefined ? clock.now() : Math.max(0, Math.round(m.atMs)),
        label: idn.text(m.label),
        ...(m.narration !== undefined ? { narration: idn.text(m.narration) } : {}),
        ...(m.expected !== undefined ? { expected: idn.text(m.expected) } : {}),
        ...(m.actual !== undefined ? { actual: idn.text(m.actual) } : {}),
        ...(m.dull ? { dull: true } : {}),
        author: author.name,
      };
      marks.push(mark);
      writeJson(join(dir, "marks.json"), marks);
      return mark;
    },
    async addAnnotation(a) {
      if (finalizing) throw new Error("Recording is stopped");
      if ((a.rect === undefined) === (a.selector === undefined)) throw new Error("Give exactly one of rect or selector.");
      const fromMs = a.atMs ?? clock.now();
      const { rect, selector, atMs: _atMs, ...plain } = a;
      const rest = idn.deep(plain);
      let cssRect: AnnotateInput["rect"];
      if (selector !== undefined) {
        const { cssVisualViewport: v } = await cdp.send("Page.getLayoutMetrics");
        cssRect = await resolveSelector(page, selector, { width: v.clientWidth, height: v.clientHeight });
        if (!scale) await withTimeout(firstFrame, FIRST_FRAME_WAIT_MS).catch(() => {});
      }
      if (finalizing) throw new Error("Recording is stopped");
      return annotations.add({
        ...rest,
        fromMs,
        ...(rect ? { rect } : {}),
        ...(cssRect ? { cssRect, selector: idn.text(selector!) } : {}),
      });
    },
  };
}

type ActionEvent = Extract<RecordingEvent, { type: "action" }>;

/** Appends one JSON line per event with a sync write; `finish()` rewrites the file in `t` order. */
class EventLog {
  private readonly events: RecordingEvent[] = [];
  private fd: number | undefined;

  constructor(private readonly path: string) {
    this.fd = openSync(path, "a");
  }

  append(e: RecordingEvent): void {
    this.events.push(e);
    if (this.fd === undefined) return;
    try {
      writeSync(this.fd, `${JSON.stringify(e)}\n`);
    } catch {
      // disk error: the event stays in memory for the final rewrite
    }
  }

  close(): void {
    if (this.fd !== undefined) closeSync(this.fd);
    this.fd = undefined;
  }

  finish(): RecordingEvent[] {
    this.close();
    // Array.sort is stable: same-t events keep their arrival order.
    const sorted = [...this.events].sort((a, b) => a.t - b.t);
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, sorted.map((e) => `${JSON.stringify(e)}\n`).join(""));
    renameSync(tmp, this.path);
    return sorted;
  }
}

function writeJson(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}

function endpoint(cdp: string): string {
  return /^\d+$/.test(cdp) ? `http://127.0.0.1:${cdp}` : cdp;
}

/** "Chrome/158.0.8127.108" -> "Chrome 158.0.8127.108"; "HeadlessChrome/1.2" -> "Chrome 1.2 (headless)". */
export function browserName(product: string): string {
  const m = /^(Headless)?(\w+)\/(\S+)$/.exec(product.trim());
  if (!m) return product;
  return `${m[2]} ${m[3]}${m[1] ? " (headless)" : ""}`;
}

/** The page locale and time zone at start (`navigator.language`, Intl). Fail-safe: {} on any error or after 2 s. */
export async function pageLocale(cdp: Pick<CDPSession, "send">): Promise<{ locale?: string; timezone?: string }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const r = await Promise.race([
      cdp.send("Runtime.evaluate", {
        expression: "({ locale: navigator.language, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })",
        returnByValue: true,
      }),
      new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new Error("timeout")), 2000).unref())),
    ]);
    const v = (r?.result?.value ?? {}) as { locale?: unknown; timezone?: unknown };
    const out: { locale?: string; timezone?: string } = {};
    // The page controls these values (it can patch navigator / Intl): keep only BCP 47 / IANA characters.
    const clean = (x: unknown) => (typeof x === "string" ? x.replace(/[^A-Za-z0-9_+/-]/g, "").slice(0, 64) : "");
    const locale = clean(v.locale);
    const timezone = clean(v.timezone);
    if (locale) out.locale = locale;
    if (timezone) out.timezone = timezone;
    return out;
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}
