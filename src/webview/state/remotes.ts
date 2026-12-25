import { useState } from 'react';
import type { RemoteInfo } from '../../shared/models';
import { useHost } from '../hostContext';
import { runOperation, type RunOptions } from './operations';
import { useQuery, useRepoVersion } from './queries';

/** The repository's remotes (fetched or not), reloaded when refs or git's settings change. */
export function useRemotes(repoId: string | undefined): readonly RemoteInfo[] | undefined {
  const host = useHost();
  const version = useRepoVersion(host.rpc, repoId ?? '', ['refs', 'config']);
  return useQuery(repoId ? `${repoId}:remotes:${version}` : undefined, () =>
    host.rpc.call('repo.remotes', { repoId: repoId! }),
  ).data;
}

const NO_REMOTES: readonly string[] = [];

/** The remotes whose fetches leave branches out (read while `active`). */
export function useNarrowedRemotes(
  repoId: string,
  remotes: readonly string[],
  active: boolean,
): readonly string[] {
  const { rpc } = useHost();
  const version = useRepoVersion(rpc, repoId, ['config']);
  const { data } = useQuery(
    active && remotes.length > 0 ? JSON.stringify([repoId, version, remotes]) : undefined,
    async () => {
      const read = await Promise.all(
        remotes.map((remote) => rpc.call('remote.fetched', { repoId, remote }).catch(() => undefined)),
      );
      return remotes.filter((_, index) => (read[index]?.choice.mode ?? 'all') !== 'all');
    },
  );
  const [last, setLast] = useState(data);
  if (data && data !== last) setLast(data);
  return data ?? last ?? NO_REMOTES;
}

/**
 * Starts adding a remote: a form in the review sheet, fetching it right away by default. While
 * the repository has no "origin", that is the name suggested.
 */
export function addRemote(existing: readonly RemoteInfo[] = [], options: RunOptions = {}): void {
  const name = existing.some((remote) => remote.name === 'origin') ? '' : 'origin';
  void runOperation({ kind: 'addRemote', name, url: '', fetch: true }, options);
}
