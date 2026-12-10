import { createConnection } from "node:net";
import { join } from "node:path";
import { envVar, lookhereHome, type Annotation, type Mark } from "@lookhere/format";
import type { AnnotateInput } from "./annotate.js";
import type { StopResult } from "./session.js";

/** A new mark. `expected`/`actual`/`dull` are 1.2.0 (see the `Mark` schema). */
export type MarkInput = { label: string; narration?: string; atMs?: number; expected?: string; actual?: string; dull?: boolean };

/**
 * Session control protocol: one JSON line request and one JSON line response per connection,
 * over the Unix socket `<home>/sessions/<session>.sock`. The CLI daemon is the server.
 */
export type IpcRequest =
  | { op: "ping" }
  | ({ op: "mark" } & MarkInput)
  | ({ op: "annotate" } & AnnotateInput)
  | { op: "stop" };

export type IpcError = { ok: false; error: string };
export type IpcResponse<R extends IpcRequest = IpcRequest> =
  | (R extends { op: "mark" }
      ? { ok: true; mark: Mark }
      : R extends { op: "annotate" }
        ? { ok: true; annotation: Annotation }
        : R extends { op: "stop" }
        ? { ok: true; result: StopResult }
        : { ok: true })
  | IpcError;

/** `<home>/sessions`. */
export function sessionsDir(home: string = lookhereHome()): string {
  return join(home, "sessions");
}

/** `<home>/sessions/<session>.sock`. */
export function socketPath(session: string, home?: string): string {
  return join(sessionsDir(home), `${session}.sock`);
}

/** Default wait per op. `stop` encodes the video, so it can take a while. */
const TIMEOUT_MS: Record<IpcRequest["op"], number> = { ping: 1_000, mark: 5_000, annotate: 5_000, stop: 180_000 };

/**
 * Sends one request to a running session and returns its response. Rejects when the socket
 * does not answer (error `code` is the socket error, e.g. `ENOENT`, `ECONNREFUSED`, or `ETIMEDOUT`).
 */
export function ipcRequest<R extends IpcRequest>(
  session: string,
  req: R,
  opts: { home?: string; timeoutMs?: number } = {},
): Promise<IpcResponse<R>> {
  return new Promise((resolve, reject) => {
    const sock = createConnection(socketPath(session, opts.home));
    let buf = "";
    let settled = false;
    const finish = (err: Error | undefined, value?: IpcResponse<R>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      sock.destroy();
      if (err) reject(err);
      else resolve(value!);
    };
    const timer = setTimeout(() => {
      finish(Object.assign(new Error(`Session ${session} did not answer`), { code: "ETIMEDOUT" }));
    }, opts.timeoutMs ?? TIMEOUT_MS[req.op]);
    sock.setEncoding("utf8");
    sock.on("connect", () => sock.write(`${JSON.stringify(req)}\n`));
    sock.on("data", (chunk: string) => {
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      try {
        finish(undefined, JSON.parse(buf.slice(0, nl)) as IpcResponse<R>);
      } catch (err) {
        finish(err as Error);
      }
    });
    sock.on("error", (err) => finish(err));
    sock.on("close", () => finish(new Error(`Session ${session} closed the connection`)));
  });
}

/**
 * Adds a mark to the running recording named by `$LOOKHERE_SESSION` (set by
 * `lookhere record run`). For driver scripts.
 * `narration`: the voice line for this step. Casual, like a developer on a laptop mic: first
 * person, short, at most one filler ("Okay, so I hit Save. And, uh, nothing happens."). Never salesy.
 */
export async function mark(
  label: string,
  narration?: string,
  opts: Pick<MarkInput, "expected" | "actual" | "dull"> = {},
): Promise<void> {
  const session = envVar("SESSION");
  if (!session) {
    throw new Error("No recording is running ($LOOKHERE_SESSION is not set). Run the script with: lookhere record run -- <cmd>");
  }
  const res = await ipcRequest(session, { op: "mark", label, ...(narration !== undefined ? { narration } : {}), ...opts });
  if (!res.ok) throw new Error(res.error);
}

/**
 * Adds an annotation to the running recording named by `$LOOKHERE_SESSION` (set by
 * `lookhere record run`). Give exactly one of `rect` (video px) or `selector`. `forMs`
 * defaults to 3000. For driver scripts.
 */
export async function annotate(a: Omit<AnnotateInput, "forMs"> & { forMs?: number }): Promise<Annotation> {
  const session = envVar("SESSION");
  if (!session) {
    throw new Error("No recording is running ($LOOKHERE_SESSION is not set). Run the script with: lookhere record run -- <cmd>");
  }
  const res = await ipcRequest(session, { op: "annotate", ...a, forMs: a.forMs ?? 3000 });
  if (!res.ok) throw new Error(res.error);
  return res.annotation;
}
