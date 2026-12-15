import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Annotation } from "@lookhere/format";
import { z } from "zod";
import pkg from "../package.json" with { type: "json" };
import { addAnnotation, addComment, addMark, addSkip, setIntro } from "./core/write.js";
import { readFrames } from "./frames.js";
import { json, msInput as ms, registerReadTools, tool } from "./mcpRead.js";
import { isUrl, loadSource, type Source } from "./source.js";

/**
 * `lookhere mcp`: the CLI read and write commands as MCP tools over stdio (one core, two surfaces).
 * The read tools live in `mcpRead.ts` (shared with the cloud `/mcp` endpoint).
 * A read tool returns `JSON.stringify` of what the CLI prints with `--json`. Errors give
 * `isError: true` with the CLI error text. Nothing else may write to stdout.
 */

const target = {
  recording: z.string().optional().describe("Recording id or folder. A running one is reached live."),
  session: z.string().optional().describe("Session id (default: $LOOKHERE_SESSION or the only running one)"),
};

/**
 * `loadSource`, but a `.lookhere.html` file (or a share URL) is decoded once per path and mtime:
 * the server is long-lived, and each decode writes the whole video to a new temp folder (removed on exit).
 */
const htmlCache = new Map<string, { mtimeMs: number; source: Promise<Source> }>();

async function load(src: string, video = false): Promise<Source> {
  if (isUrl(src)) return loadSource(src, { video });
  if (!/\.html?$/i.test(src)) return loadSource(src);
  const path = resolve(src);
  let mtimeMs: number;
  try {
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    return loadSource(src); // not found: the same error as the CLI
  }
  const hit = htmlCache.get(path);
  if (hit?.mtimeMs === mtimeMs) return hit.source;
  if (hit) void hit.source.then((s) => rmSync(dirname(s.videoPath), { recursive: true, force: true }), () => undefined);
  const source = loadSource(src);
  const entry = { mtimeMs, source };
  htmlCache.set(path, entry);
  source.catch(() => htmlCache.get(path) === entry && htmlCache.delete(path));
  return source;
}

export function mcpServer(home: () => string): McpServer {
  const server = new McpServer({ name: "lookhere", version: pkg.version });

  registerReadTools(server, {
    load: async (src) => (await load(src)).recording,
    frames: async (args) => {
      const { recording, videoPath } = await load(args.src, true);
      const out = mkdtempSync(join(tmpdir(), "lookhere-frames-"));
      try {
        const { frames } = await readFrames(recording, videoPath, args, out);
        return {
          content: frames.flatMap((f) => [
            { type: "text" as const, text: JSON.stringify({
              times: f.times,
              ...(f.labels !== undefined ? { labels: f.labels } : {}),
              ...(f.blurred !== undefined ? { blurred: f.blurred } : {}),
            }) },
            { type: "image" as const, data: readFileSync(f.path).toString("base64"), mimeType: "image/jpeg" },
          ]),
        };
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    },
  });

  server.registerTool(
    "add_mark",
    {
      description: "Add a step mark to the running recording, or to a finished recording (needs atMs)",
      inputSchema: {
        label: z.string(),
        narration: z
          .string()
          .optional()
          .describe('Text to speak for this step. Casual, like a developer on a laptop mic: first person, short, at most one filler ("Okay, so I hit Save. And, uh, nothing happens."). Never salesy.'),
        expected: z.string().optional().describe("What should happen at this step"),
        actual: z.string().optional().describe("What happens at this step"),
        dull: z.boolean().optional().describe("The part up to the next mark is dull: the player plays it fast"),
        atMs: ms.optional().describe("Time from the recording start (default: now)"),
        ...target,
      },
    },
    tool(async ({ recording, session, ...m }) => json(await addMark(home(), { recording, session }, m))),
  );
  server.registerTool(
    "add_annotation",
    {
      description:
        "Draw a box, arrow, text, blur or spotlight on the video. Use rect (video px) or selector (running recording only). A finished recording needs atMs and rect.",
      inputSchema: {
        shape: Annotation.shape.shape.default("box"),
        forMs: z.number().int().positive().default(3000).describe("How long it shows (ms)"),
        atMs: ms.optional().describe("Start, ms from the recording start (default: now)"),
        rect: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }).optional().describe("Area in video px"),
        selector: z.string().optional().describe("CSS selector of an element on the page"),
        text: z.string().optional(),
        color: z.string().optional(),
        ...target,
      },
    },
    tool(async ({ recording, session, ...a }) => json(await addAnnotation(home(), { recording, session }, a))),
  );
  server.registerTool(
    "add_comment",
    {
      description: "Add a comment to a recording. Author default: $LOOKHERE_AUTHOR, else Claude.",
      inputSchema: {
        recording: z.string().describe("Recording id or folder"),
        body: z.string(),
        atMs: ms.optional().describe("Time on the video (ms)"),
        author: z.string().optional(),
      },
    },
    tool(async ({ recording, ...c }) => json(await addComment(home(), recording, c))),
  );
  server.registerTool(
    "add_skip",
    {
      description: "Mark a dull part of the video: the player plays it fast (never cut). Author default: $LOOKHERE_AUTHOR, else Claude.",
      inputSchema: {
        recording: z.string().describe("Recording id or folder"),
        fromMs: ms,
        toMs: ms,
        reason: z.string().optional().describe("Why it is dull, e.g. loading"),
        author: z.string().optional(),
      },
    },
    tool(async ({ recording, ...k }) => json(await addSkip(home(), recording, k))),
  );
  server.registerTool(
    "set_intro",
    {
      description: 'Set the intro text and kind of a finished recording. No text = from kind + title ("Bug report: <title>.").',
      inputSchema: {
        recording: z.string().describe("Recording id or folder"),
        text: z.string().optional(),
        kind: z.enum(["bug", "feature", "demo"]).optional(),
      },
    },
    tool(async ({ recording, ...o }) => {
      const r = await setIntro(home(), recording, o);
      return json({ kind: r.kind, intro: r.intro });
    }),
  );
  return server;
}

/** Serves until stdin closes. */
export async function serveMcp(home: () => string): Promise<void> {
  await mcpServer(home).connect(new StdioServerTransport());
}
