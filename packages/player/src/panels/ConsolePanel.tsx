import { memo, useCallback, useMemo, useState } from "react";
import { Bug, ChevronRight, CircleX, Info, TriangleAlert } from "lucide-react";
import type { RecordingEvent } from "@lookhere/format/browser";
import { cn } from "@/lib/utils";
import type { RowProps } from "./EventRow";
import { Toolbar, type FilterOption } from "./Toolbar";
import { EmptyAction, VirtualList } from "./VirtualList";

export type ConsoleItem = Extract<RecordingEvent, { type: "console" | "error" }>;
export type ConsoleFilter = "all" | "errors" | "warnings" | "info";
type Level = "error" | "warn" | "info" | "log" | "debug";

export const CONSOLE_FILTERS: readonly FilterOption<ConsoleFilter>[] = [
  { value: "all", label: "All" },
  { value: "errors", label: "Errors" },
  { value: "warnings", label: "Warnings" },
  { value: "info", label: "Info", title: "Log, info and debug" },
];

export function levelOf(e: ConsoleItem): Level {
  return e.type === "error" ? "error" : e.level;
}

export function matchesConsoleFilter(e: ConsoleItem, f: ConsoleFilter): boolean {
  const l = levelOf(e);
  if (f === "errors") return l === "error";
  if (f === "warnings") return l === "warn";
  if (f === "info") return l === "log" || l === "info" || l === "debug";
  return true;
}

function matchesQuery(e: ConsoleItem, q: string): boolean {
  if (!q) return true;
  const hay = e.type === "error" ? `${e.text}\n${e.stack ?? ""}` : `${e.text}\n${e.source?.url ?? ""}`;
  return hay.toLowerCase().includes(q);
}

/** Long or multi-line rows open on click. */
function expandable(e: ConsoleItem): boolean {
  return (e.type === "error" && !!e.stack) || e.text.includes("\n") || e.text.length > 90;
}

/** "app.js:12" from a source URL. */
function sourceLabel(url: string, line: number): string {
  const name = url.replace(/[?#].*$/, "").split("/").filter(Boolean).pop() ?? url;
  return `${name}:${line}`;
}

const ICONS = { error: CircleX, warn: TriangleAlert, info: Info, debug: Bug, log: null } as const;

const ConsoleRow = memo(function ConsoleRow({ item: e, expanded }: RowProps<ConsoleItem>) {
  const level = levelOf(e);
  const Icon = ICONS[level];
  const canOpen = expandable(e);
  return (
    <>
      <span className="flex h-full items-start pt-px">
        {Icon ? (
          <Icon
            className={cn(
              "size-3.5",
              level === "error" && "text-destructive",
              level === "warn" && "text-warning",
              (level === "info" || level === "debug") && "text-muted-foreground",
            )}
            aria-label={level}
          />
        ) : canOpen ? (
          <ChevronRight
            className={cn("text-muted-foreground size-3.5 transition-transform", expanded && "rotate-90")}
            aria-hidden="true"
          />
        ) : null}
      </span>
      <span className="min-w-0 font-mono text-[12px] leading-[18px]">
        <span
          className={cn(
            "block",
            expanded ? "break-words whitespace-pre-wrap" : "truncate",
            level === "error" && "text-destructive",
            level === "warn" && "text-warning",
            level === "debug" && "text-muted-foreground",
          )}
          title={expanded ? undefined : e.text}
        >
          {e.type === "error" && <span className="font-medium">Uncaught </span>}
          {e.text}
        </span>
        {expanded && e.type === "error" && e.stack && (
          <span className="text-muted-foreground mt-1 block break-words whitespace-pre-wrap">{e.stack.trim()}</span>
        )}
      </span>
      <span
        className="text-muted-foreground max-w-[9rem] truncate text-right font-mono text-[11px]"
        title={e.type === "console" && e.source ? `${e.source.url}:${e.source.line}` : undefined}
      >
        {e.type === "console" && e.source ? sourceLabel(e.source.url, e.source.line) : ""}
      </span>
    </>
  );
});

function rowTone(e: ConsoleItem): string | undefined {
  // Only errors get a tinted row; warnings show in warning ink.
  return levelOf(e) === "error" ? "bg-destructive/[0.06] hover:bg-destructive/10" : undefined;
}

export type ConsoleState = { filter: ConsoleFilter; query: string };

type ConsolePanelProps = {
  items: ConsoleItem[];
  t: number;
  seek(ms: number): void;
  state: ConsoleState;
  onState(s: ConsoleState): void;
};

export const ConsolePanel = memo(function ConsolePanel({ items, t, seek, state, onState }: ConsolePanelProps) {
  const [open, setOpen] = useState<ReadonlySet<ConsoleItem>>(new Set());
  const q = state.query.trim().toLowerCase();
  const shown = useMemo(
    () => items.filter((e) => matchesConsoleFilter(e, state.filter) && matchesQuery(e, q)),
    [items, state.filter, q],
  );
  const onSelect = useCallback(
    (e: ConsoleItem) => {
      seek(e.t);
      if (!expandable(e)) return;
      setOpen((prev) => {
        const next = new Set(prev);
        if (!next.delete(e)) next.add(e);
        return next;
      });
    },
    [seek],
  );
  const isExpanded = useCallback((e: ConsoleItem) => open.has(e), [open]);
  const onFilter = useCallback((filter: ConsoleFilter) => onState({ ...state, filter }), [state, onState]);
  const onQuery = useCallback((query: string) => onState({ ...state, query }), [state, onState]);
  const onClear = useCallback(() => onState({ filter: "all", query: "" }), [onState]);
  const filtered = state.filter !== "all" || q !== "";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar
        label="Console level"
        options={CONSOLE_FILTERS}
        filter={state.filter}
        onFilter={onFilter}
        query={state.query}
        onQuery={onQuery}
        placeholder="Filter console"
        count={filtered ? `${shown.length} of ${items.length}` : undefined}
      />
      <VirtualList
        items={shown}
        label="Console"
        t={t}
        Row={ConsoleRow}
        onSelect={onSelect}
        columns="1rem minmax(0,1fr) auto"
        isExpanded={isExpanded}
        rowClass={rowTone}
        empty={
          items.length === 0 ? (
            "No console messages."
          ) : (
            <>
              No messages match the filter. <EmptyAction onClick={onClear}>Clear filter</EmptyAction>
            </>
          )
        }
      />
    </div>
  );
});
