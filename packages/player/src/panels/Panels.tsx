import { memo, useCallback, useMemo, useState } from "react";
import { ChevronDown, ChevronUp, CircleX, PanelBottom, PanelRight } from "lucide-react";
import { errorEvents, type Recording, type RecordingEvent } from "@lookhere/format/browser";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group";
import type { PanelView } from "../LookHerePlayer";
import { recordingSource } from "../agentPrompts";
import type { DockSide } from "../player/dock";
import { ActionsPanel, type ActionItem } from "./ActionsPanel";
import { AgentPanel } from "./AgentPanel";
import { ConsolePanel, type ConsoleItem, type ConsoleState } from "./ConsolePanel";
import { InfoPanel } from "./InfoPanel";
import { countFailedRequests, isFirstParty, type NetworkItem } from "./network";
import { NetworkPanel, type NetworkState } from "./NetworkPanel";
import { EmptyAction, EmptyLine } from "./VirtualList";

/** Tab ids in shortcut order (`1`-`5`). */
export const PANEL_TABS = ["actions", "console", "network", "info", "agent"] as const;
export type PanelTab = (typeof PANEL_TABS)[number];
const LABELS: Record<PanelTab, string> = {
  actions: "Actions",
  console: "Console",
  network: "Network",
  info: "Info",
  agent: "Agent",
};

export type PanelsProps = {
  recording: Recording;
  view: PanelView;
  /** Active tab, 1-based (`1` = Actions). Missing = the panel keeps its own tab. */
  tab?: number;
  onTabChange?(n: number): void;
  /** File name or id for the Agent tab CLI snippets. Default: see recordingSource. */
  source?: string;
  /** Gives the source when `source` is missing (see LookHerePlayerProps). */
  resolveSource?: () => Promise<string>;
  /**
   * The active step window. With "This step" on, Actions, Console and Network show only rows with
   * `fromMs <= t < toMs` (`toMs` may be Infinity). `label` names it in the empty line ("step 2").
   * Missing = no steps: the "This step | All" switch is hidden.
   */
  scope?: PanelScope;
  /** "This step" (true) or "All" (false). Missing = the panel keeps its own (default: This step). */
  scoped?: boolean;
  onScopedChange?(scoped: boolean): void;
  /** Collapsed = only the tab bar shows. Missing = the panel keeps its own (default: open). */
  collapsed?: boolean;
  onCollapsedChange?(collapsed: boolean): void;
  /** Where the dock is. With onSideChange, the tab bar shows a bottom / right toggle. */
  side?: DockSide;
  onSideChange?(side: DockSide): void;
  /** Deep link: open the network request nearest to `ms` (Network tab only). A new object = pick again. */
  pick?: { ms: number };
};

export type PanelScope = { fromMs: number; toMs: number; label: string };

type Lists = { actions: ActionItem[]; console: ConsoleItem[]; network: NetworkItem[] };

/** The events of each tab, sorted by time (stable, so same-time events keep their order). */
function splitEvents(events: RecordingEvent[]): Lists {
  const out: Lists = { actions: [], console: [], network: [] };
  for (const e of events) {
    // Pointer moves are noise in the list (the cursor on the video shows them).
    if (e.type === "navigation" || (e.type === "action" && e.kind !== "move")) out.actions.push(e);
    else if (e.type === "console" || e.type === "error") out.console.push(e);
    else if (e.type === "network") out.network.push(e);
  }
  for (const list of Object.values(out) as { t: number }[][]) list.sort((a, b) => a.t - b.t);
  return out;
}

type Window = Pick<PanelScope, "fromMs" | "toMs">;
const inScope = (t: number, s: Window) => t >= s.fromMs && t < s.toMs;

/** The rows of each tab that fall in the scope window. Lists are sorted, but a plain filter is fast enough. */
function scopeLists(lists: Lists, s: Window): Lists {
  return {
    actions: lists.actions.filter((e) => inScope(e.t, s)),
    console: lists.console.filter((e) => inScope(e.t, s)),
    network: lists.network.filter((e) => inScope(e.t, s)),
  };
}

type TabBarProps = {
  /** Rows per tab in the current scope (mono, muted). */
  counts: Partial<Record<PanelTab, number>>;
  consoleErrors: number;
  networkErrors: number;
  /** Show the "This step | All" switch (only while open). */
  canScope: boolean;
  scoped: boolean;
  onScoped(scoped: boolean): void;
  collapsed: boolean;
  onCollapsed(collapsed: boolean): void;
  side: DockSide;
  onSide?(side: DockSide): void;
};

const SCOPES = [
  ["step", "This step", "Rows of the active step (S)"],
  ["all", "All", "All rows (S)"],
] as const;

