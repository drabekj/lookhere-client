// Entry of the single-file HTML export (vite.single.config.ts). Reads the lookhere-data slot,
// turns the base64 media into Blob URLs and renders the player. No network: everything is inline.
import "./theme.css";
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { FORMAT_VERSION, Recording, isCompatible } from "@lookhere/format/browser";
import { LookHerePlayer, type RecordingMedia } from "./LookHerePlayer";
import { CopyMenu } from "./player/CopyMenu";
import { parseDeepLink, type DeepLink } from "./player/deepLink";
import { createSource } from "./lib/source";

/**
 * The slot payload (see HtmlPayload in packages/cli/src/html.ts). Empty video = no video.
 * The cloud viewer (`/r/<id>`) sends URLs instead of base64: `videoUrl`, `audioUrl`, `posterUrl`, `captionsUrl`.
 */
type Payload = {
  recording: unknown;
  /** The URL the agent copies read (CLI snippets). Wins over the page URL or file name. */
  source?: string;
  /** No `source`: POST here (same-origin cookies) on each copy to get `{ url }` (the link can change between copies). */
  sourceCreateUrl?: string;
  media?: {
    video?: string;
    audio?: string;
    captions?: string;
    poster?: string;
    blurred?: boolean;
    videoUrl?: string;
    audioUrl?: string;
    posterUrl?: string;
    captionsUrl?: string;
  };
};

/** base64 -> Blob URL. `fetch` of a data: URL decodes off the main thread. */
async function blobUrl(base64: string | undefined, type: string): Promise<string | undefined> {
  if (!base64) return undefined;
  const blob = await (await fetch(`data:${type};base64,${base64}`)).blob();
  return URL.createObjectURL(blob);
}

/**
 * The file name of this page, for the CLI snippets (`lookhere read summary <file>`).
 * A cloud share link (`https://.../r/<id>`): the link itself (`lookhere read` takes share URLs).
 */
function fileName(): string | undefined {
  if (/^https?:$/.test(location.protocol) && /\/r\/[^/]+\/?$/.test(location.pathname)) return location.origin + location.pathname;
  if (location.protocol !== "file:") return undefined;
  const name = decodeURIComponent(location.pathname.split("/").pop() ?? "");
  return /\.html?$/i.test(name) ? name : undefined;
}

function Message({ text }: { text: string }) {
  return (
    <div className="text-muted-foreground flex h-full items-center justify-center text-sm" role="alert">
      {text}
    </div>
  );
}

/** The deep link in the URL (`#t=100&tab=network`), read on load and on every hashchange. */
function useHashLink(): DeepLink | undefined {
  const read = () => (location.hash.length > 1 ? parseDeepLink(location.hash) : undefined);
  const [link, setLink] = useState(read);
  useEffect(() => {
    const on = () => setLink(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return link;
}

function WithLink({ children }: { children(link: DeepLink | undefined): ReactNode }) {
  return <>{children(useHashLink())}</>;
}

async function main(): Promise<void> {
  const root = createRoot(document.getElementById("root")!);
  let payload: Payload;
  try {
    payload = JSON.parse(document.getElementById("lookhere-data")?.textContent ?? "{}") as Payload;
  } catch {
    root.render(<Message text="The recording data in this file is not valid." />);
    return;
  }
  const parsed = Recording.safeParse(payload.recording);
  if (!parsed.success) {
    root.render(<Message text="This file has no recording data." />);
    return;
  }
  const recording = parsed.data;
  if (!isCompatible(recording.manifest.version)) {
    root.render(<Message text={`This player reads format 1.x.x. The file has format ${recording.manifest.version}.`} />);
    return;
  }
  document.title = recording.manifest.title || "LookHere";
  const m = payload.media ?? {};
  const [video, audio, poster] = await Promise.all([
    m.videoUrl ?? blobUrl(m.video, "video/mp4"),
    m.audioUrl ?? blobUrl(m.audio, "audio/mp4"),
    m.posterUrl ?? blobUrl(m.poster, "image/jpeg"),
  ]);
  const media: RecordingMedia = {
    video,
    audio,
    poster,
    captions: m.captionsUrl ?? (m.captions ? URL.createObjectURL(new Blob([m.captions], { type: "text/vtt" })) : undefined),
    blurred: m.blurred,
  };
  const given = typeof payload.source === "string" && payload.source ? payload.source : undefined;
  const createUrl = typeof payload.sourceCreateUrl === "string" && payload.sourceCreateUrl ? payload.sourceCreateUrl : undefined;
  // One call per copy, never kept: the host page can revoke the link between two copies.
  const resolveSource = !given && createUrl ? () => createSource(createUrl) : undefined;
  const source = given ?? (resolveSource ? undefined : fileName());
  root.render(
    <StrictMode>
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1">
          <WithLink>
            {(link) => (
              <LookHerePlayer
                recording={recording}
                media={media}
                source={source}
                resolveSource={resolveSource}
                copyForAgent={<CopyMenu recording={recording} source={given} resolveSource={resolveSource} />}
                link={link}
              />
            )}
          </WithLink>
        </div>
        <footer className="text-muted-foreground shrink-0 px-4 py-1.5 text-xs">
          Made with <span className="lh-wordmark text-foreground text-[13px]">lookhere</span> (format {FORMAT_VERSION})
        </footer>
      </div>
    </StrictMode>,
  );
}

void main();
