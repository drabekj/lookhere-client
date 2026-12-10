import { memo, useCallback } from "react";
import { ArrowDownUp, Globe, Keyboard, MousePointer2, TextCursorInput, type LucideIcon } from "lucide-react";
import type { RecordingEvent } from "@lookhere/format/browser";
import type { RowProps } from "./EventRow";
import { ROW_PX, VirtualList } from "./VirtualList";

export type ActionItem = Extract<RecordingEvent, { type: "action" | "navigation" }>;

const KINDS: Record<string, [LucideIcon, string]> = {
  click: [MousePointer2, "Click"],
  input: [TextCursorInput, "Input"],
  keypress: [Keyboard, "Key"],
  scroll: [ArrowDownUp, "Scroll"],
  load: [Globe, "Load"],
  spa: [Globe, "Route"],
};

/** What the row shows after the selector: the text, the typed value, or "•••" for a masked value. */
export function actionDetail(e: Extract<RecordingEvent, { type: "action" }>): string | undefined {
  if (e.masked) return "•••";
  if (e.value !== undefined) return e.value;
  return e.text;
}

const ActionRow = memo(function ActionRow({ item: e }: RowProps<ActionItem>) {
  const [Icon, label] = KINDS[e.kind] ?? [Globe, e.kind];
  const nav = e.type === "navigation";
  const detail = nav ? undefined : actionDetail(e);
  return (
    <>
      <span className="flex items-start pt-px">
        <Icon className={nav ? "text-foreground size-3.5" : "text-muted-foreground size-3.5"} aria-hidden="true" />
      </span>
      <span className="text-foreground font-medium">{label}</span>
      {nav ? (
        <span className="text-foreground min-w-0 truncate font-mono text-[12px]" title={e.url}>
          {e.url}
        </span>
      ) : (
        <span className="min-w-0 truncate" title={[e.selector, detail].filter(Boolean).join("  ")}>
          <span className="text-muted-foreground font-mono text-[12px]">{e.selector}</span>
          {detail !== undefined && (
            <span className="ml-2" title={e.masked ? "Masked value" : undefined}>
              {e.type === "action" && e.value === undefined && !e.masked ? `"${detail}"` : detail}
            </span>
          )}
        </span>
      )}
    </>
  );
});

// Page loads and route changes split the list into pages: a quiet surface band, no accent.
const tone = (e: ActionItem) => (e.type === "navigation" ? "bg-surface" : undefined);

type ActionsPanelProps = { items: ActionItem[]; t: number; seek(ms: number): void };

export const ActionsPanel = memo(function ActionsPanel({ items, t, seek }: ActionsPanelProps) {
  const onSelect = useCallback((e: ActionItem) => seek(e.t), [seek]);
  return (
    <VirtualList
      items={items}
      label="Actions"
      t={t}
      Row={ActionRow}
      onSelect={onSelect}
      columns="1rem 3.25rem minmax(0,1fr)"
      rowHeight={ROW_PX}
      rowClass={tone}
      empty="No actions recorded."
    />
  );
});
