import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Bot } from "lucide-react";
import type { Annotation } from "@lookhere/format/browser";
import { authorLabel, type AuthorInfo } from "@/ui/author-chip";
import { AGENT_LOGO_PATHS, AgentLogo, hasAgentLogo } from "@/ui/agent-logos";

type OverlayProps = {
  annotations: Annotation[];
  /** Play head in ms. */
  t: number;
  /** Video size in px (the viewBox). Rects are in this space. */
  width: number;
  height: number;
  /** Who wrote an annotation. Each shape gets a small author chip (bot icon or initials). No prop = no chip. */
  authorOf?: (author: string) => AuthorInfo;
  /** True when blur is burned into the video: no CSS blur on top. */
  blurred?: boolean;
};

/** Annotations that show at `t` (from inclusive, to exclusive). */
export function visibleAt(annotations: Annotation[], t: number): Annotation[] {
  return annotations.filter((a) => a.fromMs <= t && t < a.toMs);
}

/**
 * SVG on top of the video, in video px. Box, arrow, text and spotlight are SVG.
 * Blur is a CSS preview only. Exports burn the real blur into the video (`blurred`), so it is skipped there.
 */
export function Overlay({ annotations, t, width, height, authorOf, blurred = false }: OverlayProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const scale = useCssPxScale(svgRef, width);
  const uid = useId().replace(/:/g, "");
  // Spotlight and blur go under the other shapes, so a spotlight never dims a label.
  const layer = (a: Annotation) => (a.shape === "spotlight" ? 0 : a.shape === "blur" ? 1 : 2);
  const shown = visibleAt(annotations, t)
    .filter((a) => !(blurred && a.shape === "blur"))
    .sort((a, b) => layer(a) - layer(b));
  const spots = shown.filter((a) => a.shape === "spotlight");
  const places = placeLabels(shown, (a) => !!authorOf, width, height, scale);

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${width} ${height}`}
      className="pointer-events-none absolute inset-0 size-full"
      {...(shown.length ? { role: "group", "aria-label": "Annotations" } : { "aria-hidden": true })}
    >
      {spots.length > 0 && <SpotlightDim spots={spots} uid={uid} width={width} height={height} radius={6 * scale} />}
      {shown.map((a) => (
        <Shape
          key={a.id}
          a={a}
          uid={`${uid}-${a.id}`}
          scale={scale}
          author={authorOf?.(a.author)}
          place={places.get(a.id)}
        />
      ))}
    </svg>
  );
}

/** One dim layer for all active spotlights: it dims everything except each spotlight rect. Overlapping holes stay clear. */
function SpotlightDim({ spots, uid, width, height, radius }: { spots: Annotation[]; uid: string; width: number; height: number; radius: number }) {
  return (
    <g data-spotlight-dim="">
      {/* Mask fill is luminance, not a theme color: white = dim here, black = a clear hole. */}
      <mask id={`${uid}-spot-mask`}>
        <rect x={0} y={0} width={width} height={height} fill="white" />
        {spots.map((a) => (
          <rect key={a.id} x={a.rect.x} y={a.rect.y} width={a.rect.w} height={a.rect.h} rx={radius} fill="black" />
        ))}
      </mask>
      <rect x={0} y={0} width={width} height={height} className="fill-overlay-dim" mask={`url(#${uid}-spot-mask)`} />
    </g>
  );
}

type ShapeProps = { a: Annotation; uid: string; scale: number; author?: AuthorInfo; place?: PlacedLabel };

/** White underlay under a stroke, so annotation ink reads on any UI. */
const HALO = { strokeWidth: 5, strokeOpacity: 0.9, vectorEffect: "non-scaling-stroke", className: "stroke-annotation-halo" } as const;

