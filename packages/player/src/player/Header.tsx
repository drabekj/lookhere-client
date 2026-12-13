import { memo, useState, type ReactNode } from "react";
import { CircleX, CloudAlert, Keyboard, Moon, Sun, TriangleAlert } from "lucide-react";
import type { Manifest } from "@lookhere/format/browser";
import { AuthorChip, authorInfo } from "@/ui/author-chip";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";
import { formatDuration, hostOf, jiraKey } from "./time";

type HeaderProps = {
  manifest: Manifest;
  /** Duration shown in the header (ms). Falls back to event times when the video is missing. */
  durationMs: number;
  /** Console errors and exceptions (same rule as the Console badge and the step chips). Shown when above 0. */
  errorCount?: number;
  /** First-party failed requests (same rule as the Network badge). Shown when above 0. */
  failedRequests?: number;
  dark: boolean;
  onToggleTheme(): void;
  /** Slot for the "Copy for agent" menu (Task 11 fills it). */
  copyForAgent?: ReactNode;
};

const SHORTCUTS: [string, string][] = [
  ["Space", "Play or pause"],
  ["J / L", "Back or forward 5 s"],
  ["K", "Pause"],
  [", / .", "Back or forward 1 frame"],
  ["M / Shift M", "Next or previous step"],
  ["1-5", "Dock tabs"],
  ["F", "Full screen"],
  ["Z", "Zoom video (fit, 1.5x, 2x)"],
  ["C", "Captions on or off"],
  ["A", "Show actions"],
  ["D", "Show or hide the evidence dock"],
  ["S", "This step or all"],
  ["B", "Speed up quiet parts on or off"],
];

/** Brand: the serif text wordmark `lookhere` (no picture mark, guide "Icons and logo"). Hidden under 600px: the header keeps 2 rows. */
function Wordmark() {
  return (
    <span
      role="img"
      aria-label="LookHere"
      data-slot="wordmark"
      className="lh-wordmark text-foreground shrink-0 pb-px text-[19px] select-none max-[599px]:hidden"
    >
      lookhere
      <span className="lh-wordmark-tld">.dev</span>
    </span>
  );
}

const META =
  "text-muted-foreground flex min-w-0 shrink-[2] items-center gap-x-4 gap-y-1 text-xs leading-4 whitespace-nowrap max-[899px]:order-last max-[899px]:basis-full max-[899px]:flex-wrap";
const META_HOSTED =
  "text-muted-foreground flex min-w-0 shrink-[2] flex-wrap items-center gap-x-4 gap-y-1 overflow-hidden text-xs leading-4 whitespace-nowrap min-[900px]:h-4 max-[899px]:order-last max-[899px]:basis-full";

/** A host page fills the header slots and sets the class `lh-hosted` on `<html>` before the player renders. */
function isHosted(): boolean {
  return typeof document !== "undefined" && document.documentElement.classList.contains("lh-hosted");
}

export const Header = memo(function Header({
  manifest,
  durationMs,
  errorCount = 0,
  failedRequests = 0,
  dark,
  onToggleTheme,
  copyForAgent,
}: HeaderProps) {
  const { author, links, env } = manifest;
  const host = hostOf(env.url);
  const themeLabel = dark ? "Switch to light theme" : "Switch to dark theme";
  const [hosted] = useState(isHosted);
  const problems = (
    <>
      {errorCount > 0 && (
        <span className="text-destructive inline-flex shrink-0 items-center gap-1 tabular-nums">
          <CircleX className="size-3.5" aria-hidden="true" />
          {errorCount === 1 ? "1 error" : `${errorCount} errors`}
        </span>
      )}
      {failedRequests > 0 && (
        <span className="text-destructive inline-flex shrink-0 items-center gap-1 tabular-nums">
          <CloudAlert className="size-3.5" aria-hidden="true" />
          {failedRequests === 1 ? "1 failed request" : `${failedRequests} failed requests`}
        </span>
      )}
      {manifest.incomplete && (
        <span className="text-destructive inline-flex shrink-0 items-center gap-1">
          <TriangleAlert className="size-3.5" aria-hidden="true" />
          Recording stopped early
        </span>
      )}
    </>
  );
  return (
    <header className="bg-background flex h-14 shrink-0 items-center gap-4 border-b px-4 max-[899px]:h-auto max-[899px]:min-h-14 max-[899px]:flex-wrap max-[899px]:gap-y-1 max-[899px]:py-2">
      {/* Under 900px: wordmark, title and buttons on row 1, the meta on its own row below (`contents` + order).
          Under 600px the title gets its own row (2 lines max), so the buttons do not crush it. */}
      <div className="flex min-w-0 flex-1 items-center gap-4 max-[899px]:contents">
        {/* Empty. A host page can fill these (React never renders children into them). `empty:hidden`: no space when empty. */}
        <div data-lh-slot="start" className="empty:hidden flex items-center gap-2" />
        <Wordmark />
        <span aria-hidden="true" className="bg-border h-4 w-px shrink-0 max-[599px]:hidden" />
        <h1
          className="text-foreground min-w-0 shrink truncate text-base leading-[22px] font-[550] tracking-[-0.01em] max-[899px]:flex-1 max-[599px]:line-clamp-2 max-[599px]:basis-full max-[599px]:whitespace-normal"
          title={manifest.title}
        >
          {manifest.title}
        </h1>
        {/* Default (the file export): the meta as it always was, problems last.
            On a host page (`lh-hosted`) from 900px: one 16px line. An item that does not fit wraps to a hidden second
            line, so it goes away as a whole (never cut, never under the host buttons). The problems come first, so they stay longest. */}
        <div className={hosted ? META_HOSTED : META}>
          {hosted && problems}
          <AuthorChip author={authorInfo(author.name, author)} size="sm" showName label="Recorded by" className="shrink-0" />
          {links.jira.map((link) => (
            <Badge key={link} variant="outline" className="shrink-0 font-mono" asChild>
              <a href={/^https?:/.test(link) ? link : undefined} target="_blank" rel="noreferrer">
                {jiraKey(link)}
              </a>
            </Badge>
          ))}
          {/* Narrow no-break space: in the mono font a normal space is as wide as a digit ("32  s"). */}
          <span data-testid="header-duration" className="shrink-0 font-mono tabular-nums">
            {formatDuration(durationMs).replaceAll(" ", "\u202f")}
          </span>
          <span className="min-w-0 truncate font-mono" title={env.url}>
            {host}
          </span>
          {!hosted && problems}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {copyForAgent}
        <div data-lh-slot="end" className="empty:hidden flex items-center gap-2" />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label="Keyboard shortcuts">
              <Keyboard />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end" className="px-3 py-2.5">
            <p className="text-foreground mb-2 font-[550]">Keyboard shortcuts</p>
            <dl className="grid grid-cols-[auto_auto] items-center gap-x-4 gap-y-1.5">
              {SHORTCUTS.map(([k, label]) => (
                <div key={k} className="contents">
                  <dt>
                    <kbd className="bg-muted text-foreground rounded-xs px-1 py-px font-mono text-[11px] leading-[14px] font-medium">{k}</kbd>
                  </dt>
                  <dd className="text-ink-2">{label}</dd>
                </div>
              ))}
            </dl>
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon" className="text-muted-foreground" onClick={onToggleTheme} aria-label={themeLabel}>
              {dark ? <Sun /> : <Moon />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">{themeLabel}</TooltipContent>
        </Tooltip>
      </div>
    </header>
  );
});
