import { useSyncExternalStore } from 'react';

// UI theme: the user's choice is stored in the browser, "system" follows the OS setting.
export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

const STORAGE_KEY = 'specforge.theme';
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set<() => void>();

function readTheme(): Theme {
  const saved = localStorage.getItem(STORAGE_KEY);
  return THEMES.includes(saved as Theme) ? (saved as Theme) : 'system';
}

let current = readTheme();

// <html> always has the resolved theme; CSS looks only at data-theme.
function apply() {
  const dark = current === 'dark' || (current === 'system' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}

export function setTheme(theme: Theme) {
  current = theme;
  if (theme === 'system') localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, theme);
  apply();
  listeners.forEach((l) => l());
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
}

darkQuery.addEventListener('change', apply);
apply();
