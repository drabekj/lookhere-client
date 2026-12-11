import type { Annotation } from "@lookhere/format";
import type { Page } from "playwright-core";

/**
 * Input of a live annotation (`lookhere annotate`, `annotate()`, MCP `add_annotation`).
 * Exactly one of `rect` (video px) or `selector` (CSS, resolved to a rect through CDP at that moment).
 */
export type AnnotateInput = {
  shape: Annotation["shape"];
  forMs: number;
  /** Start, ms from the recording start. Default: now. */
  atMs?: number;
  rect?: { x: number; y: number; w: number; h: number };
  selector?: string;
  text?: string;
  color?: string;
};

export type Rect = Annotation["rect"];
type Size = { width: number; height: number };
type Scale = { x: number; y: number };
/**
 * How page CSS px map to video px: `video = offset + css * scale`, clipped to `size` (the video).
 * `offset` is set when the page is drawn smaller inside the video, with bars (the viewport
 * changed after the first frame; see `frameMap` in capture/video.ts). Default 0.
 */
export type FrameMap = { size: Size; scale: Scale; offset?: { x: number; y: number } };

const SELECTOR_TIMEOUT_MS = 2000;

/**
 * CSS px box of the first element that matches `selector`, clipped to the viewport (CSS px).
 * Uses Playwright's utility world: it does not run page JS or read storage or cookies.
 * Waits up to 2 s for a match.
 */
export async function resolveSelector(page: Page, selector: string, viewport: Size): Promise<Rect> {
  const loc = page.locator(selector).first();
  let box: { x: number; y: number; width: number; height: number } | null;
  try {
    box = await loc.boundingBox({ timeout: SELECTOR_TIMEOUT_MS });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") throw new Error(`No element matches "${selector}".`);
    throw new Error(`Bad selector "${selector}": ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
  }
  // No box: display none or detached. visibility:hidden has a box, but isVisible() is false.
  if (!box || box.width <= 0 || box.height <= 0 || !(await loc.isVisible().catch(() => false))) {
    throw new Error(`Element "${selector}" is hidden.`);
  }
  const r = clip({ x: box.x, y: box.y, w: box.width, h: box.height }, viewport);
  if (!r) throw new Error(`Element "${selector}" is off screen; scroll to it first.`);
  return r;
}

/**
 * The annotations of a live recording. Every change calls `save` with the full list (the
 * caller writes `annotations.json`). Selector rects come in CSS px: before the first frame
 * the scale is not known, so they are held in CSS px (and saved like that) until
 * `onFirstFrame`, then scaled to video px and clipped to the frame, the same as actions.
 */
export class Annotations {
  private readonly items: Annotation[] = [];
  private readonly held: Annotation[] = [];
  private frame: FrameMap | undefined;

  constructor(
    private readonly author: string,
    private readonly save: (list: Annotation[]) => void,
  ) {}

  get list(): readonly Annotation[] {
    return this.items;
  }

  /** True while some rects are still CSS px (no frame yet). */
  get pending(): boolean {
    return this.held.length > 0;
  }

  /** `rect` is video px; `cssRect` (from a selector) is CSS px. Give exactly one. */
  add(a: Omit<AnnotateInput, "atMs" | "rect"> & { fromMs: number; rect?: Rect; cssRect?: Rect }): Annotation {
    const fromMs = Math.max(0, Math.round(a.fromMs));
    const ann: Annotation = {
      id: `a${nextId(this.items)}`,
      fromMs,
      toMs: fromMs + Math.round(a.forMs),
      shape: a.shape,
      rect: a.rect ? { ...a.rect } : { ...a.cssRect! },
      ...(a.selector !== undefined ? { selector: a.selector } : {}),
      ...(a.text !== undefined ? { text: a.text } : {}),
      ...(a.color !== undefined ? { color: a.color } : {}),
      author: this.author,
    };
    if (a.cssRect) {
      if (this.frame) ann.rect = rectToVideo(ann.rect, this.frame);
      else this.held.push(ann);
    }
    this.items.push(ann);
    this.save(this.items);
    return { ...ann, rect: { ...ann.rect } };
  }

  /** First frame: frame size and video px per CSS px. Scales the held rects. */
  onFirstFrame(size: Size, scale: Scale): void {
    this.onFrameMap({ size, scale });
  }

  /**
   * The CSS px -> video px map now (first frame, or a viewport change later). New selector rects
   * use it; on the first call the held rects are scaled with it. Rects already scaled stay.
   */
  onFrameMap(map: FrameMap): void {
    this.frame = map;
    if (this.held.length === 0) return;
    for (const a of this.held.splice(0)) a.rect = rectToVideo(a.rect, this.frame);
    this.save(this.items);
  }
}

/** Next number after the highest `a<n>` id. */
function nextId(list: readonly Annotation[]): number {
  let max = 0;
  for (const a of list) {
    const n = /^a(\d+)$/.exec(a.id);
    if (n) max = Math.max(max, Number(n[1]));
  }
  return max + 1;
}

/** CSS px -> video px, rounded and clipped to the frame. A rect fully outside keeps 1 px. */
export function rectToVideo(r: Rect, f: FrameMap): Rect {
  const ox = f.offset?.x ?? 0;
  const oy = f.offset?.y ?? 0;
  const x0 = Math.round(ox + r.x * f.scale.x);
  const y0 = Math.round(oy + r.y * f.scale.y);
  const x1 = Math.round(ox + (r.x + r.w) * f.scale.x);
  const y1 = Math.round(oy + (r.y + r.h) * f.scale.y);
  const c = clip({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, f.size);
  return c ?? { x: Math.min(Math.max(0, x0), f.size.width - 1), y: Math.min(Math.max(0, y0), f.size.height - 1), w: 1, h: 1 };
}

/** Intersection of `r` with `[0, size]`, or undefined when it is empty. */
function clip(r: Rect, size: Size): Rect | undefined {
  const x0 = Math.max(0, r.x);
  const y0 = Math.max(0, r.y);
  const x1 = Math.min(size.width, r.x + r.w);
  const y1 = Math.min(size.height, r.y + r.h);
  if (x1 <= x0 || y1 <= y0) return undefined;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
