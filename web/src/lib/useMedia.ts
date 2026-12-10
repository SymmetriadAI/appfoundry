import { useCallback, useSyncExternalStore } from 'react';

export function useMedia(query: MediaQueryList) {
  const subscribe = useCallback((change: () => void) => {
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, [query]);
  return useSyncExternalStore(subscribe, () => query.matches);
}
