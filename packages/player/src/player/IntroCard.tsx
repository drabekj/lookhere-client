import { useCallback, useMemo, useState } from "react";
import { KIND_LABELS, introBody, introText, kindOf, type Manifest, type Mark, type RecordingEvent, type RecordingKind } from "@lookhere/format/browser";
import { cn } from "@/lib/utils";
import { authorInfo } from "@/ui/author-chip";

/** Intro length when the manifest has a kind but no stored intro (spec: no narration -> 3500 ms). */
export const INTRO_DEFAULT_MS = 3500;
/** The card fades out over this long after `durMs`. */
export const INTRO_FADE_MS = 300;
/** The cover waits at most this long after the intro for the first page load. */
export const INTRO_HOLD_MAX_MS = 1500;
/** Seeking back this far before the dismiss point shows the card again. */
const RESHOW_MS = 250;

/** Short kind words an author may type: "Bug:", "Feature:" (introBody strips the long labels). */
const SHORT_PREFIX = /^(bug|feature|demo):\s*/i;

/** A sentence without its kind prefix: "Bug report: Save fails." / "Bug: Save fails." -> "Save fails.". */
export function introSentence(text: string): string {
  return introBody(text.trim()).replace(SHORT_PREFIX, "");
}

export type IntroInfo = {
  kind: RecordingKind;
  text: string;
  title: string;
  durMs: number;
  agent?: { id: Manifest["author"]["agent"]; name: string };
  /** Expected and actual result from the first mark that has them (bug reports). */
  expected?: string;
  actual?: string;
};

/**
 * The intro of a recording, or undefined when it has none.
 * Old files (no `intro`, no `kind`) get none: the video was not held for it, so a card would hide real content.
 */
export function introOf(m: Manifest, marks: readonly Mark[] = []): IntroInfo | undefined {
  if (!m.intro && !m.kind) return undefined;
  const author = m.author.kind === "agent" ? authorInfo(m.author.name, m.author) : undefined;
  const story = marks.find((k) => k.expected?.trim() || k.actual?.trim());
  return {
    kind: kindOf(m),
    text: introSentence(introText(m)),
    title: m.title,
    durMs: m.intro?.durMs ?? INTRO_DEFAULT_MS,
    ...(author ? { agent: { id: author.agent, name: author.name } } : {}),
    ...(story?.expected?.trim() ? { expected: story.expected.trim() } : {}),
    ...(story?.actual?.trim() ? { actual: story.actual.trim() } : {}),
  };
}

/**
 * When the cover over the video may go: at the first page load after the start, if it comes within
 * INTRO_HOLD_MAX_MS after the intro end (before it the app often shows its own loading splash).
 * Else at the intro end.
 */
export function introCoverEndMs(durMs: number, events: readonly RecordingEvent[] = []): number {
  const load = events.find((e) => e.type === "navigation" && e.kind === "load" && e.t > 0);
  return load && load.t >= durMs && load.t <= durMs + INTRO_HOLD_MAX_MS ? load.t : durMs;
}

/** "show": card on the cover. "hold": card gone, the cover waits for the page load. "leave": the cover fades. */
export type IntroState = { intro?: IntroInfo; phase?: "show" | "hold" | "leave"; dismiss(): void };

/**
 * Whether the intro card shows at `t`. A click hides it until the play head goes back before that point.
 * `marks` (optional) give the expected / actual pair. `events` (optional) give the first page load for the hold.
 */
export function useIntro(m: Manifest, t: number, marks?: readonly Mark[], events?: readonly RecordingEvent[]): IntroState {
  const intro = useMemo(() => introOf(m, marks), [m, marks]);
  const coverEnd = useMemo(() => (intro ? introCoverEndMs(intro.durMs, events) : 0), [intro, events]);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  // Back to 0 also counts, so a dismiss in the first RESHOW_MS can be undone.
  if (dismissedAt !== null && (t < dismissedAt - RESHOW_MS || (t === 0 && dismissedAt > 0))) setDismissedAt(null);
  const dismiss = useCallback(() => setDismissedAt(t), [t]);
  let phase: IntroState["phase"];
  if (intro && dismissedAt === null) {
    if (t < intro.durMs) phase = "show";
    else if (t < coverEnd) phase = "hold";
    else if (t < coverEnd + INTRO_FADE_MS) phase = "leave";
  }
  return { intro, phase, dismiss };
}

/**
 * Title card at the start: the intro sentence and expected / actual. Kind and author live in the header.
 * It covers the video with the opaque stage color, so the first frames of the app (often a loading
 * splash) never show under it. The cover fades out with the card.
 */
export function IntroCard({ state }: { state: IntroState }) {
  const { intro, phase, dismiss } = state;
  if (!intro || !phase) return null;
  const hasStory = intro.expected !== undefined || intro.actual !== undefined;
  return (
    <div
      data-testid="intro-card"
      data-phase={phase}
      data-lookhere-intro
      role="button"
      tabIndex={phase === "hold" ? -1 : 0}
      aria-hidden={phase === "hold" || undefined}
      aria-label={`${KIND_LABELS[intro.kind]}: ${intro.text} Press Enter to hide intro.`}
      onClick={dismiss}
      // Enter hides it. Space is left to the player (play or pause), see shortcuts.ts.
      onKeyDown={(e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        dismiss();
      }}
      title="Click to hide"
      className={cn(
        "bg-stage absolute inset-0 z-10 flex cursor-pointer items-center justify-center p-[6%] outline-none transition-opacity duration-300 ease-out focus-visible:ring-2 focus-visible:ring-stage-accent focus-visible:ring-inset motion-reduce:transition-none",
        "[--intro-fs:clamp(12px,1.5cqw,15px)] text-[length:var(--intro-fs)]",
        phase === "leave" ? "pointer-events-none opacity-0" : "opacity-100",
        // While it holds, the card is gone: clicks go to the video.
        phase === "hold" && "pointer-events-none",
      )}
    >
      {/* `dark`: the panel is part of the stage, so it uses dark tokens in both themes (the actual line reads on it). */}
      <div
        data-slot="intro-panel"
        className={cn(
          "dark bg-stage text-stage-foreground ring-stage-line max-w-[min(44em,100%)] rounded-xl px-[2em] py-[1.75em] ring-1 transition-opacity duration-300 ease-out motion-reduce:transition-none",
          phase === "show" ? "opacity-100" : "opacity-0",
        )}
      >
        <p
          className={cn(
            "line-clamp-4 font-medium text-balance",
            // A long intro gets a smaller size, so it fits whole (no "...").
            intro.text.length > 70
              ? "text-[clamp(17px,2.5cqw,26px)] leading-[1.15] tracking-[-0.02em]"
              : "text-[clamp(20px,3.4cqw,32px)] leading-[1.125] tracking-[-0.035em]",
          )}
        >
          {intro.text}
        </p>
        {hasStory && (
          <dl data-slot="intro-story" className="mt-[1.1em] grid grid-cols-[auto_1fr] gap-x-[1em] gap-y-[0.35em] leading-[1.45]">
            {intro.expected !== undefined && (
              <>
                <dt className="text-stage-muted">Expected</dt>
                <dd className="line-clamp-2">{intro.expected}</dd>
              </>
            )}
            {intro.actual !== undefined && (
              <>
                <dt className="text-stage-muted">Actual</dt>
                <dd className="text-destructive line-clamp-2">{intro.actual}</dd>
              </>
            )}
          </dl>
        )}
      </div>
    </div>
  );
}
