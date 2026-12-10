/** Zoom steps for the video: fit, 1.5x, 2x. */
export const ZOOMS = [1, 1.5, 2] as const;

/** Pan offset in percent of the frame size (0 = centered). */
export type Pan = { x: number; y: number };

export const NO_PAN: Pan = { x: 0, y: 0 };

/** The next zoom step (wraps back to fit). */
export function nextZoom(z: number): number {
  const i = ZOOMS.findIndex((s) => s === z);
  return ZOOMS[(i + 1) % ZOOMS.length] ?? 1;
}

/** Keeps the video edge inside the frame: at zoom `z` the pan can go (z - 1) / 2 of the frame each way. */
export function clampPan(p: Pan, z: number): Pan {
  const max = (Math.max(z, 1) - 1) * 50;
  const clamp = (v: number) => Math.max(-max, Math.min(max, v)) || 0;
  return { x: clamp(p.x), y: clamp(p.y) };
}

/** Pan after a drag of `dx`, `dy` px in a frame of `w` x `h` px. */
export function panBy(p: Pan, dx: number, dy: number, w: number, h: number, z: number): Pan {
  if (w <= 0 || h <= 0) return clampPan(p, z);
  return clampPan({ x: p.x + (dx / w) * 100, y: p.y + (dy / h) * 100 }, z);
}

/** CSS transform for the box that holds the video and its overlay, so both move as one. */
export function zoomTransform(z: number, p: Pan): string {
  if (z <= 1) return "none";
  return `translate(${p.x}%, ${p.y}%) scale(${z})`;
}

/** Enters fullscreen on `el`, or leaves it when something is fullscreen. */
export function toggleFullscreen(el: HTMLElement | null): void {
  if (typeof document === "undefined") return;
  const done = document.fullscreenElement ? document.exitFullscreen?.() : el?.requestFullscreen?.();
  done?.catch(() => {});
}
