/**
 * Color theme persistence and application for the desktop renderer.
 *
 * Stores the user's preference (`system`, `light`, or `dark`) in `localStorage`, updates the
 * `data-theme` attribute on `<html>` so CSS variables switch immediately, and notifies the Electron
 * main process so the OS window frame matches.
 */

/** `system` follows the light or dark setting of the computer. */
export type Theme = 'system' | 'light' | 'dark';

/** Browser storage key where the chosen theme is persisted across restarts. */
const KEY = 'onesetup:theme';

/**
 * Reads the saved theme from `localStorage`, defaulting to `'system'` if missing or unrecognized.
 *
 * @returns The stored {@link Theme} choice.
 *
 * @example
 * ```ts
 * const initial = savedTheme(); // 'system' | 'light' | 'dark'
 * ```
 */
export function savedTheme(): Theme {
  const value = localStorage.getItem(KEY);
  return value === 'light' || value === 'dark' ? value : 'system';
}

/**
 * Saves the chosen theme, updates `<html data-theme>` for CSS styling, and tells Electron to update
 * the native window titlebar/frame appearance.
 *
 * @param theme - Theme to apply (`'system'`, `'light'`, or `'dark'`).
 *
 * @example
 * ```ts
 * applyTheme('dark'); // sets data-theme="dark" and updates the Electron window frame
 * applyTheme('system'); // removes data-theme so CSS prefers-color-scheme takes over
 * ```
 */
export function applyTheme(theme: Theme): void {
  localStorage.setItem(KEY, theme);
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  // The frame around the page belongs to the operating system.
  void window.onesetupApi.setTheme(theme);
}
