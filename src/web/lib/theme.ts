// Theme preference: stored in localStorage["msl-theme"] and applied as the `dark` class on <html>.
// The inline <script data-msl-theme> in index.html applies it before first paint with the same rule
// as resolveTheme. Nothing here touches document or window at module level, so tests run in node.

export type ThemePref = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "msl-theme";
const DARK_QUERY = "(prefers-color-scheme: dark)";

export function isThemePref(value: unknown): value is ThemePref {
  return value === "light" || value === "dark" || value === "system";
}

/** Pure: dark for "dark", or for "system" when the OS prefers dark. */
export function resolveTheme(pref: ThemePref, prefersDark: boolean): ResolvedTheme {
  return pref === "dark" || (pref === "system" && prefersDark) ? "dark" : "light";
}

/** The stored preference; "system" when absent, unknown or storage is unavailable. */
export function readThemePref(): ThemePref {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePref(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

function prefersDark(): boolean {
  return window.matchMedia(DARK_QUERY).matches;
}

/** Stores the preference and toggles `.dark` on <html>; returns the theme now shown. */
export function applyTheme(pref: ThemePref): ResolvedTheme {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Storage blocked (private mode, policy): the theme still applies for this page.
  }
  const resolved = resolveTheme(pref, prefersDark());
  document.documentElement.classList.toggle("dark", resolved === "dark");
  return resolved;
}

/** Calls `onChange` when the OS preference flips; returns the unsubscribe function. */
export function watchSystemTheme(onChange: (prefersDark: boolean) => void): () => void {
  const media = window.matchMedia(DARK_QUERY);
  const listener = (event: MediaQueryListEvent) => onChange(event.matches);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}
