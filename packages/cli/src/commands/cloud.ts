import { closeSync, existsSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envVar } from "@lookhere/format";
import type { Command } from "commander";
import { appUrlOf, cloudFetch, readCloud, removeCloud, writeCloud, type CloudConfig } from "../cloud.js";
import { CliError, EXIT, print } from "../errors.js";
import { loadSource } from "../source.js";
import { payloadOf } from "./export.js";

/** `lookhere login`, `logout`, `upload`, `unshare`, `delete`, `billing`, `upgrade`: the LookHere cloud. */

/** Files above this size go up in parts (the Worker takes at most 100 MB per request). */
export const SINGLE_MAX = 90 * 1024 * 1024;
export const PART_BYTES = 50 * 1024 * 1024;

type UploadFile = { name: string; size: number; contentType: string } & ({ path: string } | { data: Buffer });

type Created = { id: string; upload: { files: { name: string; url: string }[] } };
export type Finalized = { id: string; title?: string; share_url?: string | null; agent_url?: string };

export type UploadOptions = {
  share: "public" | "org";
  folder?: string;
  title?: string;
  home: string;
  /** Delete the uploaded copy after N days (CI uploads: 90). */
  expiresInDays?: number;
  /** Upload even when the person's name or email is still in the text data. */
  allowIdentity?: boolean;
};

/** Uploads a recording (folder, id or .lookhere.html) and finalizes it. Needs an API key. */
export async function uploadRecording(srcArg: string, o: UploadOptions): Promise<Finalized> {
  const { share } = o;
  const config = readCloud(o.home);
  needKey(config);
  const src = await loadSource(srcArg, { video: true });
  const tmp = mkdtempSync(join(tmpdir(), "lookhere-upload-"));
  try {
    const { payload, files } = await payloadOf(src, srcArg, tmp, { allowIdentity: o.allowIdentity, home: o.home, verb: "uploaded" });
    const list: UploadFile[] = [];
    const json = Buffer.from(JSON.stringify(payload.recording));
    list.push({ name: "recording.json", size: json.length, contentType: "application/json", data: json });
    const addPath = (name: string, path: string | undefined, contentType: string) => {
      if (path && existsSync(path)) list.push({ name, size: statSync(path).size, contentType, path });
    };
    addPath("video.mp4", files.video, "video/mp4");
    addPath("audio.m4a", files.audio, "audio/mp4");
    if (payload.media.captions) {
      const data = Buffer.from(payload.media.captions);
      list.push({ name: "captions.vtt", size: data.length, contentType: "text/vtt", data });
    }
    if (payload.media.poster) {
      const data = Buffer.from(payload.media.poster, "base64");
      list.push({ name: "poster.jpg", size: data.length, contentType: "image/jpeg", data });
    }
    const m = payload.recording.manifest;
    const created = (await (
      await cloudFetch(`${config.apiUrl}/v1/recordings`, config, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: o.title ?? m.title,
          source_id: m.id,
          ...(o.folder !== undefined && { folder: o.folder }),
          blurred: payload.media.blurred === true,
          ...(o.expiresInDays !== undefined && { expires_in_days: o.expiresInDays }),
          provenance: {
            agent: m.author.kind === "agent" ? (m.author.agent ?? "other") : null,
            model: envVar("MODEL") ?? process.env.ANTHROPIC_MODEL ?? null,
            author: m.author.name,
          },
          files: list.map((f) => ({ name: f.name, size: f.size, content_type: f.contentType })),
        }),
      })
    ).json()) as Created;
    for (const f of list) {
      const target = created.upload.files.find((u) => u.name === f.name);
      if (!target) throw new CliError(EXIT.usage, `The API gave no upload URL for ${f.name}.`);
      await putFile(config, new URL(target.url, config.apiUrl).toString(), f);
    }
    const done = (await (
      await cloudFetch(`${config.apiUrl}/v1/recordings/${created.id}/finalize`, config, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ share }),
      })
    ).json()) as Finalized;
    return done;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function needKey(config: CloudConfig): void {
  if (!config.apiKey) throw new CliError(EXIT.usage, "Not logged in. Run lookhere login --api-key <key> (or set $LOOKHERE_API_KEY).");
}

function readPart(path: string, offset: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  const fd = openSync(path, "r");
  try {
    let n = 0;
    while (n < length) {
      const got = readSync(fd, buf, n, length - n, offset + n);
      if (got === 0) break;
      n += got;
    }
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

function bytesOf(f: UploadFile, offset = 0, length = f.size): Buffer {
  return "data" in f ? f.data.subarray(offset, offset + length) : readPart(f.path, offset, length);
}

async function putFile(config: CloudConfig, url: string, f: UploadFile): Promise<void> {
  const headers = { "Content-Type": f.contentType };
  if (f.size <= SINGLE_MAX) {
    await cloudFetch(url, config, { method: "PUT", headers, body: bytesOf(f) });
    return;
  }
  const started = await cloudFetch(`${url}/uploads`, config, { method: "POST", headers });
  const { upload_id } = (await started.json()) as { upload_id: string };
  const parts: { part: number; etag: string }[] = [];
  for (let offset = 0, part = 1; offset < f.size; offset += PART_BYTES, part++) {
    const body = bytesOf(f, offset, Math.min(PART_BYTES, f.size - offset));
    const res = await cloudFetch(`${url}/uploads/${encodeURIComponent(upload_id)}/parts/${part}`, config, { method: "PUT", body });
    parts.push((await res.json()) as { part: number; etag: string });
  }
  await cloudFetch(`${url}/uploads/${encodeURIComponent(upload_id)}/complete`, config, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parts }),
  });
}

