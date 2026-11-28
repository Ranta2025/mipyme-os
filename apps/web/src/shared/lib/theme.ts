/**
 * Light/dark theme resolution.
 *
 * The same rules run twice: once in the inline script of `index.html`, before
 * React mounts (so the first paint already has the right colors), and once in
 * the theme provider. Keep both in sync when a rule changes.
 */

export type Theme = 'light' | 'dark';

/** Key used by the inline bootstrap script in `index.html`. */
export const THEME_STORAGE_KEY = 'mipyme-os-theme';

const THEMES: readonly Theme[] = ['light', 'dark'];

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

/** Stored preference, or `null` when the user never chose a theme. */
export function readStoredTheme(): Theme | null {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(stored) ? stored : null;
  } catch {
    // Storage can be blocked (private mode, hardened browsers): fall back to the system.
    return null;
  }
}

export function prefersDark(): boolean {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

export function resolveInitialTheme(): Theme {
  return readStoredTheme() ?? (prefersDark() ? 'dark' : 'light');
}

export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // The theme still applies for this session; only the preference is lost.
  }
}

/** Class strategy: `.dark` on `<html>` switches every design token at once. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
}
