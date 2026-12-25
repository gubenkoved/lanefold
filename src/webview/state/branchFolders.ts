import { useEffect } from 'react';
import { create } from 'zustand';
import { hostRpc } from './store';

/*
 * The folders of the branches pane that are not as they start (local ones open, those of a remote
 * folded), by the IDs of their rows: per repository, persisted by the host.
 */
const useTurned = create<{ byRepo: Readonly<Record<string, ReadonlySet<string>>> }>(() => ({ byRepo: {} }));
const reading = new Map<string, Promise<void>>();
const NONE: ReadonlySet<string> = new Set();

const key = (repoId: string) => `branch-folders:${repoId}`;
const listOf = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : undefined;

/** The local folders that were folded when all repositories shared what was. */
function sharedBefore(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem('lanefold.branches.collapsed') ?? '[]');
    return listOf(stored)?.filter((id) => id.startsWith('local/')) ?? [];
  } catch {
    return [];
  }
}

const keep = (repoId: string, turned: ReadonlySet<string>) =>
  useTurned.setState(({ byRepo }) => ({ byRepo: { ...byRepo, [repoId]: turned } }));

function read(repoId: string): Promise<void> {
  const before = reading.get(repoId);
  if (before) return before;
  const stored = hostRpc()
    .call('storage.get', { key: key(repoId) })
    .catch(() => undefined)
    .then((value) => keep(repoId, new Set(listOf(value) ?? sharedBefore())));
  reading.set(repoId, stored);
  return stored;
}

/** The repository's (read on first use). */
export function useTurnedFolders(repoId: string): ReadonlySet<string> {
  useEffect(() => void read(repoId), [repoId]);
  return useTurned((state) => state.byRepo[repoId]) ?? NONE;
}

/** Turns folders, or has them as they start again. */
export function turnFolders(repoId: string, ids: readonly string[], turned: boolean): void {
  const known = useTurned.getState().byRepo[repoId];
  if (!known) {
    // So that it adds to what is stored, and does not take its place.
    void read(repoId).then(() => turnFolders(repoId, ids, turned));
    return;
  }
  const next = new Set(known);
  for (const id of ids) {
    if (turned) next.add(id);
    else next.delete(id);
  }
  keep(repoId, next);
  void hostRpc()
    .call('storage.set', { key: key(repoId), value: [...next] })
    .catch(() => undefined);
}
