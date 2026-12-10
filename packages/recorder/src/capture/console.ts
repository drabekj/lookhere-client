import type { RecordingEvent } from "@lookhere/format";
import type { CDPSession } from "playwright-core";
import type { Sanitizer } from "../sanitize.js";
import type { Clock } from "./clock.js";
import { sanitizeUrlsInText } from "./text.js";

type Level = Extract<RecordingEvent, { type: "console" }>["level"];
type RemoteObject = {
  type: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
};
type CallFrame = { functionName: string; url: string; lineNumber: number; columnNumber: number };

const CONSOLE_LEVELS: Record<string, Level> = {
  log: "log",
  info: "info",
  warning: "warn",
  error: "error",
  assert: "error",
  debug: "debug",
};
const LOG_LEVELS: Record<string, Level> = { verbose: "debug", info: "info", warning: "warn", error: "error" };

/** Emits `console` events (console API + browser log) and `error` events (uncaught exceptions). */
export async function attachConsole(
  cdp: CDPSession,
  clock: Clock,
  sink: (e: RecordingEvent) => void,
  s: Sanitizer,
): Promise<void> {
  const clean = (text: string) => sanitizeUrlsInText(text, s);

  cdp.on("Runtime.consoleAPICalled", (p) => {
    const frame = p.stackTrace?.callFrames[0];
    sink({
      t: clock.fromWallMs(p.timestamp),
      type: "console",
      level: CONSOLE_LEVELS[p.type] ?? "log",
      text: clean(p.args.map(formatArg).join(" ")),
      ...(frame?.url ? { source: { url: s.url(frame.url), line: frame.lineNumber + 1 } } : {}),
    });
  });

  cdp.on("Runtime.exceptionThrown", (p) => {
    const d = p.exceptionDetails;
    const description = d.exception?.description;
    // `description` is "Error: msg\n    at ...": first line is the message, the rest the stack.
    const message = description?.split("\n")[0] ?? d.text;
    const frames = d.stackTrace?.callFrames ?? [];
    const stack = frames.length > 0 ? frames.map(formatFrame).join("\n") : description;
    sink({
      t: clock.fromWallMs(p.timestamp),
      type: "error",
      text: clean(message),
      ...(stack ? { stack: clean(stack) } : {}),
    });
  });

  cdp.on("Log.entryAdded", ({ entry }) => {
    sink({
      t: clock.fromWallMs(entry.timestamp),
      type: "console",
      level: LOG_LEVELS[entry.level] ?? "log",
      text: clean(entry.text),
      ...(entry.url ? { source: { url: s.url(entry.url), line: (entry.lineNumber ?? 0) + 1 } } : {}),
    });
  });

  await Promise.all([cdp.send("Runtime.enable"), cdp.send("Log.enable")]);
}

function formatArg(a: RemoteObject): string {
  if (a.type === "string") return String(a.value);
  if (a.unserializableValue !== undefined) return a.unserializableValue;
  if (a.type === "undefined") return "undefined";
  if (a.value !== undefined) return typeof a.value === "object" ? JSON.stringify(a.value) : String(a.value);
  return a.description ?? a.type;
}

function formatFrame(f: CallFrame): string {
  const where = `${f.url}:${f.lineNumber + 1}:${f.columnNumber + 1}`;
  return `    at ${f.functionName || "<anonymous>"} (${where})`;
}
