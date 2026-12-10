import { useCallback, useEffect, useState } from "react";

export type ThemeChoice = "system" | "light" | "dark";

const query = "(prefers-color-scheme: dark)";

function systemDark(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
}

/**
 * Light or dark. Follows `prefers-color-scheme` until the user picks one in the header.
 * Puts `.dark` on <html>, so portals (tooltips, menus) get the theme too.
 */
export function useTheme(initial: ThemeChoice = "system") {
  const [choice, setChoice] = useState<ThemeChoice>(initial);
  const [sysDark, setSysDark] = useState(systemDark);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(query);
    const on = () => setSysDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  const dark = choice === "system" ? sysDark : choice === "dark";

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }, [dark]);

  const toggle = useCallback(() => setChoice(dark ? "light" : "dark"), [dark]);
  return { dark, choice, setChoice, toggle };
}
