import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import type { RowProps } from "./EventRow";
import { NetworkDetail, NetworkDrawer } from "./NetworkDrawer";
import {
  BODY_ERROR_TAG,
  formatMs,
  inBodyError,
  isBad,
  isFetchXhr,
  isFirstParty,
  splitUrl,
  statusLabel,
  statusText,
  statusTone,
  type NetworkItem,
} from "./network";
import { Toolbar, type FilterOption } from "./Toolbar";
import { nearestAt } from "../player/deepLink";
import { EmptyAction, ROW_PX, VirtualList } from "./VirtualList";

export type NetworkFilter = "all" | "errors" | "fetch";

export const NETWORK_FILTERS: readonly FilterOption<NetworkFilter>[] = [
  { value: "all", label: "All" },
  {
    value: "errors",
    label: "Errors",
    title: "Failed requests, 4xx/5xx, and 2xx with an error in the body",
  },
  { value: "fetch", label: "Fetch/XHR" },
];

/** Method, path, status, type, time. */
const COLUMNS = "var(--lh-net-cols)";
/** Set inside the @container (an element cannot query itself): under 28rem the Type column hides, so the path keeps room. */
const COLUMN_VARS =
  "[--lh-net-cols:2.75rem_minmax(0,1fr)_2.75rem_3.75rem_3.5rem] @max-[28rem]:[--lh-net-cols:2.75rem_minmax(0,1fr)_2.75rem_3.5rem]";

function matches(e: NetworkItem, f: NetworkFilter, q: string): boolean {
  if (f === "errors" && !isBad(e)) return false;
  if (f === "fetch" && !isFetchXhr(e)) return false;
  if (!q) return true;
  return `${e.method} ${e.url} ${statusText(e)} ${e.resourceType}`.toLowerCase().includes(q);
}

const NetworkRow = memo(function NetworkRow({ item: e }: RowProps<NetworkItem>) {
  const { path, host } = splitUrl(e.url);
  const bad = isBad(e);
  const inBody = inBodyError(e);
  return (
    <>
      <span className="text-foreground truncate font-mono text-[11px] font-medium">{e.method}</span>
      <span className="min-w-0 truncate font-mono text-[12px]" title={e.url}>
        <span className={cn(bad && "text-destructive")}>{path}</span>
        {inBody !== undefined && (
          <span
            className="bg-destructive/10 text-destructive ml-2 rounded-sm px-1 py-px font-sans text-[10.5px] font-medium"
            title={inBody}
          >
            {BODY_ERROR_TAG}
          </span>
        )}
        {host && <span className="text-muted-foreground ml-2 text-[11px]">{host}</span>}
      </span>
      <span
        className={cn("font-mono text-[11px] font-medium tabular-nums", statusTone(e))}
        title={e.failed ?? (inBody !== undefined ? `${statusText(e)}: ${inBody}` : undefined)}
      >
        {statusLabel(e)}
      </span>
      <span className="text-muted-foreground truncate font-mono text-[11px] @max-[28rem]:hidden">{e.resourceType.toLowerCase()}</span>
      <span className="text-muted-foreground text-right font-mono text-[11px] tabular-nums">{formatMs(e.durationMs)}</span>
    </>
  );
});

const tone = (e: NetworkItem) => (isBad(e) ? "bg-destructive/[0.05] hover:bg-destructive/10" : undefined);

const HEADER = (
  <>
    <span>Method</span>
    <span>Path</span>
    <span>Status</span>
    <span className="@max-[28rem]:hidden">Type</span>
    <span className="text-right">Duration</span>
  </>
);

export type NetworkState = {
  filter: NetworkFilter;
  query: string;
  /** Hide requests to other sites than the recorded page. */
  hideThirdParty: boolean;
};

type NetworkPanelProps = {
  items: NetworkItem[];
  /** The recorded page URL (`manifest.env.url`). Decides first- and third-party. */
  pageUrl: string;
  t: number;
  seek(ms: number): void;
  state: NetworkState;
  onState(s: NetworkState): void;
  /** True when the panel is hidden (other tab, collapsed dock, scoped-empty). Closes the drawer. */
  hidden?: boolean;
  /** Deep link (`#t=..&tab=network`): open the shown request nearest to `ms`. A new object = pick again. */
  pick?: { ms: number };
};

