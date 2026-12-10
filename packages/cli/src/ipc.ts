import { rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import type { IpcRequest, IpcResponse } from "@lookhere/recorder/ipc";

export type Handler = (req: IpcRequest) => Promise<IpcResponse>;

/**
 * Server side of the session protocol (client: `@lookhere/recorder/ipc`). Reads one JSON line
 * per connection, answers with one JSON line, then ends the connection.
 */
/** Checks the shape of a parsed request. Returns an error text, or undefined when it is fine. */
function badRequest(req: unknown): string | undefined {
  if (!req || typeof req !== "object") return "Bad request: not an object";
  const r = req as Record<string, unknown>;
  if (!["ping", "mark", "annotate", "stop"].includes(r.op as string)) return "Bad request: unknown op";
  if (r.op === "annotate") return badAnnotate(r);
  if (r.op !== "mark") return undefined;
  if (typeof r.label !== "string" || r.label === "") return "Bad request: label must be a non-empty string";
  for (const k of ["narration", "expected", "actual"]) {
    if (r[k] !== undefined && typeof r[k] !== "string") return `Bad request: ${k} must be a string`;
  }
  if (r.dull !== undefined && typeof r.dull !== "boolean") return "Bad request: dull must be true or false";
  if (r.atMs !== undefined && !(Number.isInteger(r.atMs) && (r.atMs as number) >= 0)) {
    return "Bad request: atMs must be a whole number >= 0";
  }
  return undefined;
}

const SHAPES = ["box", "arrow", "text", "blur", "spotlight"];
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function badAnnotate(r: Record<string, unknown>): string | undefined {
  if (!SHAPES.includes(r.shape as string)) return `Bad request: shape must be one of ${SHAPES.join(", ")}`;
  if (!(Number.isInteger(r.forMs) && (r.forMs as number) > 0)) return "Bad request: forMs must be a whole number > 0";
  if ((r.rect === undefined) === (r.selector === undefined)) return "Bad request: give exactly one of rect or selector";
  if (r.selector !== undefined && (typeof r.selector !== "string" || r.selector === "")) {
    return "Bad request: selector must be a non-empty string";
  }
  if (r.rect !== undefined) {
    const rect = (r.rect && typeof r.rect === "object" ? r.rect : {}) as Record<string, unknown>;
    if (!finite(rect.x) || !finite(rect.y) || !finite(rect.w) || !finite(rect.h) || rect.w <= 0 || rect.h <= 0) {
      return "Bad request: rect needs finite x, y and w, h > 0";
    }
  }
  if (r.atMs !== undefined && !(Number.isInteger(r.atMs) && (r.atMs as number) >= 0)) {
    return "Bad request: atMs must be a whole number >= 0";
  }
  if (r.text !== undefined && typeof r.text !== "string") return "Bad request: text must be a string";
  if (r.color !== undefined && typeof r.color !== "string") return "Bad request: color must be a string";
  return undefined;
}

/** `answered` runs once the response is written, or when the client went away first. */
export async function serveIpc(
  path: string,
  handle: Handler,
  answered: (req: IpcRequest | undefined) => void = () => {},
): Promise<Server> {
  rmSync(path, { force: true });
  const server = createServer((sock) => {
    let buf = "";
    let done = false;
    sock.setEncoding("utf8");
    sock.on("error", () => {});
    sock.on("data", (chunk: string) => {
      if (done) return;
      buf += chunk;
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      done = true;
      void respond(buf.slice(0, nl)).then(({ req, res }) => {
        let once = false;
        const after = () => {
          if (once) return;
          once = true;
          answered(req);
        };
        sock.once("close", after);
        sock.end(`${JSON.stringify(res)}\n`, after);
      });
    });
  });

  const respond = async (line: string): Promise<{ req?: IpcRequest; res: IpcResponse }> => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { res: { ok: false, error: "Bad request: not JSON" } };
    }
    const bad = badRequest(parsed);
    if (bad) return { res: { ok: false, error: bad } };
    const req = parsed as IpcRequest;
    try {
      return { req, res: await handle(req) };
    } catch (err) {
      return { req, res: { ok: false, error: err instanceof Error ? err.message : String(err) } };
    }
  };

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}
