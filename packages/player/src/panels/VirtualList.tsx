import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { cn } from "@/lib/utils";
import { EventRow, type RowProps } from "./EventRow";
import { useFollow } from "./useFollow";

type VirtualListProps<T extends { t: number }> = {
  /** Sorted by `t`. */
  items: T[];
  /** List name for screen readers and tests. */
  label: string;
  t: number;
  Row: ComponentType<RowProps<T>>;
  onSelect(item: T, index: number): void;
  /** Grid columns of a row, after the time column. */
  columns: string;
  /** Fixed row height. Missing = rows are measured. */
  rowHeight?: number;
  estimate?: number;
  isExpanded?: (item: T) => boolean;
  /** Row tone, for example the error background. Must be stable. */
  rowClass?: (item: T) => string | undefined;
  /** Shown when `items` is empty. */
  empty: ReactNode;
  /** Column header, aligned with the rows. */
  header?: ReactNode;
  /** The open row (its detail shows). It gets a ring, and the list scrolls to it when it changes. */
  selected?: T | null;
};

/** Dense row height (px). */
export const ROW_PX = 32;

/** Rows outside the view kept in the DOM, for smooth scrolling. */
const OVERSCAN = 8;

/** An empty state: one line on what is missing, then (optional) one action. */
export function EmptyLine({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="text-muted-foreground px-4 py-10 text-center text-[13px]" data-testid={testId}>
      {children}
    </div>
  );
}

/** The one action of an empty line, as a link-style button. */
export function EmptyAction({ onClick, children }: { onClick(): void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="text-lookhere focus-visible:ring-ring/50 rounded-xs font-medium underline-offset-2 hover:underline focus-visible:underline focus-visible:ring-2 focus-visible:outline-none"
    >
      {children}
    </button>
  );
}

/** A virtual list of timed rows: only the visible rows are in the DOM. Follows the play head. */
export function VirtualList<T extends { t: number }>({
  items,
  label,
  t,
  Row,
  onSelect,
  columns,
  rowHeight,
  estimate = ROW_PX,
  isExpanded,
  rowClass,
  empty,
  header,
  selected,
}: VirtualListProps<T>) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => el,
    estimateSize: () => rowHeight ?? estimate,
    overscan: OVERSCAN,
  });
  // Fixed rows: scroll in whole rows, so the top row is never cut in half. Measured rows: the virtualizer.
  const scrollToIndex = useCallback(
    (i: number) => {
      if (rowHeight === undefined || !el) return virtualizer.scrollToIndex(i, { align: "auto" });
      const top = i * rowHeight;
      const view = el.clientHeight;
      if (top >= el.scrollTop && top + rowHeight <= el.scrollTop + view) return;
      el.scrollTop = top < el.scrollTop ? top : Math.max(0, Math.ceil((top + rowHeight - view) / rowHeight) * rowHeight);
    },
    [virtualizer, rowHeight, el],
  );
  const follow = useMemo(() => ({ scrollEl: el, scrollToIndex }), [el, scrollToIndex]);
  const current = useFollow(items, t, follow);
  const measure = rowHeight === undefined ? virtualizer.measureElement : undefined;
  const selectedIndex = selected ? items.indexOf(selected) : -1;
  useEffect(() => {
    if (selectedIndex >= 0 && el) scrollToIndex(selectedIndex);
  }, [selectedIndex, el, scrollToIndex]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {header && items.length > 0 && (
        <div
          className="text-muted-foreground bg-surface grid h-7 shrink-0 items-center gap-x-3 border-b px-4 text-[11px] font-medium"
          style={{ gridTemplateColumns: `2.25rem ${columns}` }}
        >
          <span>Time</span>
          {header}
        </div>
      )}
      <div ref={setEl} data-virtual-scroll className={cn("lookhere-scroll min-h-0 flex-1 overflow-auto")}>
        {items.length === 0 ? (
          <EmptyLine>{empty}</EmptyLine>
        ) : (
          // Fixed rows get one spare row of room at the end, so a scroll to the last row can stop on a whole row.
          <ul aria-label={label} className="relative w-full" style={{ height: virtualizer.getTotalSize() + (rowHeight ?? 0) }}>
            {virtualizer.getVirtualItems().map((v) => {
              const item = items[v.index]!;
              return (
                <EventRow
                  key={v.key}
                  item={item}
                  index={v.index}
                  start={v.start}
                  height={rowHeight}
                  faded={item.t > t}
                  current={v.index === current}
                  selected={v.index === selectedIndex}
                  expanded={isExpanded?.(item) ?? false}
                  Row={Row}
                  onSelect={onSelect}
                  measure={measure}
                  columns={columns}
                  className={rowClass?.(item)}
                />
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
