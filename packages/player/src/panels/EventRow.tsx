import { memo, useCallback, type ComponentType } from "react";
import { cn } from "@/lib/utils";
import { formatTime } from "../player/time";

export type RowProps<T> = { item: T; expanded: boolean };

type EventRowProps<T extends { t: number }> = {
  item: T;
  index: number;
  /** Top offset in the list (px), from the virtualizer. */
  start: number;
  /** Fixed row height (px). Missing = the row is measured (it can grow). */
  height?: number;
  /** After the play head. */
  faded: boolean;
  /** The last row at or before the play head. */
  current: boolean;
  /** The open row (its detail shows next to the list). */
  selected?: boolean;
  expanded: boolean;
  Row: ComponentType<RowProps<T>>;
  onSelect(item: T, index: number): void;
  measure?: (el: HTMLElement | null) => void;
  /** Grid columns of the row (after the time column). */
  columns: string;
  /** Row tone (for example the error background). */
  className?: string;
};

/**
 * One list row: the time, then the panel's own cells. Memoized, so a play-head step only
 * re-renders the rows whose `faded` or `current` changed.
 */
function EventRowImpl<T extends { t: number }>({
  item,
  index,
  start,
  height,
  faded,
  current,
  selected,
  expanded,
  Row,
  onSelect,
  measure,
  columns,
  className,
}: EventRowProps<T>) {
  const click = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      onSelect(item, index);
      // Mouse click: drop focus, so Space plays instead of clicking the row again.
      if (e.detail > 0) e.currentTarget.blur();
    },
    [item, index, onSelect],
  );
  return (
    <li
      ref={measure}
      data-index={index}
      data-current={current || undefined}
      data-selected={selected || undefined}
      className="absolute inset-x-0 top-0"
      style={{ transform: `translateY(${start}px)`, height }}
    >
      <button
        type="button"
        onClick={click}
        aria-expanded={expanded || undefined}
        className={cn(
          // Dense 32px rows: 18px line + 7px padding. Body text in ink-2, data cells set their own mono.
          "group/row text-ink-2 relative grid h-full min-h-8 w-full items-baseline gap-x-3 border-b border-border px-4 py-[7px] text-left text-xs leading-[18px] outline-none transition-[opacity,background-color] duration-150",
          "hover:bg-muted focus-visible:bg-muted focus-visible:ring-ring/50 focus-visible:ring-2 focus-visible:ring-inset",
          className,
          faded && "opacity-50",
          current && "bg-lookhere-soft hover:bg-lookhere-soft",
          selected && "ring-lookhere/60 ring-1 ring-inset",
        )}
        aria-current={selected || undefined}
        style={{ gridTemplateColumns: `2.25rem ${columns}` }}
      >
        <span className="text-muted-foreground font-mono text-[11px] tabular-nums">{formatTime(item.t)}</span>
        <Row item={item} expanded={expanded} />
      </button>
    </li>
  );
}

export const EventRow = memo(EventRowImpl) as typeof EventRowImpl;
