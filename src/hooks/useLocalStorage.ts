import { useCallback, useEffect, useState } from 'react';

/**
 * useLocalStorage — persisted UI preference hook. Returns [value, setValue]
 * where setValue accepts a value or an updater function. Reads lazily on
 * mount; writes through on every set. Storage failures (private mode,
 * quota) degrade to in-memory state rather than throwing.
 */
export function useLocalStorage<T>(key: string, initialValue: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw !== null ? (JSON.parse(raw) as T) : initialValue;
    } catch {
      return initialValue;
    }
  });

  const set = useCallback((next: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
      try {
        window.localStorage.setItem(key, JSON.stringify(resolved));
      } catch {
        // Storage unavailable — the in-memory value still applies.
      }
      return resolved;
    });
  }, [key]);

  return [value, set] as const;
}

/**
 * useMediaQuery — live subscription to a CSS media query. Used for the
 * UI-1 tablet-band sidebar default (768–1024px defaults to rail when the
 * user has no stored preference; a stored choice always wins).
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(query).matches : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}
