import { create } from 'zustand';
import type { FetchProgress } from '../../shared/operations';

/** A fetch that is running: the same object from its start to its end. */
export interface Fetching {
  readonly repoId: string;
  /** The remote; undefined when all of them are fetched. */
  readonly remote?: string;
  /** When it started, on this view's clock (`performance.now()`). */
  readonly since: number;
}

interface FetchingStore {
  /** By repository. What only needs to know that there is a fetch does not follow its progress. */
  readonly fetching: Readonly<Record<string, Fetching>>;
  readonly progress: Readonly<Record<string, FetchProgress>>;
}

const useStore = create<FetchingStore>(() => ({ fetching: {}, progress: {} }));

function without<T>(record: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in record)) return record;
  const { [key]: _, ...rest } = record;
  return rest;
}

/** Takes in what the host says of the fetch in a repository (null: there is none, or no longer). */
export function noteFetching(repoId: string, now: FetchProgress | null): void {
  useStore.setState(({ fetching, progress }) => {
    if (!now) return { fetching: without(fetching, repoId), progress: without(progress, repoId) };
    const known = fetching[repoId];
    return {
      fetching:
        known && known.remote === now.remote
          ? fetching
          : {
              ...fetching,
              [repoId]: { repoId, remote: now.remote, since: performance.now() - now.elapsedMs },
            },
      progress: { ...progress, [repoId]: now },
    };
  });
}

/** The fetch running in a repository, if one is. */
export function fetchingIn(repoId: string | undefined): Fetching | undefined {
  return repoId === undefined ? undefined : useStore.getState().fetching[repoId];
}

export function useFetching(repoId: string | undefined): Fetching | undefined {
  return useStore((state) => (repoId === undefined ? undefined : state.fetching[repoId]));
}

/** How far that fetch is; this changes several times a second. */
export function useFetchProgress(repoId: string | undefined): FetchProgress | undefined {
  return useStore((state) => (repoId === undefined ? undefined : state.progress[repoId]));
}
