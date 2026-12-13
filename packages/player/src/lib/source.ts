import { useCallback } from "react";

/**
 * The source the agent copies read (a file name or URL). `source` when set. Else `resolveSource()`,
 * on each copy (nothing is kept: the host can change or revoke the link between two copies).
 * Gives `undefined` when there is neither or it fails.
 */
export function useSource(source: string | undefined, resolveSource?: () => Promise<string>): () => Promise<string | undefined> {
  return useCallback(() => {
    if (source !== undefined || !resolveSource) return Promise.resolve(source);
    return resolveSource().catch(() => undefined);
  }, [source, resolveSource]);
}

/**
 * POSTs `url` (same-origin cookies) and gives the `url` of the JSON answer `{ url, created? }`.
 * Rejects on a failed request or an answer with no URL.
 * On success it dispatches the window event `lookhere-source` with `detail: { url, created }`
 * (`created`: the server made a new link for this call). A host page can listen.
 */
export async function createSource(url: string): Promise<string> {
  const res = await fetch(url, { method: "POST", credentials: "same-origin" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { url?: unknown; created?: unknown };
  if (typeof body.url !== "string" || !body.url) throw new Error("No url in the answer.");
  window.dispatchEvent(
    new CustomEvent("lookhere-source", {
      detail: { url: body.url, created: body.created === true },
    }),
  );
  return body.url;
}
