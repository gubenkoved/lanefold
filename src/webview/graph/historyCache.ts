import type { CommitMeta, CommitStats } from '../../shared/models';

/** Merged logs share one cache (a commit can occur in more than one repository). */
export const MERGED_HISTORY = '\0repositories';

interface HistoryCache {
  readonly version: number;
  readonly meta: Map<string, CommitMeta>;
  readonly stats: Map<string, CommitStats>;
}

let version = 0;
const caches = new Map<string, HistoryCache>();

export function historyCache(repoId: string): HistoryCache {
  let cache = caches.get(repoId);
  if (!cache) {
    cache = { version: ++version, meta: new Map(), stats: new Map() };
    caches.set(repoId, cache);
  }
  return cache;
}

/** Replace the maps so late reads on outgoing models cannot repopulate the new ones. */
export function forgetHistory(repoId: string): void {
  caches.delete(repoId);
  caches.delete(MERGED_HISTORY);
}
