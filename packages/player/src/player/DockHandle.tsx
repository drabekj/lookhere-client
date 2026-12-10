import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import { DOCK_STEP_PX, type Dock } from "./dock";

type DockHandleProps = { dock: Dock; controls: string };

/**
 * The drag edge of the evidence dock: its top edge at the bottom, its left edge on the right.
 * It sits on the dock border and takes no space. Keys: arrows by 24 px, Home / End, double-click resets.
 */
export function DockHandle({ dock, controls }: DockHandleProps) {
  const { side, size, min, max, setSize, commit, reset } = dock;
  const bottom = side === "bottom";
  const drag = useRef<{ id: number; from: number; size: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const pos = (e: PointerEvent) => (bottom ? e.clientY : e.clientX);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.focus();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { id: e.pointerId, from: pos(e), size };
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    // The dock grows when the edge moves up (bottom) or left (right).
    // Saved once, on drag end.
    setSize(d.size + d.from - pos(e), false);
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
    commit();
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const grow = bottom ? "ArrowUp" : "ArrowLeft";
    const shrink = bottom ? "ArrowDown" : "ArrowRight";
    let next: number | null = null;
    if (e.key === grow) next = size + DOCK_STEP_PX;
    else if (e.key === shrink) next = size - DOCK_STEP_PX;
    else if (e.key === "Home") next = min;
    else if (e.key === "End") next = max;
    if (next === null) return;
    // Prevented keys do not run player shortcuts or scroll the page.
    e.preventDefault();
    setSize(next);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="Resize evidence dock"
      aria-controls={controls}
      // aria-orientation is the line itself: a horizontal line for the bottom dock.
      aria-orientation={bottom ? "horizontal" : "vertical"}
      aria-valuenow={size}
      aria-valuemin={min}
      aria-valuemax={max}
      title="Drag to resize. Double-click to reset."
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={onKeyDown}
      onDoubleClick={reset}
      className={cn(
        "group/handle relative z-20 shrink-0 touch-none outline-none select-none",
        // An 11 px hit area over the 1 px dock border, with negative margins so it takes no space.
        bottom ? "-mb-[6px] -mt-[5px] h-[11px] w-full cursor-row-resize" : "-mr-[6px] -ml-[5px] h-full w-[11px] cursor-col-resize",
      )}
    >
      {/* The line: the accent on hover, focus and drag. */}
      <span
        aria-hidden
        className={cn(
          "bg-lookhere pointer-events-none absolute opacity-0 transition-opacity duration-150 motion-reduce:transition-none",
          "group-hover/handle:opacity-60 group-focus-visible/handle:opacity-100 group-data-[dragging]/handle:opacity-100",
          bottom ? "inset-x-0 top-[4px] h-[2px]" : "inset-y-0 left-[4px] w-[2px]",
        )}
      />
      {/* The grip: always a little visible, so the edge looks draggable. */}
      <span
        aria-hidden
        className={cn(
          "bg-line pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition-colors duration-150 motion-reduce:transition-none",
          "group-hover/handle:bg-lookhere group-focus-visible/handle:bg-lookhere group-data-[dragging]/handle:bg-lookhere",
          "group-focus-visible/handle:ring-ring/50 group-focus-visible/handle:ring-2",
          bottom ? "h-[5px] w-9" : "h-9 w-[5px]",
        )}
      />
    </div>
  );
}
