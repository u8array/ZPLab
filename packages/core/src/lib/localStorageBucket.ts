// Prefix-keyed localStorage helpers shared by image/font caches. Quota
// exhaustion and corrupt JSON are routine; hydration must never throw. Headless
// (Node/MCP) or a throwing accessor (blocked cookies) counts as absent: in-memory.

const hasLocalStorage = (): boolean => {
  try {
    return typeof localStorage !== "undefined";
  } catch {
    return false;
  }
};

/** Keys snapshotted before iteration so accept() mutations don't shift indexes. */
export function hydrateLocalStoragePrefix<T>(
  prefix: string,
  accept: (entry: T) => void,
): void {
  if (!hasLocalStorage()) return;
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  for (const key of keys) {
    const raw = localStorage.getItem(key);
    if (raw === null) continue;
    try {
      const entry: unknown = JSON.parse(raw);
      if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
        accept(entry as T);
      }
    } catch {
      // ignore corrupt entries
    }
  }
}

/** Null where storage is absent or blocked. */
export function safeLocalStorageGet(key: string): string | null {
  if (!hasLocalStorage()) return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Caller's in-memory copy is authoritative; localStorage is reload-only. Returns false when the write did not land. */
export function safeLocalStorageSet(key: string, value: string): boolean {
  if (!hasLocalStorage()) return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    // quota full
    return false;
  }
}

export function safeLocalStorageRemove(key: string): void {
  if (!hasLocalStorage()) return;
  try {
    localStorage.removeItem(key);
  } catch {
    // extension/policy interception can make removeItem throw; module must not
  }
}
