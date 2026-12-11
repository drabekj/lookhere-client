import type { RecordingEvent } from "@lookhere/format";
import type { CDPSession } from "playwright-core";
import { rectToVideo, type FrameMap, type Rect } from "../annotate.js";
import type { Sanitizer } from "../sanitize.js";
import { ACTIONS_LISTENER } from "./actions-listener.js";
import type { Clock } from "./clock.js";
import { sanitizeUrlsInText } from "./text.js";

type ActionEvent = Extract<RecordingEvent, { type: "action" }>;

const WORLD = "lookhere";
const BINDING = "__lookhereAction";
const KINDS = new Set<ActionEvent["kind"]>(["click", "input", "keypress", "scroll", "move"]);
const MASK = "•••";
/** Same cap as the listener; also guards against a listener bug. */
const VALUE_MAX = 1000;
/** Same cap as the listener and the schema. */
const TICKS_MAX = 40;
const LABEL_MAX = 60;
const FLUSH_TIMEOUT_MS = 500;
/** A move closer than this (video px) to the last pointer point is held back. */
export const MOVE_MIN_PX = 12;
/** A held move is kept when no other move comes for this long (the pointer stopped). */
const MOVE_QUIET_MS = 250;

export type ActionsCapture = {
  /**
   * Best effort: reports inputs still inside their 500 ms debounce (same masking rules).
   * Gives up after `timeoutMs` per world, and when the target is gone.
   */
  flush(timeoutMs?: number): Promise<void>;
};

/**
 * Emits `action` events (click, input, keypress, scroll, move) from a listener in the isolated world
 * "lookhere". The binding exists only in that world, and calls from any other context are dropped.
 */
export async function attachActions(
  cdp: CDPSession,
  clock: Clock,
  sink: (e: RecordingEvent) => void,
  s: Sanitizer,
): Promise<ActionsCapture> {
  const worlds = new Set<number>();

  cdp.on("Runtime.executionContextCreated", ({ context }) => {
    if (context.name === WORLD) worlds.add(context.id);
  });
  cdp.on("Runtime.executionContextDestroyed", (p) => worlds.delete(p.executionContextId));
  cdp.on("Runtime.executionContextsCleared", () => worlds.clear());

  cdp.on("Runtime.bindingCalled", (p) => {
    if (p.name !== BINDING || !worlds.has(p.executionContextId)) return;
    const a = parse(p.payload);
    if (!a) return;
    const ev: ActionEvent = {
      t: typeof a.ts === "number" ? clock.fromWallMs(a.ts) : clock.now(),
      type: "action",
      kind: a.kind,
      // Element text and labels can hold a URL with a token.
      selector: sanitizeUrlsInText(a.selector, s),
    };
    if (a.kind === "move") {
      // Pointer position only: never text, value or a target.
      ev.selector = "";
      if (!isNum(a.x) || !isNum(a.y)) return;
      ev.x = a.x;
      ev.y = a.y;
      sink(ev);
      return;
    }
    if (typeof a.text === "string") ev.text = sanitizeUrlsInText(a.text, s);
    if (typeof a.label === "string" && a.label && (a.kind === "click" || a.kind === "input")) {
      ev.label = sanitizeUrlsInText(a.label.slice(0, LABEL_MAX), s);
    }
    if (a.masked === true) {
      ev.value = MASK;
      ev.masked = true;
      s.countInput();
    } else if (typeof a.value === "string") {
      ev.value = sanitizeUrlsInText(a.value.slice(0, VALUE_MAX), s);
    }
    if (a.kind === "input" && (a.control === "select" || a.control === "checkbox" || a.control === "radio")) ev.control = a.control;
    if (isNum(a.x)) ev.x = a.x;
    if (isNum(a.y)) ev.y = a.y;
    const rect = parseRect(a.rect);
    if (rect && (a.kind === "click" || a.kind === "input")) ev.rect = rect;
    if (a.kind === "scroll") scrollGesture(ev, a);
    sink(ev);
  });

  // Without Page.enable, Chrome does not run addScriptToEvaluateOnNewDocument scripts.
  await Promise.all([cdp.send("Runtime.enable"), cdp.send("Page.enable")]);
  await cdp.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: ACTIONS_LISTENER, worldName: WORLD });
  // The script above runs on the next document only; install it in the current one now.
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: WORLD,
  });
  worlds.add(executionContextId);
  await cdp.send("Runtime.evaluate", { expression: ACTIONS_LISTENER, contextId: executionContextId });

  return {
    async flush(timeoutMs = FLUSH_TIMEOUT_MS) {
      // The binding call is a CDP event sent while the expression runs, so it reaches our
      // listener before the evaluate response does.
      await Promise.all(
        [...worlds].map((contextId) =>
          cdp
            .send(
              "Runtime.evaluate",
              { expression: 'typeof __lookhereFlush === "function" && __lookhereFlush()', contextId },
              { timeout: timeoutMs },
            )
            .catch(() => {}),
        ),
      );
    },
  };
}

