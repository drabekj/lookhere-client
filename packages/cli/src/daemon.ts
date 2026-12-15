/**
 * Session daemon, forked detached by `lookhere record start`. It gets its config as the first
 * IPC message, records, and serves `<home>/sessions/<session>.sock`. It finalizes and exits on
 * `stop`, on SIGTERM/SIGINT, or when the recording ends by itself (Chrome closed or crashed).
 * Its stdout/stderr go to `<home>/sessions/<session>.log`.
 */
import { rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:net";
import type { Manifest } from "@lookhere/format";
import { startRecording, type LiveRecording, type StopResult } from "@lookhere/recorder";
import { socketPath, type IpcRequest } from "@lookhere/recorder/ipc";
import { oneLine } from "./errors.js";
import { serveIpc, type Handler } from "./ipc.js";
import { maxMs, sessionFile, type SessionInfo } from "./sessions.js";

export type DaemonConfig = {
  session: string;
  home: string;
  cwd: string;
  cdp: string;
  title: string;
  url?: string;
  bodies: boolean;
  keepPage?: boolean;
  author?: Manifest["author"];
  kind?: Manifest["kind"];
  intro?: Manifest["intro"];
  /** False: `--no-hide-identity` (keep the person's name and email). */
  hideIdentity?: false;
};

/** Messages to the parent over the fork channel. */
export type DaemonMessage = { type: "ready"; id: string; dir: string; warnings: string[] } | { type: "error"; message: string };

const log = (msg: string) => console.error(`${new Date().toISOString()} ${msg}`);

function send(msg: DaemonMessage): Promise<void> {
  return new Promise((resolve) => {
    if (!process.connected || !process.send) return resolve();
    process.send(msg, undefined, {}, () => resolve());
  });
}

/** The parent (`record start`/`run`) went away before it got "ready": nobody knows this session. */
let parentGone = false;
let readySent = false;
let onParentGone: (() => void) | undefined;

async function run(cfg: DaemonConfig): Promise<void> {
  log(`start session ${cfg.session}`);
  let rec: LiveRecording;
  try {
    rec = await startRecording({ cdp: cfg.cdp, title: cfg.title, url: cfg.url, bodies: cfg.bodies, home: cfg.home, cwd: cfg.cwd,
      ...(cfg.keepPage ? { keepPage: true } : {}),
      ...(cfg.author ? { author: cfg.author } : {}),
      ...(cfg.kind ? { kind: cfg.kind } : {}),
      ...(cfg.intro ? { intro: cfg.intro } : {}),
      ...(cfg.hideIdentity === false ? { hideIdentity: false as const } : {}),
    });
  } catch (err) {
    log(`start failed: ${err instanceof Error ? err.stack : String(err)}`);
    await send({ type: "error", message: `Could not record from Chrome at ${cfg.cdp}: ${oneLine(err)}` });
    process.exit(2);
  }
  if (parentGone) {
    log("parent gone before ready: stopping");
    await rec.stop().catch(() => undefined);
    process.exit(1);
  }

  const sock = socketPath(cfg.session, cfg.home);
  const info = sessionFile(cfg.session, cfg.home);
  let server: Server | undefined;
  let stopRequests = 0;
  /** Set once finalizing starts. Ping then fails, so new commands do not pick this session. */
  let ending = false;
  let exiting = false;

  const shutdown = (code: number) => {
    if (exiting) return;
    exiting = true;
    server?.close();
    rmSync(sock, { force: true });
    rmSync(info, { force: true });
    log(`exit ${code}`);
    process.exit(code);
  };

  const stop = async (): Promise<StopResult> => {
    ending = true;
    const result = await rec.stop();
    log(`stopped ${JSON.stringify(result)}`);
    return result;
  };

  // The .json first: other commands then do not take the socket for a stale one.
  const self: SessionInfo = {
    session: cfg.session,
    id: rec.id,
    dir: rec.dir,
    pid: process.pid,
    title: cfg.title,
    cdp: cfg.cdp,
    startedAt: new Date().toISOString(),
  };
  writeFileSync(info, `${JSON.stringify(self, null, 2)}\n`);

  const handler: Handler = async (req) => {
    switch (req.op) {
      case "ping":
        return ending ? { ok: false, error: "Session is stopping" } : { ok: true };
      case "mark":
        return { ok: true, mark: rec.addMark(req) };
      case "annotate":
        return { ok: true, annotation: await rec.addAnnotation(req) };
      case "stop":
        stopRequests++;
        return { ok: true, result: await stop() };
    }
  };
  // Exit once the stop answer is out (or its client went away).
  const answered = (req: IpcRequest | undefined) => {
    if (req?.op === "stop" && --stopRequests === 0) shutdown(0);
  };
  /**
   * Stops and exits without a client (signal, parent gone, max duration). Counts as one stop
   * request, so the exit waits until the answers to in-flight IPC stops are written too.
   */
  const selfStop = (why: string) => {
    log(`${why}: stopping`);
    stopRequests++;
    void stop().finally(() => {
      if (--stopRequests === 0) shutdown(0);
    });
  };
  try {
    server = await serveIpc(sock, handler, answered);
  } catch (err) {
    log(`socket failed: ${err instanceof Error ? err.stack : String(err)}`);
    await send({ type: "error", message: `Could not open the session socket ${sock}: ${oneLine(err)}` });
    await rec.stop().catch(() => undefined);
    shutdown(1);
    return;
  }

  rec.done.then(
    (result) => {
      ending = true;
      if (stopRequests > 0) return;
      log(`ended by itself ${JSON.stringify(result)}`);
      shutdown(0);
    },
    (err: unknown) => {
      log(`finalize failed: ${err instanceof Error ? err.stack : String(err)}`);
      shutdown(1);
    },
  );

  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.once(sig, () => selfStop(sig));

  onParentGone = () => selfStop("parent gone before ready");
  if (parentGone || !process.connected) return onParentGone();
  log(`recording ${rec.id} in ${rec.dir}`);
  // Set before the send: once "ready" is out, the parent may disconnect at any time. A parent
  // that dies in this short gap leaves the session to the max duration guard.
  readySent = true;
  await send({ type: "ready", id: rec.id, dir: rec.dir, warnings: rec.warnings });
  // After "ready": a short limit must not end the session before the parent pings it.
  const limit = maxMs();
  setTimeout(() => {
    if (!ending) selfStop(`max duration ${limit} ms reached`);
  }, limit);
  if (process.connected) process.disconnect();
}

let started = false;
process.once("message", (cfg: DaemonConfig) => {
  started = true;
  void run(cfg);
});
process.once("disconnect", () => {
  // The parent went away before it sent the config.
  if (!started) process.exit(1);
  if (readySent) return;
  parentGone = true;
  onParentGone?.();
});
