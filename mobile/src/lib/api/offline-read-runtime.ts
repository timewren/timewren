import { QueryClient } from '@tanstack/react-query';
import { createOfflineReadCache } from './offline-read-cache';
import { offlineReadDisk } from './offline-read-storage';

export const offlineReadClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
export const offlineReads = createOfflineReadCache(offlineReadClient, offlineReadDisk);

const accessListeners = new Set<() => void>();

export function subscribeToReadAccessDenials(listener: () => void) {
  accessListeners.add(listener);
}

export function denyReadAccess(owner: symbol | undefined) {
  if (!owner || owner !== offlineReads.accessOwner())
    return;
  offlineReads.clear();
  for (const listener of accessListeners)
    listener();
}