type Payload = {
  kind: ActionEvent["kind"];
  selector: string;
  text?: unknown;
  label?: unknown;
  value?: unknown;
  masked?: unknown;
  control?: unknown;
  x?: unknown;
  y?: unknown;
  rect?: unknown;
  fromX?: unknown;
  fromY?: unknown;
  durMs?: unknown;
  ticks?: unknown;
  ts?: unknown;
};

/** Scroll gesture fields (1.4.0). Bad values are left out; ms values are rounded. */
function scrollGesture(ev: ActionEvent, a: Payload): void {
  if (isNum(a.fromX)) ev.fromX = a.fromX;
  if (isNum(a.fromY)) ev.fromY = a.fromY;
  if (isNum(a.durMs) && a.durMs >= 0) ev.durMs = Math.round(a.durMs);
  if (Array.isArray(a.ticks)) {
    ev.ticks = a.ticks
      .filter((v): v is number => isNum(v) && v >= 0)
      .slice(0, TICKS_MAX)
      .map((v) => Math.round(v));
  }
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function parseRect(v: unknown): Rect | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = v as Record<string, unknown>;
  if (!isNum(r.x) || !isNum(r.y) || !isNum(r.w) || !isNum(r.h) || r.w <= 0 || r.h <= 0) return undefined;
  return { x: r.x, y: r.y, w: r.w, h: r.h };
}

function parse(payload: string): Payload | undefined {
  let v: unknown;
  try {
    v = JSON.parse(payload);
  } catch {
    return undefined;
  }
  if (!v || typeof v !== "object") return undefined;
  const p = v as Record<string, unknown>;
  if (!KINDS.has(p.kind as ActionEvent["kind"]) || typeof p.selector !== "string") return undefined;
  return p as Payload;
}

/**
 * Ruling R7: the listener sends CSS px; the recording uses video px (like annotation rects).
 * Pointer x/y (click, move) and rect are clipped to the frame. Scroll x/y and fromX/fromY are
 * page offsets: scaled, not clipped, no `offset`. No frame yet: nothing changes.
 */
export function scaleAction(e: ActionEvent, f: FrameMap | undefined): void {
  if (!f) return;
  const pointer = e.kind !== "scroll";
  const ox = pointer ? (f.offset?.x ?? 0) : 0;
  const oy = pointer ? (f.offset?.y ?? 0) : 0;
  if (e.x !== undefined) e.x = scale1(e.x, f.scale.x, pointer ? f.size.width : undefined, ox);
  if (e.y !== undefined) e.y = scale1(e.y, f.scale.y, pointer ? f.size.height : undefined, oy);
  if (e.fromX !== undefined) e.fromX = scale1(e.fromX, f.scale.x, undefined);
  if (e.fromY !== undefined) e.fromY = scale1(e.fromY, f.scale.y, undefined);
  if (e.rect) e.rect = rectToVideo(e.rect, f);
}

function scale1(v: number, s: number, size: number | undefined, offset = 0): number {
  const r = Math.round(offset + v * s);
  return size === undefined ? r : Math.min(Math.max(0, r), size - 1);
}

/**
 * Drops moves closer than 12 video px to the last pointer point (a move or a click).
 * Runs after scaling, so the rule is in video px. A dropped move is held: it is kept when
 * the pointer stops (no move for 250 ms) or at `flush()`, so the cursor ends where the
 * pointer stopped. Other actions pass through; a click replaces a held move.
 * The listener already sends at most 1 move per 100 ms, and this keeps a subset of them.
 */
export class MoveFilter {
  private last: { x: number; y: number } | undefined;
  private held: ActionEvent | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly emit: (e: ActionEvent) => void) {}

  push(e: ActionEvent): void {
    if (e.kind === "click" && e.x !== undefined && e.y !== undefined) {
      this.drop();
      this.last = { x: e.x, y: e.y };
    } else if (e.kind === "move" && e.x !== undefined && e.y !== undefined) {
      const l = this.last;
      if (l && Math.hypot(e.x - l.x, e.y - l.y) < MOVE_MIN_PX) {
        this.held = e;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => this.flush(), MOVE_QUIET_MS);
        this.timer.unref?.();
        return;
      }
      this.drop();
      this.last = { x: e.x, y: e.y };
    }
    this.emit(e);
  }

  /** Emits the held move, if it is not at the last point. */
  flush(): void {
    const h = this.held;
    this.drop();
    if (!h || (h.x === this.last?.x && h.y === this.last?.y)) return;
    this.last = { x: h.x!, y: h.y! };
    this.emit(h);
  }

  private drop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.held = undefined;
  }
}
