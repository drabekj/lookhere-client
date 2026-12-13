import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Puts `text` on the clipboard. Where the Clipboard API is missing or refused (a file:// page
 * in some browsers, no focus), it uses `execCommand("copy")`: first with a `copy` event
 * handler, then with a hidden textarea. Rejects if nothing worked.
 *
 * `text` can be a promise (a URL that comes from a request). Then, where `ClipboardItem` exists,
 * the write starts in the same click with the promise in it: Safari keeps the user gesture that way.
 * Call this in the click handler, before any await.
 */
export async function copyText(text: string | Promise<string>): Promise<void> {
  if (typeof text !== "string") {
    const clip = navigator.clipboard as Clipboard | undefined;
    if (clip?.write && typeof ClipboardItem !== "undefined") {
      try {
        const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
        await clip.write([new ClipboardItem({ "text/plain": blob })]);
        return;
      } catch {
        // Refused (or no promise support): write the text after the wait.
      }
    }
    text = await text;
  }
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return;
    }
  } catch {
    // Not a secure context, or no permission: use the old way.
  }
  if (copyWithEvent(text) || copyWithTextarea(text)) return;
  throw new Error("Cannot copy to the clipboard.");
}

function copyWithEvent(text: string): boolean {
  let done = false;
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return;
    e.clipboardData.setData("text/plain", text);
    e.preventDefault();
    done = true;
  };
  document.addEventListener("copy", onCopy);
  try {
    return document.execCommand("copy") && done;
  } catch {
    return false;
  } finally {
    document.removeEventListener("copy", onCopy);
  }
}

function copyWithTextarea(text: string): boolean {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

/**
 * `copied` is the key of the last copy for 1.5 s (for a "Copied" label on that button).
 * `failed` is the key of a copy that did not work, for 3 s (for a "Copy failed" label).
 */
export function useCopy(): { copied: string | null; failed: string | null; copy(text: string | Promise<string>, key: string): void } {
  const [state, setState] = useState<{ copied: string | null; failed: string | null }>({ copied: null, failed: null });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback((text: string | Promise<string>, key: string) => {
    const show = (copied: string | null, failed: string | null, ms: number) => {
      setState({ copied, failed });
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState({ copied: null, failed: null }), ms);
    };
    copyText(text).then(
      () => show(key, null, 1500),
      () => show(null, key, 3000),
    );
  }, []);
  return { ...state, copy };
}