const TabBar = memo(function TabBar({
  counts,
  consoleErrors,
  networkErrors,
  canScope,
  scoped,
  onScoped,
  collapsed,
  onCollapsed,
  side,
  onSide,
}: TabBarProps) {
  const badges: Partial<Record<PanelTab, number>> = { console: consoleErrors, network: networkErrors };
  const dockLabel = collapsed ? "Show evidence dock" : "Hide evidence dock";
  const sideLabel = side === "bottom" ? "Dock on the right" : "Dock at the bottom";
  return (
    // Narrow docks: the controls wrap to a second row instead of covering the tabs.
    <div className={cn("flex min-h-10 shrink-0 flex-wrap items-stretch gap-x-3 px-4", !collapsed && "border-b")}>
      <TabsList className="max-w-full min-w-max justify-start overflow-x-auto">
        {PANEL_TABS.map((id, i) => {
          const n = badges[id] ?? 0;
          const count = counts[id] ?? 0;
          return (
            <TabsTrigger
              key={id}
              value={id}
              title={`${LABELS[id]} (${i + 1})`}
              // A click on the active tab of a collapsed dock opens it (Radix fires no change for it).
              onClick={collapsed ? () => onCollapsed(false) : undefined}
              className={cn(collapsed && "data-[state=active]:border-transparent")}
            >
              {LABELS[id]}
              {count > 0 && (
                <span data-testid="tab-count" className="text-muted-foreground font-mono text-[11px] font-normal tabular-nums">
                  {count}
                  <span className="sr-only"> rows</span>
                </span>
              )}
              {n > 0 && (
                <span
                  data-testid="tab-badge"
                  aria-label={id === "network" ? `${n} failed ${n === 1 ? "request" : "requests"}` : `${n} ${n === 1 ? "error" : "errors"}`}
                  className="text-destructive inline-flex items-center gap-0.5 font-mono text-[11px] font-medium tabular-nums"
                >
                  <CircleX className="size-3" aria-hidden="true" />
                  {n}
                </span>
              )}
            </TabsTrigger>
          );
        })}
      </TabsList>
      <div className="ml-auto flex h-10 shrink-0 items-center gap-2">
        {/* Collapsed = a calm strip: tabs, counts and the chevron only. */}
        {canScope && !collapsed && (
          <ToggleGroup
            type="single"
            variant="segmented"
            value={scoped ? "step" : "all"}
            onValueChange={(v) => v && onScoped(v === "step")}
            aria-label="Event scope"
          >
            {SCOPES.map(([value, label, title]) => (
              <ToggleGroupItem key={value} value={value} title={title}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        {onSide && !collapsed && (
          // The icon shows where the dock goes.
          <Button
            variant="ghost"
            size="icon"
            className="text-muted-foreground hover:text-foreground size-7"
            onClick={() => onSide(side === "bottom" ? "right" : "bottom")}
            aria-label={sideLabel}
            title={sideLabel}
          >
            {side === "bottom" ? <PanelRight /> : <PanelBottom />}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="text-muted-foreground hover:text-foreground size-7"
          onClick={() => onCollapsed(!collapsed)}
          aria-label={dockLabel}
          aria-expanded={!collapsed}
          title={`${dockLabel} (D)`}
        >
          {collapsed ? <ChevronUp /> : <ChevronDown />}
        </Button>
      </div>
    </div>
  );
});

/** What a tab lists, for its empty line ("No requests in step 2."). */
const NOUNS: Record<keyof Lists, string> = { actions: "actions", console: "console messages", network: "requests" };

/** The one line shown when the step has no rows of a tab, but the recording has. */
function ScopedEmpty({ noun, label, onShowAll }: { noun: string; label: string; onShowAll(): void }) {
  return (
    <EmptyLine testId="scoped-empty">
      No {noun} in {label}. <EmptyAction onClick={onShowAll}>Show all steps</EmptyAction>
    </EmptyLine>
  );
}

/** The DevTools panels on the right of the player: Actions, Console, Network, Info, Agent. */
export function Panels({
  recording,
  view,
  tab,
  onTabChange,
  source,
  resolveSource,
  scope,
  scoped: scopedProp,
  onScopedChange,
  collapsed: collapsedProp,
  onCollapsedChange,
  side = "bottom",
  onSideChange,
  pick,
}: PanelsProps) {
  const [ownTab, setOwnTab] = useState(1);
  const active = PANEL_TABS[(tab ?? ownTab) - 1] ?? "actions";
  const all = useMemo(() => splitEvents(recording.events), [recording.events]);
  const [ownScoped, setOwnScoped] = useState(true);
  const [ownCollapsed, setOwnCollapsed] = useState(false);
  const scopedOn = scopedProp ?? ownScoped;
  const collapsed = collapsedProp ?? ownCollapsed;
  const on = scope && scopedOn ? scope : undefined;
  const fromMs = on?.fromMs;
  const toMs = on?.toMs;
  const lists = useMemo(
    () => (fromMs === undefined || toMs === undefined ? all : scopeLists(all, { fromMs, toMs })),
    [all, fromMs, toMs],
  );
  // Same rule as errorEvents (the header and Info): Chrome's "Failed to load resource" lines for
  // failed requests do not count again. The list still shows them.
  const errors = useMemo(
    () => errorEvents(recording.events).filter((e) => e.type === "console" || e.type === "error"),
    [recording.events],
  );
  const consoleErrors = useMemo(
    () => (fromMs === undefined || toMs === undefined ? errors.length : errors.filter((e) => inScope(e.t, { fromMs, toMs })).length),
    [errors, fromMs, toMs],
  );
  const pageUrl = recording.manifest.env.url;
  // Same rule as the header count (countFailedRequests), on the rows in scope ("This step" or "All").
  const networkErrors = useMemo(() => countFailedRequests(lists.network, pageUrl), [lists, pageUrl]);
  const [consoleState, setConsoleState] = useState<ConsoleState>({ filter: "all", query: "" });
  const [networkState, setNetworkState] = useState<NetworkState>({ filter: "all", query: "", hideThirdParty: true });
  const shownNetwork = useMemo(
    () => (networkState.hideThirdParty ? lists.network.filter((e) => isFirstParty(e.url, pageUrl)).length : lists.network.length),
    [lists, pageUrl, networkState.hideThirdParty],
  );
  const counts = useMemo(
    () => ({ actions: lists.actions.length, console: lists.console.length, network: shownNetwork }),
    [lists, shownNetwork],
  );
  // A source still to resolve: the recording id until then, and when it fails.
  const resolving = source === undefined ? resolveSource : undefined;
  const src = useMemo(() => (resolving ? recording.manifest.id : recordingSource(recording, source)), [recording, source, resolving]);

  const setCollapsed = useCallback(
    (c: boolean) => {
      setOwnCollapsed(c);
      onCollapsedChange?.(c);
    },
    [onCollapsedChange],
  );
  const setScoped = useCallback(
    (s: boolean) => {
      setOwnScoped(s);
      onScopedChange?.(s);
    },
    [onScopedChange],
  );
  const showAll = useCallback(() => setScoped(false), [setScoped]);
  const onValueChange = useCallback(
    (v: string) => {
      const n = PANEL_TABS.indexOf(v as PanelTab) + 1;
      if (n < 1) return;
      setOwnTab(n);
      onTabChange?.(n);
      if (collapsed) setCollapsed(false);
    },
    [onTabChange, collapsed, setCollapsed],
  );

  const { t, seek } = view;
  const content = "mt-0 flex min-h-0 flex-1 flex-col";
  // The `hidden` attribute (Tailwind preflight makes it display: none), so screen readers skip it too.
  const shut = (id: PanelTab) => collapsed || id !== active;
  const body = "flex min-h-0 flex-1 flex-col";
  // Scoped and empty, but the recording has rows: one line with a way out.
  const emptyIn = (k: keyof Lists) => on !== undefined && lists[k].length === 0 && all[k].length > 0;
  const empty = (k: keyof Lists) => on && <ScopedEmpty noun={NOUNS[k]} label={on.label} onShowAll={showAll} />;
  return (
    <Tabs value={active} onValueChange={onValueChange} className={cn("flex h-full min-h-0 flex-col gap-0")}>
      <TabBar
        counts={counts}
        consoleErrors={consoleErrors}
        networkErrors={networkErrors}
        canScope={scope !== undefined}
        scoped={scopedOn}
        onScoped={setScoped}
        collapsed={collapsed}
        onCollapsed={setCollapsed}
        side={side}
        onSide={onSideChange}
      />
      {/* forceMount: a collapsed dock or a scoped-empty line hides the panels but keeps them mounted, so
          aria-controls stays valid and rows keep their scroll, open rows and drawer. */}
      <TabsContent forceMount value="actions" hidden={shut("actions")} className={content}>
        {emptyIn("actions") && empty("actions")}
        <div className={body} hidden={emptyIn("actions")}>
          <ActionsPanel items={lists.actions} t={t} seek={seek} />
        </div>
      </TabsContent>
      <TabsContent forceMount value="console" hidden={shut("console")} className={content}>
        {emptyIn("console") && empty("console")}
        <div className={body} hidden={emptyIn("console")}>
          <ConsolePanel items={lists.console} t={t} seek={seek} state={consoleState} onState={setConsoleState} />
        </div>
      </TabsContent>
      <TabsContent forceMount value="network" hidden={shut("network")} className={content}>
        {emptyIn("network") && empty("network")}
        <div className={body} hidden={emptyIn("network")}>
          <NetworkPanel
            items={lists.network}
            pageUrl={pageUrl}
            t={t}
            seek={seek}
            state={networkState}
            onState={setNetworkState}
            hidden={shut("network") || emptyIn("network")}
            pick={pick}
          />
        </div>
      </TabsContent>
      <TabsContent forceMount value="info" hidden={shut("info")} className={content}>
        <InfoPanel recording={recording} />
      </TabsContent>
      <TabsContent forceMount value="agent" hidden={shut("agent")} className={content}>
        <AgentPanel recording={recording} source={src} resolveSource={resolving} />
      </TabsContent>
    </Tabs>
  );
}
