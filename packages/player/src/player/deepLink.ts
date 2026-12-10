import { PANEL_TABS, type PanelTab } from "../panels/Panels";

/**
 * A deep link into the player: `#t=<seconds>&tab=<panel>&scope=all`.
 * `t` is seconds (`100`, `99.8`) or `m:ss` (`1:40`). `tab` is a panel id (`network`) or its number (`3`).
 * `scope` is `step` (default: rows of the step at `t`) or `all` (rows of all steps).
 * Unknown or bad values are left out, so a bad link opens the player as usual.
 */
export type DeepLink = {
  /** Time in ms. */
  t?: number;
  tab?: PanelTab;
  /** True = the dock lists all steps (`scope=all`). */
  all?: boolean;
};

function parseTime(v: string): number | undefined {
  const s = v.trim().replace(/s$/i, "");
  const parts = s.split(":");
  if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return undefined;
  const sec = parts.reduce((acc, p) => acc * 60 + Number(p), 0);
  return Number.isFinite(sec) ? Math.round(sec * 1000) : undefined;
}

function parseTab(v: string): PanelTab | undefined {
  const s = v.trim().toLowerCase();
  if (/^[1-9]$/.test(s)) return PANEL_TABS[Number(s) - 1];
  return (PANEL_TABS as readonly string[]).includes(s) ? (s as PanelTab) : undefined;
}

/** Reads `location.hash` (with or without the `#`). */
export function parseDeepLink(hash: string): DeepLink {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const out: DeepLink = {};
  const t = params.get("t");
  if (t !== null) {
    const ms = parseTime(t);
    if (ms !== undefined) out.t = ms;
  }
  const tab = params.get("tab");
  if (tab !== null) {
    const id = parseTab(tab);
    if (id) out.tab = id;
  }
  const scope = params.get("scope")?.trim().toLowerCase();
  if (scope === "all") out.all = true;
  return out;
}

/** The item nearest to `ms`. On a tie, a failed one wins (it is what the link is about), then the earlier one. */
export function nearestAt<T extends { t: number }>(items: readonly T[], ms: number, bad?: (item: T) => boolean): T | undefined {
  let best: T | undefined;
  let bestD = Infinity;
  for (const it of items) {
    const d = Math.abs(it.t - ms);
    if (d < bestD || (d === bestD && best !== undefined && bad?.(it) && !bad(best))) {
      best = it;
      bestD = d;
    }
  }
  return best;
}
