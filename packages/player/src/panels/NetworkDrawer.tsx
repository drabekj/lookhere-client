import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";
import { Check, ChevronRight, Copy, Maximize2, X } from "lucide-react";
import { JsonView } from "react-json-view-lite";
import { useCopy } from "@/lib/copy";
import { shellQuote as q } from "@/lib/shell";
import { cn } from "@/lib/utils";
import { Button } from "@/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/ui/sheet";
import { formatTime } from "../player/time";
import {
  BODY_ERROR_TAG,
  bodyNoteText,
  formatMs,
  inBodyError,
  splitUrl,
  statusLabel,
  statusText,
  statusTone,
  type NetworkItem,
} from "./network";

/** A cURL command for the request. Values stay as recorded, so redacted values stay `[redacted]`. */
export function curlCommand(e: NetworkItem): string {
  const parts = [`curl ${q(e.url)}`];
  if (e.method !== "GET") parts.push(`-X ${q(e.method)}`);
  for (const [k, v] of Object.entries(e.reqHeaders)) {
    if (!k.startsWith(":")) parts.push(`-H ${q(`${k}: ${v}`)}`);
  }
  if (e.reqBody !== undefined) parts.push(`--data-raw ${q(e.reqBody)}`);
  return parts.join(" \\\n  ");
}

/** Class names for react-json-view-lite, styled in theme.css with theme tokens. */
const JSON_STYLE = {
  container: "json-view",
  basicChildStyle: "json-child",
  childFieldsContainer: "json-fields",
  label: "json-key",
  clickableLabel: "json-key json-clickable",
  nullValue: "json-null",
  undefinedValue: "json-null",
  numberValue: "json-number",
  stringValue: "json-string",
  booleanValue: "json-boolean",
  otherValue: "json-other",
  punctuation: "json-punctuation",
  expandIcon: "json-expand",
  collapseIcon: "json-collapse",
  collapsedContent: "json-collapsed",
  noQuotesForStringValues: false,
  quotesForFieldNames: false,
  stringifyStringValues: false,
  ariaLables: { collapseJson: "Collapse", expandJson: "Expand" },
};

const expandToLevel2 = (level: number) => level < 2;

