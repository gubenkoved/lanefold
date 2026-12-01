import { create } from 'zustand';
import type { StashEntry } from '../../shared/models';
import { useHost } from '../hostContext';
import { useQuery, useRepoVersion } from './queries';
import { showStashes, useApp } from './store';

/** The repository's stash list (newest first), reloaded when it changes. */
export function useStashes(repoId: string | undefined): readonly StashEntry[] | undefined {
  const host = useHost();
  const version = useRepoVersion(host.rpc, repoId ?? '', ['stash']);
  return useQuery(repoId ? `${repoId}:stashes:${version}` : undefined, () =>
    host.rpc.call('stash.list', { repoId: repoId! }),
  ).data;
}

/**
 * The stash selected in the Stashes tab, per repository, and where it was on the list: when it
 * leaves the list, its neighbour takes its place.
 */
export const useStashSelection = create<{
  readonly byRepo: Readonly<Record<string, { readonly sha: string; readonly index: number }>>;
}>(() => ({ byRepo: {} }));

export function selectStash(repoId: string, entry: StashEntry): void {
  useStashSelection.setState((state) => ({
    byRepo: { ...state.byRepo, [repoId]: { sha: entry.sha, index: entry.index } },
  }));
}

/** Opens the Stashes tab on a stash: selected there, with what it holds beside it. */
export function showStash(entry: StashEntry): void {
  const repoId = useApp.getState().activeRepoId;
  if (repoId) selectStash(repoId, entry);
  showStashes();
}
