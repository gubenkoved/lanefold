import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CommitDetails, RepoChangeKind } from '../../shared/models';
import { SharedReads } from '../../shared/sharedReads';
import { errorText } from '../bridge/errorText';
import type { HostRpc } from '../bridge/host';
import { historyCache } from '../graph/historyCache';
import { filesFirst } from './filesFirst';
import { REFRESH_EVENT } from './store';

export interface QueryState<T> {
  readonly data?: T;
  readonly error?: string;
  /** A request is in flight (`data` may still hold the previous result). */
  readonly loading: boolean;
}

/**
 * Runs `fetcher` whenever `key` changes, cancelling the previous request. Keeps returning the
 * previous data while the next request runs (consumers fade it), which avoids flicker when
 * stepping through commits with the keyboard. `key` undefined disables the query. What the fetcher
 * hands to `show` meanwhile shows until its result is there (see {@link filesFirst}).
 */
export function useQuery<T>(
  key: string | undefined,
  fetcher: (signal: AbortSignal, show: (data: T) => void) => Promise<T>,
): QueryState<T> {
  const [state, setState] = useState<{ key?: string; data?: T; error?: string }>({});
  const fetcherRef = useRef(fetcher);
  useLayoutEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    if (key === undefined) return;
    const controller = new AbortController();
    const show = (data: T) => {
      if (!controller.signal.aborted) setState({ key, data });
    };
    fetcherRef.current(controller.signal, show).then(show, (error: unknown) => {
      if (controller.signal.aborted) return;
      setState({ key, error: errorText(error) });
    });
    return () => controller.abort();
  }, [key]);

  if (key === undefined) return { loading: false };
  const fresh = state.key === key;
  return { data: state.data, error: fresh ? state.error : undefined, loading: !fresh };
}

const detailsReads = new SharedReads<CommitDetails>(300);

function detailsKey(repoId: string, sha: string): string {
  return `${historyCache(repoId).version}\0${sha}`;
}

/**
 * Commit details (message body and changed files), cached: commits are immutable. With `signal`,
 * git is stopped when it aborts and nobody else waits for the same commit.
 */
export function fetchCommitDetails(
  rpc: HostRpc,
  repoId: string,
  sha: string,
  signal?: AbortSignal,
): Promise<CommitDetails> {
  return detailsReads.read(
    detailsKey(repoId, sha),
    (stop) => rpc.call('commit.details', { repoId, sha }, { signal: stop }),
    signal,
  );
}

/** Whether a commit's details were read already ({@link fetchCommitDetails} has them at once). */
export function knowsCommitDetails(repoId: string, sha: string): boolean {
  return detailsReads.has(detailsKey(repoId, sha));
}

/** {@link fetchCommitDetails} for a view: `show` gets the commit before a long count of its lines. */
export function readCommitDetails(
  rpc: HostRpc,
  repoId: string,
  sha: string,
  signal: AbortSignal,
  show: (details: CommitDetails) => void,
): Promise<CommitDetails> {
  return filesFirst(
    (lines) =>
      lines
        ? fetchCommitDetails(rpc, repoId, sha, signal)
        : rpc.call('commit.details', { repoId, sha, lines }, { signal }),
    show,
  );
}

/** The details of the commit a view is about (undefined: of none). */
export function useCommitDetails(
  rpc: HostRpc,
  repoId: string,
  sha: string | undefined,
): QueryState<CommitDetails> {
  const version = useRepoVersion(rpc, repoId, ['history', 'config', 'mailmap']);
  return useQuery<CommitDetails>(sha && `${repoId}:${sha}:${version}`, (signal, show) =>
    readCommitDetails(rpc, repoId, sha!, signal, show),
  );
}

/** Copies text and reports success (clipboard access can be denied in some hosts). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Increments when the refs or HEAD of the repository (or of one of several) move, or a refresh is requested. */
export function useRepoVersion(
  rpc: HostRpc,
  repoId: string | readonly string[],
  watched: readonly RepoChangeKind[] = ['refs', 'head'],
): number {
  const [version, setVersion] = useState(0);
  const key = watched.join(',');
  const repos = typeof repoId === 'string' ? repoId : repoId.join('\0');
  useEffect(() => {
    const kindsWatched = new Set(key.split(','));
    const reposWatched = new Set(repos.split('\0'));
    const bump = () => setVersion((value) => value + 1);
    const off = rpc.on('repo.changed', ({ repoId: changed, kinds }) => {
      if (reposWatched.has(changed) && kinds.some((kind) => kindsWatched.has(kind))) bump();
    });
    window.addEventListener(REFRESH_EVENT, bump);
    return () => {
      off();
      window.removeEventListener(REFRESH_EVENT, bump);
    };
  }, [rpc, repos, key]);
  return version;
}