function Shape({ a, uid, scale, author, place }: ShapeProps) {
  const { x, y, w, h } = a.rect;
  // A custom color comes from the data; the default is the annotation token.
  const stroke = a.color ? { stroke: a.color } : undefined;
  const radius = 6 * scale;
  let body: ReactNode;

  switch (a.shape) {
    case "box":
      body = (
        <>
          <rect x={x} y={y} width={w} height={h} rx={radius} fill="none" {...HALO} />
          <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={radius}
          fill="none"
          strokeWidth={3}
          vectorEffect="non-scaling-stroke"
          className="stroke-annotation"
          style={stroke}
        />
        </>
      );
      break;
    case "arrow":
      // The arrow starts at (x, y) and points at (x + w, y + h).
      body = (
        <>
          <marker
            id={`${uid}-head`}
            viewBox="0 0 10 10"
            refX="7"
            refY="5"
            markerUnits="userSpaceOnUse"
            markerWidth={16 * scale}
            markerHeight={16 * scale}
            orient="auto-start-reverse"
          >
            <path
              d="M 0 0 L 10 5 L 0 10 z"
              className="fill-annotation stroke-annotation-halo"
              strokeWidth={1.5}
              paintOrder="stroke"
              style={a.color ? { fill: a.color } : undefined}
            />
          </marker>
          <line x1={x} y1={y} x2={x + w} y2={y + h} strokeLinecap="round" {...HALO} />
          <line
            x1={x}
            y1={y}
            x2={x + w}
            y2={y + h}
            strokeWidth={3}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            markerEnd={`url(#${uid}-head)`}
            className="stroke-annotation"
            style={stroke}
          />
        </>
      );
      break;
    case "text":
      body = (
        <foreignObject x={x} y={y} width={Math.max(w, 1)} height={Math.max(h, 1)} overflow="visible">
          <div
            style={{ fontSize: 14 * scale, lineHeight: 1.35, gap: CHIP_GAP * scale }}
            className="flex size-full items-start"
          >
            <span
              data-tag=""
              className="bg-annotation text-annotation-foreground font-sans font-medium"
              style={{
                padding: `${4 * scale}px ${10 * scale}px`,
                borderRadius: 4 * scale,
                boxShadow: `0 0 0 ${scale}px var(--color-annotation-halo)`,
                ...(a.color ? { background: a.color } : {}),
              }}
            >
              {a.text ?? ""}
            </span>
            {author && <HtmlChip author={author} scale={scale} top={(14 * 1.35 + 8 - CHIP) * scale / 2} />}
          </div>
        </foreignObject>
      );
      break;
    case "spotlight":
      // The dim is one shared layer (SpotlightDim), so two spotlights never dim each other. Here: only the outline.
      body = (
        <>
        <rect x={x} y={y} width={w} height={h} rx={radius} fill="none" {...HALO} />
        <rect
          x={x}
          y={y}
          width={w}
          height={h}
          rx={radius}
          fill="none"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
          className="stroke-annotation"
          style={stroke}
        />
        </>
      );
      break;
    case "blur":
      body = (
        <foreignObject x={x} y={y} width={w} height={h}>
          <div
            className="bg-background/30 size-full"
            style={{ backdropFilter: "blur(12px)", WebkitBackdropFilter: "blur(12px)", borderRadius: radius }}
          />
        </foreignObject>
      );
      break;
  }

  const g = { "data-shape": a.shape, "data-annotation": a.id, role: "group", "aria-label": a.text || a.shape };
  // A text shape shows its text (and chip) itself. Other shapes: a label = text pill + author chip, placed by placeLabels.
  return (
    <g {...g}>
      {body}
      {a.shape !== "text" && place && <Label text={a.text || undefined} author={author} scale={scale} x={place.x} y={place.y} chipSide={place.chipSide} />}
    </g>
  );
}

/** Label sizes in CSS px (times `scale` = video px). */
const PILL_H = 18;
const CHIP = 16;
const CHIP_GAP = 5;

/** Text pill width in video px: about 6.6 CSS px per character at 11 px, plus padding. */
function pillWidth(text: string, scale: number): number {
  return (text.length * 6.6 + 20) * scale;
}

/** Full label width (pill + gap + chip) in video px. 0 = nothing to show. */
function labelWidth(text: string | undefined, chip: boolean, scale: number): number {
  const pw = text ? pillWidth(text, scale) : 0;
  const cw = chip ? CHIP * scale : 0;
  return pw + cw + (pw && cw ? CHIP_GAP * scale : 0);
}

type Rect = { x: number; y: number; w: number; h: number };
/** Top-left of a label. `chipSide`: the label end away from its shape, where the author chip goes. */
export type Placement = { x: number; y: number; chipSide: "start" | "end" };
/** A placed label: its top-left, chip side, and size in video px. */
export type PlacedLabel = Placement & { w: number; h: number };

