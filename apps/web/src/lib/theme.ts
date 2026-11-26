import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'color-scheme';

export function resolveNextTogglePreference(
  currentRendered: ResolvedTheme,
  systemTheme: ResolvedTheme,
): ThemePreference {
  const target: ResolvedTheme = currentRendered === 'dark' ? 'light' : 'dark';
  return target === systemTheme ? 'system' : target;
}

export function getMetaColorSchemeContent(preference: ThemePreference): string {
  return preference === 'system' ? 'light dark' : preference;
}

function readStoredPreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === 'light' || stored === 'dark') {
      return stored;
    }
  } catch {
    // Storage access blocked
  }
  return 'system';
}

function resolveSystemTheme(): ResolvedTheme {
  if (typeof window === 'undefined') return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyThemeToDocument(preference: ThemePreference): ResolvedTheme {
  const resolved: ResolvedTheme =
    preference === 'system' ? resolveSystemTheme() : preference;

  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) {
      meta.setAttribute('content', getMetaColorSchemeContent(preference));
    }
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    document.documentElement.dataset.themePref = preference;
  }

  return resolved;
}

/**
 * Manages FOUC-free light/dark/system theme state synced across
 * `<meta name="color-scheme">`, CSS `:root`, and cross-tab `storage` events.
 */
export function useTheme() {
  const [preference, setPreferenceState] = useState<ThemePreference>(() =>
    readStoredPreference(),
  );
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    applyThemeToDocument(readStoredPreference()),
  );

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    try {
      if (next === 'system') {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, next);
      }
    } catch {
      // Ignore storage failures
    }
    setResolvedTheme(applyThemeToDocument(next));
  }, []);

  const toggleTheme = useCallback(() => {
    const next = resolveNextTogglePreference(resolvedTheme, resolveSystemTheme());
    setPreference(next);
  }, [resolvedTheme, setPreference]);

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');

    const sync = () => {
      const current = readStoredPreference();
      setPreferenceState(current);
      setResolvedTheme(applyThemeToDocument(current));
    };

    const onMediaChange = () => {
      // Keep an explicit override pinned even if OS later shifts to match it.
      if (readStoredPreference() === 'system') {
        setResolvedTheme(applyThemeToDocument('system'));
      }
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === STORAGE_KEY) {
        sync();
      }
    };

    media.addEventListener('change', onMediaChange);
    window.addEventListener('storage', onStorage);
    return () => {
      media.removeEventListener('change', onMediaChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return {
    preference,
    resolvedTheme,
    setPreference,
    toggleTheme,
  };
}
