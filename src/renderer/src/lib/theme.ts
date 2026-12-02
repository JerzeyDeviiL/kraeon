import { useCallback, useEffect, useState } from 'react';

export type Theme = 'dark' | 'light';
const KEY = 'kraeon.theme';

export function getTheme(): Theme {
  const v = localStorage.getItem(KEY);
  return v === 'light' ? 'light' : 'dark';
}

export function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
}

// Stationery default is dark; the choice persists per browser profile.
export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setThemeState] = useState<Theme>(getTheme);
  const setTheme = useCallback((t: Theme) => {
    localStorage.setItem(KEY, t);
    applyTheme(t);
    setThemeState(t);
  }, []);
  // keep in sync if another part of the app flips the attribute
  useEffect(() => {
    const obs = new MutationObserver(() => {
      const cur = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
      setThemeState((prev) => (prev === cur ? prev : cur));
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);
  return [theme, setTheme];
}
