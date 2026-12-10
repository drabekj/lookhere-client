import { memo, useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import type { Comment, RecordingEvent, Mark } from "@lookhere/format/browser";
import { AuthorChip, type AuthorInfo } from "@/ui/author-chip";
import { ScrollArea } from "@/ui/scroll-area";
import { cn } from "@/lib/utils";
import { introSentence } from "./IntroCard";
import { formatTime } from "./time";
import { commentsInWindow, stepEvidenceAll, stepLabel, type StepEvidence, type StepWindow } from "./steps";

export type EvidenceTab = "console" | "network" | "actions";

type StoryRailProps = {
  /** The steps, from `stepWindows` (computed once by the player). */
  windows: StepWindow[];
  comments: Comment[];
  events: RecordingEvent[];
  /** The recorded page URL (manifest env.url), for the first-party rule on failed requests. */
  envUrl: string;
  /** Id of the active step (see activeMarkId). Passed instead of `t`, so the rail only re-renders on a step change. */
  activeId: string | undefined;
  seek(ms: number): void;
  authorOf(author: string): AuthorInfo;
  /** An evidence chip was clicked: open this dock tab. */
  onEvidence(tab: EvidenceTab): void;
  /** The summary card on top. Not shown when unset. */
  summary?: RailSummary;
  className?: string;
};

/** What the summary card shows: the bug in one sentence. Kind, author, length and totals live in the header. */
export type RailSummary = {
  title: string;
  /** Manifest intro text. Shown instead of the title when set. */
  intro?: string;
};

type Pair = Pick<Mark, "expected" | "actual">;

/** Index of the step whose expected / actual pair the summary shows: the latest one (same rule as `lastExpectation`). */
function pairStepIndex(windows: StepWindow[]): number {
  let best = -1;
  windows.forEach((w, i) => {
    if ((w.mark.expected || w.mark.actual) && (best < 0 || w.mark.atMs >= windows[best]!.mark.atMs)) best = i;
  });
  return best;
}

/** "2 errors" with the number in mono (data). Text content stays "2 errors". */
function Count({ n, one, many }: { n: number; one: string; many: string }) {
  return (
    <>
      <span className="font-mono">{n}</span> {n === 1 ? one : many}
    </>
  );
}

function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/**
 * Scroll only the ScrollArea viewport (not the page) so `el` is in view, like block "nearest".
 * Does nothing when `el` is already fully in view.
 */
export function scrollIntoViewport(el: HTMLElement): void {
  const viewport = el.closest<HTMLElement>('[data-slot="scroll-area-viewport"]');
  if (!viewport || typeof viewport.scrollTo !== "function") return;
  const vp = viewport.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  let delta = 0;
  if (r.top < vp.top) delta = r.top - vp.top;
  else if (r.bottom > vp.bottom) delta = Math.min(r.bottom - vp.bottom, r.top - vp.top);
  if (delta === 0) return;
  viewport.scrollTo({ top: viewport.scrollTop + delta, behavior: reducedMotion() ? "auto" : "smooth" });
}

function CommentItem({ comment, authorOf }: { comment: Comment; authorOf(author: string): AuthorInfo }) {
  const author = authorOf(comment.author);
  return (
    <li className="flex items-start gap-2">
      <AuthorChip author={author} size="sm" className="mt-0.5" />
      <div className="min-w-0 text-sm">
        <span className="font-medium">{author.name}</span>
        <p className="text-ink-2 break-words whitespace-pre-wrap">{comment.body}</p>
      </div>
    </li>
  );
}

function EvidenceChips({ evidence, onEvidence }: { evidence: StepEvidence; onEvidence(tab: EvidenceTab): void }) {
  // Requests that did not fail are not evidence; the Network tab still lists them.
  // Only red counts: the Actions tab has the full action list.
  const chips: { tab: EvidenceTab; n: number; one: string; many: string }[] = [];
  if (evidence.errors > 0) chips.push({ tab: "console", n: evidence.errors, one: "error", many: "errors" });
  if (evidence.failedRequests > 0)
    chips.push({ tab: "network", n: evidence.failedRequests, one: "failed request", many: "failed requests" });
  if (chips.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1" aria-label="Evidence for this step" role="group">
      {chips.map((c) => (
        <button
          key={c.tab}
          type="button"
          data-evidence={c.tab}
          onClick={(e) => {
            onEvidence(c.tab);
            if (e.detail > 0) e.currentTarget.blur();
          }}
          className={cn(
            "text-destructive rounded-xs text-xs leading-4 tabular-nums underline-offset-2 transition-colors duration-150 outline-none hover:underline",
            "focus-visible:ring-ring/50 focus-visible:ring-[3px]",
          )}
        >
          <Count n={c.n} one={c.one} many={c.many} />
        </button>
      ))}
    </div>
  );
}

/** Expected / actual as a two-row pair. Actual is what went wrong, so it gets the destructive ink. */
function ExpectActual({ expected, actual, className }: Pick<Mark, "expected" | "actual"> & { className?: string }) {
  if (!expected && !actual) return null;
  return (
    <dl className={cn("grid grid-cols-[4.5rem_1fr] gap-x-3 gap-y-1 text-[13px] leading-5", className)}>
      {expected && (
        <>
          <dt className="text-muted-foreground">Expected</dt>
          <dd className="text-ink-2 min-w-0 break-words">{expected}</dd>
        </>
      )}
      {actual && (
        <>
          <dt className="text-muted-foreground">Actual</dt>
          <dd className="text-destructive min-w-0 font-medium break-words">{actual}</dd>
        </>
      )}
    </dl>
  );
}

/** The bug at a glance: one sentence, the expected / actual pair and a link to the step that shows it. */
function SummaryCard({
  summary,
  pair,
  pairStep,
  seek,
}: {
  summary: RailSummary;
  pair: Pair | undefined;
  pairStep: { index: number; atMs: number } | undefined;
  seek(ms: number): void;
}) {
  return (
    <section aria-label="Summary" className="border-b px-5 pt-5 pb-4">
      <p className="text-foreground text-[15px] leading-[22px] font-[550] tracking-[-0.01em] text-balance break-words">
        {introSentence(summary.intro || summary.title)}
      </p>
      {pair && <ExpectActual {...pair} className="mt-3" />}
      {pairStep && (
        <button
          type="button"
          data-slot="pair-step"
          onClick={(e) => {
            seek(pairStep.atMs);
            if (e.detail > 0) e.currentTarget.blur();
          }}
          className={cn(
            "text-muted-foreground hover:text-foreground mt-2 rounded-xs text-xs leading-4 underline-offset-2 transition-colors duration-150 outline-none hover:underline",
            "focus-visible:ring-ring/50 focus-visible:ring-[3px]",
          )}
        >
          Shown in step <span className="font-mono tabular-nums">{pairStep.index + 1}</span>
        </button>
      )}
    </section>
  );
}

type StepState = "done" | "current" | "next";

/** The left column: a summary, then the repro as numbered steps. The current step opens with its narration and comments. */
export const StoryRail = memo(function StoryRail({
  windows,
  comments,
  events,
  envUrl,
  activeId: active,
  seek,
  authorOf,
  onEvidence,
  summary,
  className,
}: StoryRailProps) {
  const evidence = useMemo(() => stepEvidenceAll(windows, events, envUrl), [windows, events, envUrl]);
  const pairIndex = useMemo(() => pairStepIndex(windows), [windows]);
  const pairMark = pairIndex >= 0 ? windows[pairIndex]!.mark : undefined;
  // The pair on top. A step with the same pair does not show it again.
  const topPair: Pair | undefined = summary && pairMark ? { expected: pairMark.expected, actual: pairMark.actual } : undefined;
  // Comments without a time, or before the first step, go to Notes.
  const notes = useMemo(() => {
    const first = windows[0]?.fromMs ?? Infinity;
    return comments.filter((c) => c.atMs === undefined || c.atMs < first);
  }, [comments, windows]);
  const activeIndex = windows.findIndex((w) => w.mark.id === active);

  const activeRef = useRef<HTMLLIElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const el = activeRef.current;
    if (el) scrollIntoViewport(el);
  }, [active]);

  // ArrowDown / ArrowUp: next / previous step, from the focused step (or the current one).
  const onKeyDown = (e: KeyboardEvent<HTMLOListElement>) => {
    if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const from = (e.target as Element).closest<HTMLElement>("li[data-step]");
    const i = from ? Number(from.dataset.step) : activeIndex;
    const next = e.key === "ArrowDown" ? i + 1 : i - 1;
    if (next < 0 || next >= windows.length) return;
    e.preventDefault();
    seek(windows[next]!.mark.atMs);
    listRef.current?.querySelector<HTMLElement>(`li[data-step="${next}"] > button`)?.focus();
  };

  return (
    <section className={cn("bg-surface flex min-h-0 flex-col", className)} aria-label="Steps">
      {/* Radix puts the content in a display:table box that grows with long lines; block keeps the rail width. */}
      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block">
        {summary && (
          <SummaryCard
            summary={summary}
            pair={topPair}
            pairStep={pairMark ? { index: pairIndex, atMs: pairMark.atMs } : undefined}
            seek={seek}
          />
        )}
        <div className="px-5 pt-4 pb-2">
          <h2 className="text-[13px] leading-[18px] font-[550]">Steps</h2>
        </div>
        {windows.length === 0 ? (
          <p className="text-muted-foreground px-5 pb-4 text-sm">
            No steps in this recording. Use the timeline to move through it.
          </p>
        ) : (
          <ol ref={listRef} onKeyDown={onKeyDown} className="flex flex-col gap-0.5 px-2 pb-3">
            {windows.map((w, i) => {
              const state: StepState = i === activeIndex ? "current" : activeIndex >= 0 && i < activeIndex ? "done" : "next";
              const on = state === "current";
              const author = authorOf(w.mark.author);
              return (
                <li
                  key={w.mark.id}
                  ref={on ? activeRef : undefined}
                  data-active={on || undefined}
                  data-state={state}
                  data-step={i}
                  className={cn("relative rounded-md", on && "bg-lookhere-soft")}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      seek(w.mark.atMs);
                      // Mouse click: drop focus so Space plays instead of clicking the step again.
                      if (e.detail > 0) e.currentTarget.blur();
                    }}
                    aria-current={on ? "step" : undefined}
                    className={cn(
                      "relative flex w-full items-start gap-3 rounded-md px-3 py-2 text-left transition-colors duration-150 outline-none",
                      "focus-visible:ring-ring/50 focus-visible:ring-[3px]",
                      !on && "hover:bg-muted",
                    )}
                  >
                    {/* Plain step number, right-aligned in a fixed column. */}
                    <span
                      data-slot="step-number"
                      className={cn(
                        "inline-flex h-5 w-5 shrink-0 items-center justify-end font-mono text-xs tabular-nums",
                        on ? "text-lookhere font-[550]" : "text-muted-foreground",
                      )}
                    >
                      {i + 1}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 text-[13px] leading-5 break-words",
                        on ? "text-foreground font-[550]" : "text-ink-2 line-clamp-2",
                      )}
                    >
                      {stepLabel(w.mark.label)}
                    </span>
                    <span className="flex shrink-0 items-center gap-2 pt-0.5">
                      {/* Agent steps are the norm; only a step a human added gets a chip. */}
                      {author.kind === "human" && <AuthorChip author={author} size="sm" />}
                      <span className="text-muted-foreground font-mono text-xs tabular-nums">{formatTime(w.mark.atMs)}</span>
                    </span>
                  </button>
                  <StepDetail
                    on={on}
                    mark={w.mark}
                    topPair={topPair}
                    comments={on ? commentsInWindow(comments, w) : []}
                    evidence={evidence[i]!}
                    authorOf={authorOf}
                    onEvidence={(tab) => {
                      // The dock shows the current step, so move there first.
                      if (!on) seek(w.mark.atMs);
                      onEvidence(tab);
                    }}
                  />
                </li>
              );
            })}
          </ol>
        )}
        {notes.length > 0 && (
          <section aria-label="Notes" className="px-5 pt-2 pb-4">
            <h3 className="pb-2 text-[13px] leading-[18px] font-[550]">Notes</h3>
            <ul className="flex flex-col gap-3">
              {notes.map((c) => (
                <CommentItem key={c.id} comment={c} authorOf={authorOf} />
              ))}
            </ul>
          </section>
        )}
      </ScrollArea>
    </section>
  );
});