/** The `GET /v1/billing` answer (the parts that the text form shows). */
type Billing = {
  plan: string;
  seats: number;
  status: string | null;
  period_end: string | null;
  cancel_at_period_end: boolean;
  usage: { uploads_this_month: number; storage_bytes: number; members: number };
  limits: { uploads_per_month: number | null; max_storage_bytes: number | null; members: number };
  upgrade_url: string;
};

/** `5.0 MB`, `2.0 GB`. */
export function formatBytes(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return i === 0 ? `${v} B` : `${v.toFixed(1)} ${units[i]}`;
}

function billingText(b: Billing, appUrl: string): string {
  const of = (used: string, max: string | null) => (max === null ? used : `${used} of ${max}`);
  const lines = [
    `Plan: ${b.plan}${b.plan === "pro" ? `, ${b.seats} seat${b.seats === 1 ? "" : "s"}` : ""}${b.status ? ` (${b.status})` : ""}`,
    `Uploads: ${b.usage.uploads_this_month}${b.limits.uploads_per_month === null ? "" : `/${b.limits.uploads_per_month}`} this month`,
    `Storage: ${of(formatBytes(b.usage.storage_bytes), b.limits.max_storage_bytes === null ? null : formatBytes(b.limits.max_storage_bytes))}`,
    `Members: ${b.usage.members}/${b.limits.members}`,
  ];
  if (b.period_end) lines.push(`${b.cancel_at_period_end ? "Ends" : "Renews"}: ${b.period_end.slice(0, 10)}`);
  lines.push(b.plan === "pro" ? `Change seats or cancel: ${appUrl}/billing` : `Upgrade: run lookhere upgrade, or open ${b.upgrade_url}`);
  return lines.join("\n");
}

