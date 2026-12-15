import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Recording } from "@lookhere/format/browser";
import { z } from "zod";
import { readActions, readAnnotations, readConsole, readMarks, readNetwork, readSummary, type Out } from "./core/read.js";
import { oneLine } from "./errors.js";

/**
 * The MCP read tools, shared by `lookhere mcp` (stdio) and the cloud `/mcp` endpoint.
 * No Node imports here: this file also runs in a Cloudflare Worker.
 */

export const srcInput = z.string().describe("Recording id, recording folder, .lookhere.html file or share URL");

/** All read tools only read one recording of the caller (MCP tool annotations). */
export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const limitInput = z.number().int().nonnegative().optional().describe("At most n items (default 50)");
export const msInput = z.number().int().nonnegative();

export const json = (value: unknown): CallToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });

/** Runs `fn`; a thrown error becomes `isError` with its first line. */
export function tool<A>(fn: (args: A) => Promise<CallToolResult>): (args: A) => Promise<CallToolResult> {
  return async (args) => {
    try {
      return await fn(args);
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: oneLine(err) }] };
    }
  };
}

export type FramesArgs = { src: string; overview?: boolean; at?: number[]; raw?: boolean };

export type ReadToolsOptions = {
  /** Loads the recording for `src`. Throw for not found / no access. */
  load: (src: string) => Promise<Recording>;
  /** `read_frames`. Without it, the tool answers with an error (no ffmpeg, e.g. in a Worker). */
  frames?: (args: FramesArgs) => Promise<CallToolResult>;
  /** The error text of `read_frames` when `frames` is not given. */
  framesMissing?: string;
  /** Do not register `read_frames` (a server that cannot make frames). */
  noFrames?: boolean;
  /** The description of the `src` input (the remote server takes only ids and share URLs). */
  srcDescription?: string;
};

/** Registers read_summary, read_console, read_network, read_actions, read_marks, read_annotations, read_frames. */
export function registerReadTools(server: McpServer, o: ReadToolsOptions): void {
  const src = o.srcDescription ? z.string().describe(o.srcDescription) : srcInput;
  const limit = limitInput;
  const reader = <F>(read: (ex: Recording, f: F) => Out) =>
    tool<F & { src: string }>(async (args) => json(read(await o.load(args.src), args).json));

  server.registerTool(
    "read_summary",
    {
      title: "Read recording summary",
      description: "Start here. Overview of a LookHere bug recording: title, page URL, duration, counts, the first errors and the marks (steps with expected and actual)",
      inputSchema: { src },
      annotations: READ_ONLY,
    },
    reader((ex) => readSummary(ex)),
  );
  server.registerTool(
    "read_console",
    {
      title: "Read console",
      description: "Console messages and uncaught exceptions of a recording",
      annotations: READ_ONLY,
      inputSchema: {
        src,
        level: z.string().optional().describe("Only these levels, e.g. error,warn"),
        after: msInput.optional().describe("Only from this time (ms)"),
        limit,
      },
    },
    reader(readConsole),
  );
  server.registerTool(
    "read_network",
    {
      title: "Read network",
      description: "Network requests of a recording: method, URL, status, timing; bodies on request",
      annotations: READ_ONLY,
      inputSchema: {
        src,
        status: z.string().optional().describe("Only these statuses, e.g. 4xx,5xx or 404 (4xx/5xx also list 2xx with an error in the body)"),
        failed: z.boolean().optional().describe("Only requests that failed (no response)"),
        host: z.string().optional().describe("Only this host (and its subdomains)"),
        method: z.string().optional().describe("Only this method, e.g. POST"),
        bodies: z.boolean().optional().describe("Include request and response bodies"),
        limit,
      },
    },
    reader(readNetwork),
  );
  server.registerTool(
    "read_actions",
    { title: "Read actions", description: "What the user did in a recording: clicks, inputs, key presses and scrolls", inputSchema: { src }, annotations: READ_ONLY },
    reader((ex) => readActions(ex)),
  );
  server.registerTool(
    "read_marks",
    { title: "Read marks", description: "Marks (chapters, steps) of a recording, with expected and actual for the failing step", inputSchema: { src }, annotations: READ_ONLY },
    reader((ex) => readMarks(ex)),
  );
  server.registerTool(
    "read_annotations",
    { title: "Read annotations", description: "Annotations (boxes, arrows, text) on the video: where the recorder points at the bug", inputSchema: { src }, annotations: READ_ONLY },
    reader((ex) => readAnnotations(ex)),
  );
  if (o.noFrames) return;
  server.registerTool(
    "read_frames",
    {
      title: "Read video frames",
      annotations: READ_ONLY,
      description:
        "Video frames as JPEG images: a 3x3 overview grid with time labels, or frames at given times. Blur annotations are burned in (as in a share link) unless raw",
      inputSchema: {
        src,
        overview: z.boolean().optional().describe("One 3x3 grid of 9 frames"),
        at: z.array(msInput).min(1).optional().describe("Frames at these times (ms)"),
        raw: z.boolean().optional().describe("Frames as recorded, without the blur annotations burned in"),
      },
    },
    tool(async (args: FramesArgs) => {
      if (!o.frames) throw new Error(o.framesMissing ?? "read_frames is not available here.");
      return o.frames(args);
    }),
  );
}