export const NetworkPanel = memo(function NetworkPanel({
  items,
  pageUrl,
  t,
  seek,
  state,
  onState,
  hidden,
  pick,
}: NetworkPanelProps) {
  const [selected, setSelected] = useState<NetworkItem | null>(null);
  // Opened by a deep link: the detail scrolls to the response body.
  const [linked, setLinked] = useState(false);
  // Where the detail shows: the drawer (a row click), or inline next to the list (a deep link, so the
  // video and the steps stay in view). While inline is open, row clicks change the inline detail.
  const [inline, setInline] = useState(false);
  // The panel stays mounted when hidden, so close the drawer when it hides.
  useEffect(() => {
    if (hidden) {
      setSelected(null);
      setInline(false);
    }
  }, [hidden]);
  const q = state.query.trim().toLowerCase();
  const firstParty = useMemo(() => items.filter((e) => isFirstParty(e.url, pageUrl)), [items, pageUrl]);
  const thirdParty = items.length - firstParty.length;
  const pool = state.hideThirdParty ? firstParty : items;
  const shown = useMemo(() => pool.filter((e) => matches(e, state.filter, q)), [pool, state.filter, q]);
  // The deep link already moved the play head, so open the drawer only (no seek).
  useEffect(() => {
    if (!pick || hidden) return;
    const e = nearestAt(shown, pick.ms, isBad);
    if (e) {
      setSelected(e);
      setLinked(true);
      setInline(true);
    }
    // Only a new pick opens the drawer, not later list changes.
  }, [pick]);
  const onSelect = useCallback(
    (e: NetworkItem) => {
      seek(e.t);
      setSelected(e);
      setLinked(false);
    },
    [seek],
  );
  const onClose = useCallback(() => {
    setSelected(null);
    setInline(false);
  }, []);
  const onExpand = useCallback(() => setInline(false), []);
  const onFilter = useCallback((filter: NetworkFilter) => onState({ ...state, filter }), [state, onState]);
  const onQuery = useCallback((query: string) => onState({ ...state, query }), [state, onState]);
  const onHide = useCallback((hideThirdParty: boolean) => onState({ ...state, hideThirdParty }), [state, onState]);
  const onShowThirdParty = useCallback(() => onHide(false), [onHide]);
  const onClear = useCallback(() => onState({ ...state, filter: "all", query: "" }), [state, onState]);
  const filtered = state.filter !== "all" || q !== "";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Toolbar
        label="Request filter"
        options={NETWORK_FILTERS}
        filter={state.filter}
        onFilter={onFilter}
        query={state.query}
        onQuery={onQuery}
        placeholder="Filter requests"
        count={filtered ? `${shown.length} of ${pool.length}` : undefined}
      />
      {thirdParty > 0 && (
        <div className="text-muted-foreground flex h-8 shrink-0 items-center justify-between gap-2 border-b px-4 text-xs">
          <label className="hover:text-foreground flex cursor-pointer items-center gap-1.5 select-none">
            <input
              type="checkbox"
              checked={state.hideThirdParty}
              onChange={(e) => onHide(e.target.checked)}
              className="accent-lookhere size-3.5 cursor-pointer"
            />
            Hide third-party
          </label>
          {state.hideThirdParty && (
            <span className="font-mono text-[11px] tabular-nums" title="Requests to other sites than the recorded page">
              {thirdParty} hidden
            </span>
          )}
        </div>
      )}
      <div className="@container flex min-h-0 flex-1 flex-col">
        <div className={cn("flex min-h-0 flex-1 flex-col @min-[40rem]:flex-row", COLUMN_VARS)}>
          <VirtualList
            selected={inline ? selected : undefined}
            items={shown}
            label="Network"
            t={t}
            Row={NetworkRow}
            onSelect={onSelect}
            columns={COLUMNS}
            rowHeight={ROW_PX}
            rowClass={tone}
            header={HEADER}
            empty={
              items.length === 0 ? (
                "No requests recorded."
              ) : pool.length === 0 ? (
                <>
                  Only third-party requests. <EmptyAction onClick={onShowThirdParty}>Show third-party</EmptyAction>
                </>
              ) : (
                <>
                  No requests match the filter. <EmptyAction onClick={onClear}>Clear filter</EmptyAction>
                </>
              )
            }
          />
          {inline && selected && (
            <NetworkDetail
              e={selected}
              onClose={onClose}
              onExpand={onExpand}
              toBody={linked}
              className="border-t @max-[40rem]:h-[56%] @max-[40rem]:shrink-0 @min-[40rem]:w-[44%] @min-[40rem]:max-w-[30rem] @min-[40rem]:shrink-0 @min-[40rem]:border-t-0 @min-[40rem]:border-l"
            />
          )}
        </div>
      </div>
      <NetworkDrawer event={inline ? null : selected} onClose={onClose} toBody={linked} />
    </div>
  );
});
