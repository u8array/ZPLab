import { describe, it, expect, afterEach, vi } from 'vitest';
import { useLabelStore } from './labelStore';
import { createJSONStorage } from 'zustand/middleware';
import { sessionCopyStale, sessionCopyStorage, subscribeSessionCopy } from './sessionCopy';
import { putImage, removeImage } from '@zplab/core/lib/imageCache';

const SESSION = 'zpl-designer-session';
const full = () => vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
  throw new DOMException('quota', 'QuotaExceededError');
});
const storedObjects = (): number => (JSON.parse(localStorage.getItem(SESSION) ?? '{}') as { state?: { pages?: { objects: unknown[] }[] } }).state?.pages?.[0]?.objects.length ?? 0;

afterEach(() => {
  vi.restoreAllMocks();
  useLabelStore.getState().newDesign();
});

describe('a session write the storage refuses', () => {
  it('keeps the action and reports the session copy as stale until a write lands', () => {
    const before = storedObjects();
    const told = vi.fn();
    const unsubscribe = subscribeSessionCopy(told);
    const refusing = full();
    expect(useLabelStore.getState().addObject('text')).toEqual(expect.any(String));
    expect(sessionCopyStale()).toBe(true);
    expect(storedObjects()).toBe(before);

    refusing.mockRestore();
    useLabelStore.getState().addObject('text');
    expect(sessionCopyStale()).toBe(false);
    expect(storedObjects()).toBe(before + 2);
    expect(told).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('reports stale where storage is blocked', () => {
    const open = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    try {
      const storage = createJSONStorage(sessionCopyStorage);
      expect(storage?.getItem(SESSION)).toBeNull();
      void storage?.setItem(SESSION, { state: {}, version: 0 });
      expect(sessionCopyStale()).toBe(true);
    } finally {
      if (open) Object.defineProperty(globalThis, 'localStorage', open);
    }
  });

  it('leaves a refused cache write out of the stale report', () => {
    full();
    putImage({ id: 'a', name: 'a.png', dataUrl: 'data:image/png;base64,AA', width: 8, height: 8 });
    expect(sessionCopyStale()).toBe(false);
    removeImage('a');
  });
});