function parseJson(body: string, mime: string | undefined): object | undefined {
  if (!mime?.includes("json") && !/^\s*[[{]/.test(body)) return undefined;
  try {
    const v: unknown = JSON.parse(body);
    return v !== null && typeof v === "object" ? v : undefined;
  } catch {
    return undefined;
  }
}

function header(h: Record<string, string>, name: string): string | undefined {
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === name) return v;
  return undefined;
}

type BodyProps = {
  body?: string;
  mime?: string;
  note?: string;
  none: string;
  /** True for a text line that holds the error (a 2xx with an error in the body): it shows in red. */
  hot?: (line: string) => boolean;
};

function Body({ body, mime, note, none, hot }: BodyProps) {
  const json = useMemo(() => (body === undefined ? undefined : parseJson(body, mime)), [body, mime]);
  if (body === undefined) return <p className="text-muted-foreground text-xs">{note ?? none}</p>;
  if (body === "") return <p className="text-muted-foreground text-xs">Empty body</p>;
  if (json) {
    return (
      <div className="bg-surface lookhere-scroll max-h-[28rem] overflow-auto rounded-md border px-3 py-2">
        <JsonView data={json} style={JSON_STYLE} shouldExpandNode={expandToLevel2} />
      </div>
    );
  }
  return (
    <pre className="bg-surface lookhere-scroll text-ink-2 max-h-96 overflow-auto rounded-md border px-3 py-2 font-mono text-xs leading-[18px] break-all whitespace-pre-wrap">
      {hot
        ? body.split("\n").map((line, i, all) => (
            <span
              key={i}
              className={cn(hot(line) && "bg-destructive/10 text-destructive -mx-1 rounded-sm px-1")}
              data-hot={hot(line) || undefined}
            >
              {line}
              {i < all.length - 1 ? "\n" : ""}
            </span>
          ))
        : body}
    </pre>
  );
}

type SectionProps = {
  title: string;
  count?: number;
  children: ReactNode;
  /** Closed at first (long header lists). */
  closed?: boolean;
  /** Smaller rows, for the inline detail. */
  compact?: boolean;
};

function Section({ title, count, children, closed, compact }: SectionProps) {
  return (
    <details open={!closed} className="group/section border-t">
      <summary
        className={cn(
          "hover:bg-muted focus-visible:bg-muted flex cursor-pointer list-none items-center gap-2 text-xs font-[550] transition-colors duration-150 outline-none select-none [&::-webkit-details-marker]:hidden",
          compact ? "h-8 px-4" : "h-10 px-5",
        )}
      >
        <ChevronRight
          className="text-muted-foreground size-3.5 transition-transform group-open/section:rotate-90"
          aria-hidden="true"
        />
        {title}
        {count !== undefined && (
          <span className="text-muted-foreground font-mono text-[11px] font-normal tabular-nums">{count}</span>
        )}
      </summary>
      <div className={compact ? "px-4 pb-3 pl-[2.375rem]" : "px-5 pb-4 pl-[2.625rem]"}>{children}</div>
    </details>
  );
}

function Pairs({ rows, mono = true, monoKeys = false }: { rows: [string, ReactNode][]; mono?: boolean; monoKeys?: boolean }) {
  return (
    <dl className="grid grid-cols-[minmax(0,11rem)_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className={cn("text-muted-foreground truncate", monoKeys && "font-mono text-[12px]")} title={k}>
            {k}
          </dt>
          <dd className={cn("text-ink-2 min-w-0 [overflow-wrap:anywhere]", mono && "font-mono text-[12px]")}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Headers({ headers }: { headers: Record<string, string> }) {
  const rows = Object.entries(headers).sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()));
  if (rows.length === 0) return <p className="text-muted-foreground text-xs">No headers</p>;
  return (
    <Pairs
      monoKeys
      rows={rows.map(([k, v]) => [k, v === "[redacted]" ? <span className="text-muted-foreground italic">[redacted]</span> : v])}
    />
  );
}

type NetworkDrawerProps = {
  event: NetworkItem | null;
  onClose(): void;
  /** Scroll to the response body when it opens (a deep link: the body is the evidence). */
  toBody?: boolean;
};

export const NetworkDrawer = memo(function NetworkDrawer({ event, onClose, toBody }: NetworkDrawerProps) {
  const { copied, copy } = useCopy();
  return (
    <Sheet open={event !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full gap-0 sm:max-w-xl">
        {event && (
          <DrawerBody e={event} toBody={toBody} copied={copied === event.id} onCopy={() => copy(curlCommand(event), event.id)} />
        )}
      </SheetContent>
    </Sheet>
  );
});

/**
 * Scrolls `box` so the top of `target` shows, but never stops part-way into a section: when the box
 * cannot scroll that far (the body is near the end), it snaps to the start of a section, so no row is cut.
 * scrollTop, not scrollIntoView: in an iframe, scrollIntoView also scrolls the host page.
 */
export function scrollToSection(box: HTMLElement, target: HTMLElement): void {
  const top = (el: Element) => el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
  const want = top(target);
  const max = box.scrollHeight - box.clientHeight;
  if (want <= max) {
    box.scrollTop = want;
    return;
  }
  // The last section start the box can reach: the target still shows, lower in the box.
  box.scrollTop = Math.max(0, ...[...box.querySelectorAll("details")].map(top).filter((y) => y <= max));
}

/** The status line: "200" or "200 - error in body" (red), "failed". */
function StatusTag({ e }: { e: NetworkItem }) {
  const inBody = inBodyError(e) !== undefined;
  return (
    <span className={cn("shrink-0 tabular-nums", statusTone(e))}>
      {statusLabel(e)}
      {inBody && <span className="font-sans text-[11px] font-medium"> - {BODY_ERROR_TAG}</span>}
    </span>
  );
}

function DrawerBody({ e, copied, onCopy, toBody }: { e: NetworkItem; copied: boolean; onCopy(): void; toBody?: boolean }) {
  const { path, host } = splitUrl(e.url);
  return (
    <>
      <SheetHeader className="gap-1.5 px-5 pt-4 pb-4">
        {/* One mono line: method, status, path. The host sits under it. */}
        <SheetTitle className="flex min-h-7 items-center gap-2.5 pr-9 font-mono text-[13px] font-medium">
          <span className="text-foreground shrink-0">{e.method}</span>
          <StatusTag e={e} />
          <span className="text-ink-2 min-w-0 truncate font-normal" title={e.url}>
            {path}
          </span>
        </SheetTitle>
        <SheetDescription className="font-mono text-[12px] break-all">{host || e.url}</SheetDescription>
        <div className="pt-2">
          <Button variant="secondary" size="sm" className="h-7 text-xs shadow-none" onClick={onCopy}>
            {copied ? <Check /> : <Copy />}
            {copied ? "Copied as cURL" : "Copy as cURL"}
          </Button>
        </div>
      </SheetHeader>
      <DetailSections e={e} toBody={toBody} className="pb-6" />
    </>
  );
}

/** General, headers and bodies of one request, in a scroll box. `toBody` scrolls to the response body. */
function DetailSections({
  e,
  toBody,
  className,
  compact,
}: {
  e: NetworkItem;
  toBody?: boolean;
  className?: string;
  compact?: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = scrollRef.current;
    const target = bodyRef.current;
    if (!toBody || !box || !target) return;
    scrollToSection(box, target);
  }, [toBody, e]);
  const note = bodyNoteText(e);
  const reqNote = e.bodyNote === "disabled" ? note : undefined;
  const inBody = inBodyError(e);
  const hot = useMemo(
    () =>
      inBody === undefined
        ? undefined
        : (line: string) => line.trim() !== "" && inBodyError({ ...e, resBody: line }) !== undefined,
    [e, inBody],
  );
  const responseBody = (
    <div ref={bodyRef} data-testid="response-body">
      <Section title="Response body" compact={compact}>
        <Body body={e.resBody} mime={e.mimeType} note={note} none="No response body" hot={hot} />
      </Section>
    </div>
  );
  return (
    <div ref={scrollRef} className={cn("lookhere-scroll min-h-0 flex-1 overflow-auto", className)}>
      {/* Inline (compact), the response body comes first: it is the evidence, and the space is small. */}
      {compact && responseBody}
      <Section title="General" compact={compact}>
        <Pairs
          rows={[
            ["URL", e.url],
            ["Method", e.method],
            ["Status", <span className={statusTone(e)}>{statusText(e)}</span>],
            ...(inBody !== undefined
              ? ([["Error", <span className="text-destructive">{inBody}</span>]] as [string, ReactNode][])
              : []),
            ["Type", [e.resourceType, e.mimeType].filter(Boolean).join(", ")],
            ["Duration", formatMs(e.durationMs) || "Unknown"],
            ["Started at", formatTime(e.t)],
          ]}
        />
      </Section>
      <Section title="Request headers" count={Object.keys(e.reqHeaders).length} closed compact={compact}>
        <Headers headers={e.reqHeaders} />
      </Section>
      <Section title="Response headers" count={Object.keys(e.resHeaders).length} closed compact={compact}>
        <Headers headers={e.resHeaders} />
      </Section>
      <Section title="Request body" compact={compact}>
        <Body body={e.reqBody} mime={header(e.reqHeaders, "content-type")} note={reqNote} none="No request body" />
      </Section>
      {!compact && responseBody}
    </div>
  );
}

type NetworkDetailProps = {
  e: NetworkItem;
  onClose(): void;
  /** Opens the full drawer for the same request. */
  onExpand(): void;
  toBody?: boolean;
  className?: string;
};

/**
 * The request detail inline, next to the list (a deep link opens it here, so the video and the steps
 * stay in view). Same sections as the drawer, a smaller header.
 */
export const NetworkDetail = memo(function NetworkDetail({ e, onClose, onExpand, toBody, className }: NetworkDetailProps) {
  const { path } = splitUrl(e.url);
  const inBody = inBodyError(e);
  return (
    <section
      aria-label="Request details"
      data-testid="network-detail"
      className={cn("bg-background flex min-h-0 min-w-0 flex-col", className)}
    >
      <div className="flex h-9 shrink-0 items-center gap-2 pr-1 pl-4 font-mono text-[12px] font-medium">
        <span className="text-foreground shrink-0">{e.method}</span>
        <StatusTag e={e} />
        <span className="text-ink-2 min-w-0 flex-1 truncate font-normal" title={e.url}>
          {path}
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          onClick={onExpand}
          aria-label="Open full details"
          title="Open full details"
        >
          <Maximize2 className="size-3.5" />
        </Button>
        <Button variant="ghost" size="icon" className="size-7" onClick={onClose} aria-label="Close details" title="Close details">
          <X className="size-3.5" />
        </Button>
      </div>
      {inBody !== undefined && (
        <p
          className="text-destructive bg-destructive/[0.06] shrink-0 border-t px-4 py-1.5 text-xs leading-[18px]"
          data-testid="body-error"
        >
          <span className="font-medium">Error in body:</span> {inBody}
        </p>
      )}
      <DetailSections e={e} toBody={toBody} compact className="pb-2" />
    </section>
  );
});
