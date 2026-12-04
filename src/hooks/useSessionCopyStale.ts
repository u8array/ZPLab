import { useSyncExternalStore } from 'react';
import { sessionCopyStale, subscribeSessionCopy } from '../store/sessionCopy';

export function useSessionCopyStale(): boolean {
  return useSyncExternalStore(subscribeSessionCopy, sessionCopyStale);
}
