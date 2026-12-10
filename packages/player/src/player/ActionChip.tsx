import { memo, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, CornerDownLeft, Globe, Keyboard, RotateCw, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { NAV_ICONS, TRAIL_GAP_MS, captionAt, captionTrail, type ActionCaption, type ActionIcon } from "./actionCaptions";
import { useReducedMotion } from "./Cursor";
import { addressAt, type AddressState, type TypedNav } from "./typedNav";

const ICONS: Record<Exclude<ActionIcon, "click">, LucideIcon> = {
  type: Keyboard,
  enter: CornerDownLeft,
  key: Keyboard,
  open: Globe,
  back: ArrowLeft,
  forward: ArrowRight,
  reload: RotateCw,
};

/** The one-shot entry motion of each icon (see theme.css, `lh-*`). */
const ICON_MOTION: Partial<Record<ActionIcon, string>> = {
  back: "lh-nudge-left",
  forward: "lh-nudge-right",
  reload: "lh-turn",
  enter: "lh-key",
  key: "lh-key",
};

/** Actions whose object is data (a key or a URL), set in mono. */
const MONO = new Set<ActionIcon>(["key", "enter", "open"]);

/** The chip fades out in its last ms. */
export const EXIT_MS = 200;
/** Opacity of the trail chip (the action before the current one). */
export const TRAIL_OPACITY = 0.45;

const keyOf = (c: ActionCaption) => `${c.t}-${c.verb}`;

/** The chip shape, shared by the action chip and the address pill. Dark like the stage (same in both themes). */
const CHIP =
  "text-stage-foreground ring-stage-line relative inline-flex max-w-full items-center gap-[0.45em] overflow-hidden rounded-md bg-stage-scrim py-[0.3em] pr-[0.6em] pl-[0.65em] leading-tight ring-1";

/** The top lane column. */
function Lane({ children }: { children: ReactNode }) {
  return <div className="absolute inset-x-0 top-[2%] flex flex-col items-center gap-[0.3em] px-[3%]">{children}</div>;
}

/** The last caption that started before `start` and is still on screen, or ended less than TRAIL_GAP_MS before it. */
function trailBefore(caps: ActionCaption[], start: number, t: number): ActionCaption | undefined {
  for (let i = caps.length - 1; i >= 0; i--) {
    const c = caps[i]!;
    if (c.t > start) continue;
    return t < c.until || start - c.until < TRAIL_GAP_MS ? c : undefined;
  }
  return undefined;
}

/**
 * The agent's actions for the top lane (`CaptionStack` action slot): the current chip, the one before it (dimmed) when
 * actions come fast, and a line across the top edge of the video on a page change. Nothing when no action shows at `t`.
 * `navs`: typed URLs show as the address pill (typing, submit, hold, fade). It is the current item until a newer chip starts.
 */
export function ActionCaptions({ caps, t, navs }: { caps: ActionCaption[]; t: number; navs?: readonly TypedNav[] }) {
  const reduced = useReducedMotion();
  const { current, previous } = captionTrail(caps, t);
  const address = navs?.length ? addressAt(navs, t, reduced) : undefined;
  if (address && !(current && current.t > address.start)) {
    const trail = trailBefore(caps, address.start, t);
    return (
      <Lane>
        <AddressPill key={`url-${address.nav.S}`} state={address} />
        {trail && <ActionChip key={keyOf(trail)} cap={trail} trail />}
      </Lane>
    );
  }
  if (!current) return null;
  // Fade out before `until`. When the next caption starts right then, this chip becomes its trail: fade only to the trail look.
  const left = current.until - t;
  const floor = captionAt(caps, current.until) ? TRAIL_OPACITY : 0;
  const opacity = left < EXIT_MS ? floor + ((1 - floor) * Math.max(0, left)) / EXIT_MS : 1;
  const key = keyOf(current);
  return (
    <>
      {NAV_ICONS.has(current.icon) && (
        // Keyed by caption: sweeps once per page change.
        <span key={`cue-${key}`} data-testid="nav-cue" aria-hidden className="lh-sweep bg-stage-accent absolute inset-x-0 top-0 h-[2px]" />
      )}
      <Lane>
        {/* Keyed by caption: a new caption mounts again and plays its entry once. The old one keeps its node as the trail. */}
        <ActionChip key={key} cap={current} opacity={opacity} />
        {previous && <ActionChip key={keyOf(previous)} cap={previous} trail />}
      </Lane>
    </>
  );
}

/**
 * A typed URL, like a small address bar: the URL types in step with the key sounds, the Enter key flashes and the pill
 * presses at the submit, a load line fills during the hold, then it fades. All from `state` (a pure function of video time).
 */
function AddressPill({ state }: { state: AddressState }) {
  const { text, shown, phase, caret, opacity, press, flash, load } = state;
  return (
    <span
      data-testid="address-pill"
      data-phase={phase}
      // Screen readers get the full URL once. The typed text below is only visual.
      role="group"
      aria-label={`Opened ${text}`}
      style={{ opacity, transform: press < 1 ? `scale(${press})` : undefined }}
      className={cn(CHIP, "pr-[0.3em] text-[length:var(--act-fs)]")}
    >
      <Globe data-slot="action-icon" className="size-[1.1em] shrink-0" strokeWidth={2} aria-hidden />
      {/* Full text (hidden) and typed text in one grid cell: the pill keeps its width while the URL types. */}
      <span className="grid min-w-0 font-mono whitespace-pre">
        <span aria-hidden className="invisible col-start-1 row-start-1 truncate pr-[2px]">{text}</span>
        <span data-testid="address-text" aria-hidden className="text-stage-foreground/80 col-start-1 row-start-1 truncate pr-[2px] font-mono">
          {text.slice(0, shown)}
        </span>
        {caret && (
          <span aria-hidden className="col-start-1 row-start-1 truncate pr-[2px] font-mono">
            <span className="invisible">{text.slice(0, shown)}</span>
            <span data-slot="caret" className="inline-block h-[1em] w-[1.5px] bg-current align-[-0.15em]" />
          </span>
        )}
      </span>
      {/* The submit key: dim while typing, flashes in the accent at the submit, then rests. */}
      <span
        data-slot="enter-key"
        aria-hidden
        style={{
          opacity: phase === "typing" ? 0.45 : 1,
          backgroundColor: flash > 0 ? `color-mix(in oklab, var(--color-stage-accent) ${Math.round(flash * 100)}%, transparent)` : undefined,
          transform: press < 1 ? "translateY(1px)" : undefined,
        }}
        className="ring-stage-line inline-flex shrink-0 items-center rounded-[0.3em] px-[0.3em] py-[0.1em] ring-1"
      >
        <CornerDownLeft className="size-[0.95em]" strokeWidth={2} />
      </span>
      {load > 0 && (
        <span data-slot="load-line" aria-hidden style={{ transform: `scaleX(${load})` }} className="bg-stage-accent absolute inset-x-0 bottom-0 h-[2px] origin-left" />
      )}
    </span>
  );
}

const ActionChip = memo(function ActionChip({ cap, trail = false, opacity = 1 }: { cap: ActionCaption; trail?: boolean; opacity?: number }) {
  const animate = !trail;
  return (
    <span
      data-testid={trail ? "action-trail" : "action-caption"}
      data-icon={cap.icon}
      style={{ opacity: trail ? TRAIL_OPACITY : opacity }}
      // Dark like the stage (same in both themes), so light text reads on any video.
      className={cn(
        CHIP,
        trail ? "text-[length:calc(var(--act-fs)*0.9)]" : "lh-chip-in text-[length:var(--act-fs)]",
      )}
    >
      <Icon icon={cap.icon} animate={animate} />
      <span className="flex min-w-0 items-baseline gap-[0.35em] whitespace-nowrap">
        <span className="font-medium">{cap.verb}</span>
        {cap.object && (
          // Keys and URLs are data: mono.
          <span className={cn("text-stage-foreground/80 min-w-0 truncate font-normal", MONO.has(cap.icon) && "font-mono")}>{cap.object}</span>
        )}
        {animate && cap.icon === "type" && <span data-slot="caret" aria-hidden className="lh-caret -ml-[0.2em] inline-block h-[1em] w-[1.5px] self-center bg-current" />}
      </span>
      {animate && cap.icon === "open" && <span data-slot="load-line" aria-hidden className="lh-load bg-stage-accent absolute inset-x-0 bottom-0 h-[2px]" />}
    </span>
  );
});

function Icon({ icon, animate }: { icon: ActionIcon; animate: boolean }) {
  if (icon === "click") {
    // A pointer arrow (like lucide MousePointer2) that presses, and a ring that opens at its tip.
    return (
      <svg
        data-slot="action-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
        className="size-[1.1em] shrink-0 overflow-visible"
      >
        <path
          className={cn(animate && "lh-press")}
          d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"
        />
        {animate && <circle data-slot="click-ring" className="lh-ring text-stage-accent" cx={4.5} cy={4.5} r={9} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
      </svg>
    );
  }
  const Lucide = ICONS[icon];
  return <Lucide data-slot="action-icon" className={cn("size-[1.1em] shrink-0", animate && ICON_MOTION[icon])} strokeWidth={2} aria-hidden />;
}
