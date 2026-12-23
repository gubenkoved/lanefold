import { useEffect } from 'react';
import { create } from 'zustand';
import { hostRpc } from './store';

/** Favorite refs (full names) per repository, persisted by the host. */
const useFavorites = create<{ byRepo: Readonly<Record<string, readonly string[]>> }>(() => ({
  byRepo: {},
}));
const loading = new Set<string>();

function key(repoId: string): string {
  return `favorites:${repoId}`;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** The repository's favorite refs (loaded on first use). */
export function useFavoriteRefs(repoId: string): readonly string[] {
  const favorites = useFavorites((state) => state.byRepo[repoId]);
  useEffect(() => {
    if (favorites || loading.has(repoId)) return;
    loading.add(repoId);
    hostRpc()
      .call('storage.get', { key: key(repoId) })
      .then((stored) => {
        const list = isStringArray(stored) ? stored : [];
        useFavorites.setState((state) => ({ byRepo: { ...state.byRepo, [repoId]: list } }));
      })
      .catch(() => undefined)
      .finally(() => loading.delete(repoId));
  }, [repoId, favorites]);
  return favorites ?? [];
}

/** Keeps refs among the favorites, or no longer. */
export function setFavorites(repoId: string, refs: readonly string[], favorite: boolean): void {
  const names = new Set(refs);
  const others = (useFavorites.getState().byRepo[repoId] ?? []).filter((name) => !names.has(name));
  const next = favorite ? [...others, ...names] : others;
  useFavorites.setState((state) => ({ byRepo: { ...state.byRepo, [repoId]: next } }));
  void hostRpc()
    .call('storage.set', { key: key(repoId), value: next })
    .catch(() => undefined);
}

export function toggleFavorite(repoId: string, ref: string): void {
  const favorite = !!useFavorites.getState().byRepo[repoId]?.includes(ref);
  setFavorites(repoId, [ref], !favorite);
}
