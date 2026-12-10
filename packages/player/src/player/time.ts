import { formatTime } from "@lookhere/format/browser";

export { formatTime };

/** Short human duration for the header: "4 s", "1 min 12 s". Floors, like formatTime on the timeline. */
export function formatDuration(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/** Jira key from a link or a bare key ("https://x.atlassian.net/browse/DEMO-1" -> "DEMO-1"). */
export function jiraKey(link: string): string {
  const m = /([A-Z][A-Z0-9]+-\d+)(?!.*[A-Z][A-Z0-9]+-\d+)/.exec(link);
  return m?.[1] ?? link;
}

/** Host of the recorded page, or the raw URL when it does not parse. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}
