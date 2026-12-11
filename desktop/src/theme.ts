/** `system` follows the light or dark setting of the computer. */
export type Theme = 'system' | 'light' | 'dark';

const KEY = 'onesetup:theme';

export function savedTheme(): Theme {
  const value = localStorage.getItem(KEY);
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function applyTheme(theme: Theme): void {
  localStorage.setItem(KEY, theme);
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  // The frame around the page belongs to the operating system.
  void window.onesetupApi.setTheme(theme);
}