/** The share id of a share link (`https://lookhere.dev/r/<id>`, also `.md`/`.json`), or the arg itself. */
export function shareIdOf(arg: string): string {
  if (!/^https?:\/\//i.test(arg)) return arg.trim();
  const m = /\/r\/([^/?#]+)/.exec(new URL(arg).pathname);
  if (!m || m[1] === "me") throw new CliError(EXIT.usage, `${arg} is not a share link (https://lookhere.dev/r/<id>).`);
  return decodeURIComponent(m[1]!).replace(/\.(md|json)$/, "");
}

type Listed = { items: { id: string; title?: string; shares?: { id: string }[] }[]; next_cursor: string | null };

/** The uploaded recording with this active share link. Looks through the recordings of the key's org. */
async function recordingOfShare(config: CloudConfig, shareId: string): Promise<{ id: string; title?: string }> {
  let cursor: string | null = null;
  do {
    const q: string = `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page = (await (await cloudFetch(`${config.apiUrl}/v1/recordings?${q}`, config)).json()) as Listed;
    const hit = page.items.find((r) => r.shares?.some((s) => s.id === shareId));
    if (hit) return hit;
    cursor = page.next_cursor;
  } while (cursor);
  throw new CliError(EXIT.notFound, `No uploaded recording in your org has the share link ${shareId} (revoked already, or another org).`);
}

/** Revokes one share link. The recording stays (other links and members still see it). */
export async function unshare(arg: string, home: string): Promise<{ share_id: string; revoked: true }> {
  const config = readCloud(home);
  needKey(config);
  const id = shareIdOf(arg);
  await cloudFetch(`${config.apiUrl}/v1/shares/${encodeURIComponent(id)}`, config, { method: "DELETE" });
  return { share_id: id, revoked: true };
}

/** Deletes an uploaded recording (a cloud id or one of its share links): hidden at once, all its share links revoked. */
export async function deleteUpload(arg: string, home: string): Promise<{ id: string; deleted: true }> {
  const config = readCloud(home);
  needKey(config);
  const id = /^https?:\/\//i.test(arg) ? (await recordingOfShare(config, shareIdOf(arg))).id : arg.trim();
  await cloudFetch(`${config.apiUrl}/v1/recordings/${encodeURIComponent(id)}`, config, { method: "DELETE" });
  return { id, deleted: true };
}

/** API codes where `lookhere upgrade` gives the billing page link instead of a checkout link. */
const UPGRADE_FALLBACK = new Set(["missing_scope", "forbidden", "billing_unavailable"]);

export function cloudCommands(program: Command, home: () => string): void {
  program
    .command("login")
    .description("Save a LookHere cloud API key (from the web app, Settings > API keys)")
    .requiredOption("--api-key <key>", "API key, lh_live_...")
    .option("--api-url <url>", "API base URL (default: $LOOKHERE_API_URL or https://api.lookhere.dev)")
    .option("--json", "Print JSON")
    .action(async (o: { apiKey: string; apiUrl?: string; json?: boolean }) => {
      const apiUrl = (o.apiUrl ?? readCloud(home()).apiUrl).replace(/\/+$/, "");
      const config = { apiUrl, apiKey: o.apiKey };
      const res = await cloudFetch(`${apiUrl}/v1/keys/current`, config);
      const key = (await res.json()) as { id: string; name?: string; org?: { id: string; name: string }; scopes?: string[]; owner_email?: string | null };
      writeCloud(home(), { ...config, ...(key.owner_email ? { email: key.owner_email } : {}) });
      print(o.json, { apiUrl, key }, `Logged in to ${apiUrl} as key "${key.name ?? key.id}"${key.org ? ` (org ${key.org.name})` : ""}.`);
    });

  program
    .command("logout")
    .description("Remove the saved API key")
    .action(() => {
      const removed = removeCloud(home());
      print(false, null, removed ? "Logged out." : "Not logged in.");
    });

  program
    .command("upload <src>")
    .description("Upload a recording to the LookHere cloud and print its link. Blur is burned in, as in export.")
    .option("--folder <name>", "Put it in this folder (made if missing)")
    .option("--share [visibility]", "Share link: public (anyone with the link) or org. Bare --share = public. Default: org (members only)")
    .option("--title <title>", "Title (default: the recording title)")
    .option("--allow-identity", "Upload even when your name or email is still in the text data (default: stop)")
    .option("--json", "Print JSON")
    .action(async (srcArg: string, o: { folder?: string; share?: string | true; title?: string; allowIdentity?: boolean; json?: boolean }) => {
      const share = o.share === true ? "public" : (o.share ?? "org");
      if (share !== "public" && share !== "org") throw new CliError(EXIT.usage, `--share takes public or org, not "${share}".`);
      const done = await uploadRecording(srcArg, { share, folder: o.folder, title: o.title, home: home(), allowIdentity: o.allowIdentity });
      print(o.json, done, done.share_url ?? done.id);
    });

  program
    .command("unshare <link>")
    .description("Revoke a share link (URL or share id) of an uploaded recording. The recording stays in the cloud")
    .option("--json", "Print JSON")
    .action(async (link: string, o: { json?: boolean }) => {
      const r = await unshare(link, home());
      print(o.json, r, `Revoked share link ${r.share_id}. It no longer opens.`);
    });

  program
    .command("delete <recording>")
    .description("Delete an uploaded recording (cloud id, or a share URL of it). All its share links stop working")
    .option("--json", "Print JSON")
    .action(async (rec: string, o: { json?: boolean }) => {
      const r = await deleteUpload(rec, home());
      print(o.json, r, `Deleted uploaded recording ${r.id}. Its share links no longer open.`);
    });

  program
    .command("billing")
    .description("Show the plan of your org: uploads this month, storage, members")
    .option("--json", "Print JSON (the API answer)")
    .action(async (o: { json?: boolean }) => {
      const config = readCloud(home());
      needKey(config);
      const appUrl = appUrlOf(config);
      let b: Billing;
      try {
        b = (await (await cloudFetch(`${config.apiUrl}/v1/billing`, config)).json()) as Billing;
      } catch (err) {
        if (err instanceof CliError && err.apiCode === "missing_scope") {
          throw new CliError(EXIT.usage, `This key cannot read billing. Make a new key with billing scopes in the web app, or open ${appUrl}/billing.`);
        }
        throw err;
      }
      print(o.json, b, billingText(b, appUrl));
    });

  program
    .command("upgrade")
    .description("Make a checkout link for the Pro plan and print it. Give the link to a human to pay")
    .option("--yearly", "Pay per year (default: per month)")
    .option("--seats <n>", "Seats (default: the member count)")
    .option("--json", "Print JSON")
    .action(async (o: { yearly?: boolean; seats?: string; json?: boolean }) => {
      const seats = o.seats === undefined ? undefined : Number(o.seats);
      if (seats !== undefined && !(Number.isInteger(seats) && seats >= 1)) throw new CliError(EXIT.usage, `--seats takes a whole number of 1 or more, not "${o.seats}".`);
      const config = readCloud(home());
      needKey(config);
      let url: string;
      try {
        const res = await cloudFetch(`${config.apiUrl}/v1/billing/checkout`, config, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...(o.yearly && { interval: "year" }), ...(seats !== undefined && { seats }) }),
        });
        url = ((await res.json()) as { url: string }).url;
      } catch (err) {
        // This key or user cannot start a checkout here: give the billing page, where an owner can pay.
        if (!(err instanceof CliError && err.apiCode && UPGRADE_FALLBACK.has(err.apiCode))) throw err;
        url = `${appUrlOf(config)}/billing?upgrade=pro`;
      }
      print(o.json, { url }, `Open this link to pay: ${url}`);
    });
}
