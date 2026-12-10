import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Puts `text` on the clipboard. Where the Clipboard API is missing or refused (a file:// page
 * in some browsers, no focus), it uses `execCommand("copy")`: first with a `copy` event
 * handler, then with a hidden textarea. Rejects if nothing worked.
 */
export async function copyText(text: string): Promise<void> {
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

/** `copied` is the key of the last copy for 1.5 s (for a "Copied" label on that button). */
export function useCopy(): { copied: string | null; copy(text: string, key: string): void } {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback((text: string, key: string) => {
    copyText(text).then(
      () => {
        setCopied(key);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(null), 1500);
      },
      () => setCopied(null),
    );
  }, []);
  return { copied, copy };
}