function hits(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/**
 * Place all labels in one pass, so a label never covers a marked rect or another label.
 * Taken: every box, spotlight, blur and text rect, plus labels placed so far.
 * Box candidates: right, left, above, below (outside the video or on a taken rect = skip).
 * None free: the right-side label moves down below what it hits. Still none: inside the box, top-left.
 * Arrow labels go at the tail. Every label is clamped into the video.
 */
export function placeLabels(
  shown: Annotation[],
  hasChip: (a: Annotation) => boolean,
  width: number,
  height: number,
  scale: number,
): Map<string, PlacedLabel> {
  const out = new Map<string, PlacedLabel>();
  const taken: Rect[] = shown.filter((a) => a.shape !== "arrow").map((a) => a.rect);
  const lh = PILL_H * scale;
  const gap = 6 * scale;
  const pad = 2 * scale;
  const clampX = (x: number, w: number) => Math.min(Math.max(0, x), Math.max(0, width - w));
  const clampY = (y: number) => Math.min(Math.max(0, y), Math.max(0, height - lh));
  const inVideo = (r: Rect) => r.x >= 0 && r.y >= 0 && r.x + r.w <= width && r.y + r.h <= height;
  const grow = (r: Rect): Rect => ({ x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad });
  const hitOf = (r: Rect) => taken.find((t) => hits(grow(r), t));

  for (const a of shown) {
    if (a.shape === "text") continue;
    const lw = labelWidth(a.text || undefined, hasChip(a), scale);
    if (lw <= 0) continue;
    const r = a.rect;
    let at: Placement | undefined;
    if (a.shape === "arrow") {
      // At the tail, so it never covers what the arrow points at. The chip goes at the end away from the tail.
      const left = r.w >= 0;
      const x = left ? r.x - lw - 4 * scale : r.x + 4 * scale;
      const y = r.h < 0 ? r.y + 26 * scale : r.y - lh - 4 * scale;
      at = { x, y, chipSide: left ? "start" : "end" };
    } else {
      const alignRight = clampX(r.x + r.w - lw, lw);
      const candidates: Placement[] = [
        { x: r.x + r.w + gap, y: r.y, chipSide: "end" },
        { x: r.x - gap - lw, y: r.y, chipSide: "start" },
        { x: alignRight, y: r.y - lh - 4 * scale, chipSide: "start" },
        { x: alignRight, y: r.y + r.h + 4 * scale, chipSide: "start" },
      ];
      at = candidates.find((c) => {
        const box = { x: c.x, y: c.y, w: lw, h: lh };
        return inVideo(box) && !hitOf(box);
      });
      if (!at) {
        // Push the right-side label down, below each rect it hits.
        const x = clampX(r.x + r.w + gap, lw);
        let y = r.y;
        for (let hit = hitOf({ x, y, w: lw, h: lh }); hit && y + lh <= height; hit = hitOf({ x, y, w: lw, h: lh })) {
          y = hit.y + hit.h + pad + 1;
        }
        if (y + lh <= height) at = { x, y, chipSide: "end" };
      }
      at ??= { x: r.x + 4 * scale, y: r.y + 4 * scale, chipSide: "end" };
    }
    at = { ...at, x: clampX(at.x, lw), y: clampY(at.y) };
    taken.push({ x: at.x, y: at.y, w: lw, h: lh });
    out.set(a.id, { ...at, w: lw, h: lh });
  }
  return out;
}

type LabelProps = Placement & { text?: string; author?: AuthorInfo; scale: number };

/** Text pill in annotation ink, plus the author chip apart at `chipSide`. `x`/`y` = top-left of the whole label. */
function Label({ text, author, x, y, scale, chipSide }: LabelProps) {
  const h = PILL_H * scale;
  const pw = text ? pillWidth(text, scale) : 0;
  const cs = CHIP * scale;
  const gap = pw && author ? CHIP_GAP * scale : 0;
  const pillX = author && chipSide === "start" ? cs + gap : 0;
  const chipX = chipSide === "start" ? 0 : pw + gap;
  return (
    <g data-label="" transform={`translate(${x} ${y})`}>
      {text && (
        <g data-tag="" transform={`translate(${pillX} 0)`}>
          <rect
            width={pw}
            height={h}
            rx={4 * scale}
            className="fill-annotation stroke-annotation-halo"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
          <PillText text={text} pw={pw} h={h} scale={scale} />
        </g>
      )}
      {author && <SvgChip author={author} cx={chipX + cs / 2} cy={h / 2} scale={scale} />}
    </g>
  );
}

/** Pill text. The pill width is an estimate: when the real text is longer, squeeze it into the pill. */
function PillText({ text, pw, h, scale }: { text: string; pw: number; h: number; scale: number }) {
  const ref = useRef<SVGTextElement>(null);
  const room = pw - 16 * scale;
  const [fit, setFit] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.getComputedTextLength !== "function") return;
    setFit(el.getComputedTextLength() > room);
  }, [text, room]);
  return (
          <text
            ref={ref}
            {...(fit ? { textLength: room, lengthAdjust: "spacingAndGlyphs" } : {})}
            x={pw / 2}
            y={h / 2}
            dominantBaseline="central"
            textAnchor="middle"
            className="fill-annotation-foreground font-sans"
            style={{ fontSize: 11 * scale, fontWeight: 550, letterSpacing: 0.2 * scale }}
          >
            {text}
          </text>
  );
}