function samePair(a: Pair, b: Pair | undefined): boolean {
  return !!b && (a.expected ?? "") === (b.expected ?? "") && (a.actual ?? "") === (b.actual ?? "");
}

function StepDetail({
  on,
  mark,
  topPair,
  comments,
  evidence,
  authorOf,
  onEvidence,
}: {
  on: boolean;
  mark: Mark;
  /** The pair in the summary. Not repeated on a step. */
  topPair: Pair | undefined;
  comments: Comment[];
  evidence: StepEvidence;
  authorOf(author: string): AuthorInfo;
  onEvidence(tab: EvidenceTab): void;
}) {
  const narration = on ? mark.narration : undefined;
  const showPair = !!(mark.expected || mark.actual) && !samePair(mark, topPair);
  const hasEvidence = evidence.errors + evidence.failedRequests > 0;
  if (!narration && !showPair && comments.length === 0 && !hasEvidence) return null;
  return (
    <div className={cn("relative flex flex-col pr-3 pl-11", on ? "gap-2 pb-3" : "gap-1.5 pb-2")} data-slot="step-detail">
      {narration && (
        <p className="text-ink-2 line-clamp-3 max-w-[60ch] text-[13px] leading-5 break-words" title={narration}>
          {narration}
        </p>
      )}
      {showPair && <ExpectActual expected={mark.expected} actual={mark.actual} />}
      {comments.length > 0 && (
        <ul className="flex flex-col gap-3" aria-label="Comments">
          {comments.map((c) => (
            <CommentItem key={c.id} comment={c} authorOf={authorOf} />
          ))}
        </ul>
      )}
      <EvidenceChips evidence={evidence} onEvidence={onEvidence} />
    </div>
  );
}
