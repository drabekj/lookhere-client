import { useEffect, useId, useRef, useState } from "react";
import { useCssPxScale } from "./Overlay";
import { cursorAt, highlightsAt, newCursorPos, type CursorHighlight, type CursorTrack } from "./cursorPath";

type CursorProps = {
  track: CursorTrack;
  /** Play head in ms. */
  t: number;
  /** Video size in px (the viewBox). The track is in this space. */
  width: number;
  height: number;
};

/** The arrow is this tall (video px) on a video this wide, and scales with the video. */
const ARROW_PX = 28;
const BASE_WIDTH = 1440;
/** But never smaller than this on screen (css px). */
const MIN_ARROW_CSS = 24;
/** Ripple ring diameter at full size, in the same units as ARROW_PX. */
const RIPPLE_PX = 44;

/** The arrow path's own height (units), so the drawn arrow is really ARROW_PX tall. */
const PATH_H = 25.6;
// Classic arrow, tip at (0, 0), PATH_H units tall.
const ARROW =
  "M0 0 L0 21.2 L5.1 16.6 L8.6 24.6 Q9.1 25.6 10.1 25.2 L12.2 24.3 Q13.1 23.9 12.7 22.9 L9.3 15.1 L16 15.1 Z";
/** Ripple size per arrow scale unit: RIPPLE_PX when the arrow is ARROW_PX tall. */
const RIPPLE_R = (RIPPLE_PX / 2) * (PATH_H / ARROW_PX);

/** True when the viewer asks for less motion. Follows changes. */
export function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const get = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  const [reduced, setReduced] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

/**
 * The agent's pointer on the video, only around clicks: a big white arrow, a teal ripple on click,
 * a teal flash on the clicked element and a teal outline on the field while it types.
 * In video px, in the zoom box: above the video, below the annotations.
 */
export function Cursor({ track, t, width, height }: CursorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const pos = useRef(newCursorPos()).current;
  const reduced = useReducedMotion();
  const scale = useCssPxScale(svgRef, width);
  const uid = useId().replace(/:/g, "");
  const k = Math.max((ARROW_PX * width) / BASE_WIDTH, MIN_ARROW_CSS * scale) / PATH_H;
  const shown = cursorAt(track, t, reduced, pos);
  const marks = highlightsAt(track, t, reduced);

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${width} ${height}`}
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      aria-hidden="true"
      data-testid="agent-cursor"
    >
      <defs>
        <filter id={`${uid}-shadow`} x="-50%" y="-50%" width="200%" height="200%">
          <feDropShadow dx="0" dy="1.2" stdDeviation="1.3" floodColor="black" floodOpacity="0.38" />
        </filter>
      </defs>
      {marks.map((m, i) => (
        <Highlight key={i} m={m} k={k} radius={4 * scale} />
      ))}
      {shown && (
        <g
          data-cursor="arrow"
          transform={`translate(${pos.x} ${pos.y}) scale(${k * pos.scale})`}
          opacity={pos.opacity}
          filter={`url(#${uid}-shadow)`}
        >
          <path d={ARROW} className="fill-cursor stroke-cursor-outline" strokeWidth={1.6} strokeLinejoin="round" />
        </g>
      )}
    </svg>
  );
}

/** Halo under teal ink, so it reads on teal or busy pages. */
const HALO = { vectorEffect: "non-scaling-stroke", className: "stroke-cursor", strokeOpacity: 0.85, fill: "none" } as const;

function Highlight({ m, k, radius }: { m: CursorHighlight; k: number; radius: number }) {
  if (m.kind === "ripple") {
    const r = Math.max(1, RIPPLE_R * k * m.progress);
    return (
      <g data-cursor="ripple" opacity={m.opacity}>
        <circle cx={m.x} cy={m.y} r={r} strokeWidth={4.5} {...HALO} />
        <circle
          cx={m.x}
          cy={m.y}
          r={r}
          strokeWidth={2.5}
          vectorEffect="non-scaling-stroke"
          className="stroke-cursor-accent fill-cursor-accent"
          fillOpacity={0.16}
        />
      </g>
    );
  }
  if (!m.rect) return null;
  const { x, y, w, h } = m.rect;
  return (
    <g data-cursor={m.kind} opacity={m.opacity}>
      <rect x={x} y={y} width={w} height={h} rx={radius} strokeWidth={4} {...HALO} />
      <rect
        x={x}
        y={y}
        width={w}
        height={h}
        rx={radius}
        strokeWidth={2}
        vectorEffect="non-scaling-stroke"
        className="stroke-cursor-accent fill-cursor-accent"
        fillOpacity={m.kind === "field" ? 0.07 : 0.1}
      />
    </g>
  );
}