/** Author chip in SVG, same look as AuthorChip: muted circle with a ring, agent logo (bot icon when unknown) or initials. */
function SvgChip({ author, cx, cy, scale }: { author: AuthorInfo; cx: number; cy: number; scale: number }) {
  const label = authorLabel(author);
  const r = (CHIP / 2) * scale;
  const icon = 10 * scale;
  return (
    <g data-author-chip="" data-author-kind={author.kind} data-agent={author.agent} role="img" aria-label={label} className="pointer-events-auto">
      <title>{label}</title>
      <circle cx={cx} cy={cy} r={r} className="fill-annotation-chip stroke-annotation-chip-ring" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      {author.kind === "agent" && hasAgentLogo(author.agent) ? (
        // Logo path is in a 24 box: scale it to the icon size, centered.
        <g data-agent-logo="" aria-hidden="true" className="fill-annotation-chip-ink" transform={`translate(${cx - icon / 2} ${cy - icon / 2}) scale(${icon / 24})`}>
          <path d={AGENT_LOGO_PATHS[author.agent]} />
        </g>
      ) : author.kind === "agent" ? (
        <Bot x={cx - icon / 2} y={cy - icon / 2} size={icon} className="text-annotation-chip-ink" aria-hidden="true" />
      ) : (
        <text
          x={cx}
          y={cy}
          dominantBaseline="central"
          textAnchor="middle"
          aria-hidden="true"
          className="fill-annotation-chip-ink font-sans"
          style={{ fontSize: 9 * scale, fontWeight: 500 }}
        >
          {author.initials}
        </text>
      )}
    </g>
  );
}

/** Author chip in HTML, for a text shape (its pill is HTML, so its width is known only to the browser). */
function HtmlChip({ author, scale, top }: { author: AuthorInfo; scale: number; top: number }) {
  const label = authorLabel(author);
  const size = CHIP * scale;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-author-chip=""
      data-author-kind={author.kind}
      data-agent={author.agent}
      className="bg-annotation-chip text-annotation-chip-ink pointer-events-auto inline-flex shrink-0 items-center justify-center rounded-full font-medium"
      style={{ width: size, height: size, marginTop: top, fontSize: 9 * scale, boxShadow: `0 0 0 ${scale}px var(--color-annotation-chip-ring)` }}
    >
      {author.kind === "agent" && hasAgentLogo(author.agent) ? (
        <AgentLogo agent={author.agent} style={{ width: 10 * scale, height: 10 * scale }} />
      ) : author.kind === "agent" ? (
        <Bot aria-hidden="true" size={10 * scale} />
      ) : (
        <span aria-hidden="true" className="leading-none">
          {author.initials}
        </span>
      )}
    </span>
  );
}

/** Video px per CSS px, so labels keep a fixed on-screen size. */
export function useCssPxScale(ref: React.RefObject<SVGSVGElement | null>, videoWidth: number): number {
  const [scale, setScale] = useState(videoWidth / 960);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      const cssWidth = entry?.contentRect.width ?? 0;
      if (cssWidth > 0) setScale(videoWidth / cssWidth);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, videoWidth]);
  return scale;
}
