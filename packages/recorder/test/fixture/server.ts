import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const dir = new URL("./", import.meta.url);
const INDEX = readFileSync(new URL("index.html", dir));
const APP = readFileSync(new URL("app.js", dir));
const MOTION = readFileSync(new URL("motion.html", dir));
const FLASH = readFileSync(new URL("flash.html", dir));
const ANNOTATE = readFileSync(new URL("annotate.html", dir));
const BURST = readFileSync(new URL("burst.html", dir));
/** 1x1 PNG. Starts with 0x89, so it is not valid UTF-8. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
export const BIG_BYTES = 300 * 1024;
const BIG = Buffer.alloc(BIG_BYTES, "a");
/** Declared as UTF-8 text, but the bytes are not valid UTF-8. */
const BAD_UTF8 = Buffer.from([0x66, 0x6f, 0x6f, 0xff, 0xfe, 0x20, 0x62, 0x61, 0x72]);

export type Fixture = { url: string; close(): Promise<void> };

/** Test web app on 127.0.0.1 with a random port. `url` has no trailing slash. */
export async function startFixture(): Promise<Fixture> {
  const server = createServer((req, res) => void route(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const path = new URL(req.url ?? "/", "http://x").pathname;
  // Allow fetches from other fixture origins (e.g. `*.localhost` in drop-host tests).
  res.setHeader("access-control-allow-origin", "*");
  switch (path) {
    case "/":
    case "/page2":
      return send(res, 200, "text/html; charset=utf-8", INDEX);
    case "/slow":
      // A document that answers after 300 ms (navigation start vs commit).
      await new Promise((r) => setTimeout(r, 300));
      return send(res, 200, "text/html; charset=utf-8", INDEX);
    case "/motion":
      return send(res, 200, "text/html; charset=utf-8", MOTION);
    case "/flash":
      return send(res, 200, "text/html; charset=utf-8", FLASH);
    case "/annotate":
      return send(res, 200, "text/html; charset=utf-8", ANNOTATE);
    case "/burst":
      return send(res, 200, "text/html; charset=utf-8", BURST);
    case "/api/blob": {
      // JSON body of `kb` KB (max 1024), sent after `ms` ms (max 2000): a list API.
      const q = new URL(req.url ?? "/", "http://x").searchParams;
      await new Promise((r) => setTimeout(r, Math.min(2000, Number(q.get("ms")) || 0)));
      return send(res, 200, "application/json", blob(Number(q.get("kb")) || 1));
    }
    case "/app.js":
      return send(res, 200, "text/javascript; charset=utf-8", APP);
    case "/api/ok":
      return send(res, 200, "application/json", '{"ok":true}');
    case "/api/fail":
      return send(res, 500, "application/json", '{"error":"boom"}');
    case "/api/fail-len": {
      // Same as /api/fail, with Content-Length (send() uses chunked encoding).
      const body = '{"error":"boom"}';
      res.writeHead(500, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      return void res.end(body);
    }
    case "/api/denied":
      // Error body with a secret: the page reads only the status.
      return send(res, 401, "application/json", '{"error":"denied","token":"S3CR3T_errtoken"}');
    case "/api/bigfail":
      return send(res, 500, "text/plain; charset=utf-8", BIG);
    case "/api/big":
      return send(res, 200, "text/plain; charset=utf-8", BIG);
    case "/api/bin":
      return send(res, 200, "image/png", PNG);
    case "/api/badutf8":
      return send(res, 200, "text/plain; charset=utf-8", BAD_UTF8);
    case "/api/token":
      // Login / token response shape, plus secret-like response headers.
      res.setHeader("x-csrftoken", "S3CR3T_resheader");
      res.setHeader("set-cookie", "sid=S3CR3T_cookie; HttpOnly");
      return send(res, 200, "application/json", '{"key":"S3CR3T_loginkey","domain":"x.example.app"}');
    case "/api/me":
      // The logged-in user (identity hiding tests).
      res.setHeader("x-user-email", "jane@example.com");
      return send(res, 200, "application/json", '{"user":{"name":"Jane Doe","email":"Jane@Example.com","first":"Jane"},"jane@example.com":true}');
    case "/api/hang":
      return; // never answers; close() drops the connection
    case "/api/login": {
      if (req.method !== "POST") return send(res, 405, "text/plain", "POST only");
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      return send(res, 200, "application/json", Buffer.concat(chunks));
    }
    default:
      return send(res, 404, "text/plain", "not found");
  }
}

function blob(kb: number): string {
  const bytes = Math.min(1024, Math.max(1, kb)) * 1024;
  const rows: string[] = [];
  let size = 2;
  for (let i = 0; size < bytes; i++) {
    const row = JSON.stringify({ id: i, title: `Item ${i} title text`, note: "lorem ipsum dolor sit amet ".repeat(4), url: `https://app.example.test/items/${i}?ref=list` });
    rows.push(row);
    size += row.length + 1;
  }
  return `[${rows.join(",")}]`;
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}
