import type { StateStorage } from 'zustand/middleware';
import { safeLocalStorageGet, safeLocalStorageRemove, safeLocalStorageSet } from '@zplab/core/lib/localStorageBucket';

// Kept outside the store: a store set would write the session again.
let stale = false;
const listeners = new Set<() => void>();

/** True while the session copy in localStorage lags the in-memory design. */
export const sessionCopyStale = (): boolean => stale;

export function subscribeSessionCopy(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** StateStorage for persist. Without the guard a refused write would throw out of every set. */
export function sessionCopyStorage(): StateStorage {
  return {
    getItem: safeLocalStorageGet,
    setItem: (key, value) => {
      const failed = !safeLocalStorageSet(key, value);
      if (failed === stale) return;
      stale = failed;
      listeners.forEach((fn) => fn());
    },
    removeItem: safeLocalStorageRemove,
  };
}
