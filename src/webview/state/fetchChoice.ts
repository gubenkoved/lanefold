import type { FetchChoice } from '../../shared/fetchChoice';
import { folded, withBranches, withoutBranches } from '../../shared/fetchChoice';
import { errorText } from '../bridge/errorText';
import { toast } from '../components/Toast';
import { runOperation } from './operations';
import { hostRpc } from './store';

/*
 * Choosing which branches a remote's fetches bring: always through its form, which shows what
 * stays, what leaves this repository, and the git commands.
 */

/** Opens the form with the choice `change` makes of the one in place. */
async function choose(
  repoId: string,
  remote: string,
  change: (choice: FetchChoice, all: readonly string[]) => FetchChoice = (choice) => choice,
): Promise<void> {
  try {
    const [{ choice }, { refs }] = await Promise.all([
      hostRpc().call('remote.fetched', { repoId, remote }),
      hostRpc().call('repo.refs', { repoId }),
    ]);
    const all = refs
      .filter((ref) => ref.kind === 'remote' && ref.remote === remote)
      .map((ref) => ref.short.slice(remote.length + 1));
    await runOperation({ kind: 'chooseFetched', remote, ...change(choice, all) }, { review: true, repoId });
  } catch (error) {
    toast(`Could not read what is fetched from ${remote}`, { kind: 'error', detail: errorText(error) });
  }
}

/** Choosing what is fetched from a remote, starting from what is now. */
export function chooseFetched(repoId: string, remote: string): void {
  void choose(repoId, remote);
}

/** No longer fetching some of a remote's branches (names, or patterns such as "bot/*"). */
export function stopFetching(repoId: string, remote: string, branches: readonly string[]): void {
  void choose(repoId, remote, (choice, all) => withoutBranches(choice, folded(branches, all)));
}

/** Fetching some of a remote's branches and no others. */
export function fetchOnly(repoId: string, remote: string, branches: readonly string[]): void {
  void choose(repoId, remote, (_, all) => ({ mode: 'only', patterns: folded(branches, all), except: [] }));
}

/** Fetching branches from now on that the remote's fetches leave out. */
export function fetchFromNowOn(repoId: string, remote: string, branches: readonly string[]): void {
  void choose(repoId, remote, (choice) => withBranches(choice, branches));
}

/** Fetching one branch as it is now; later fetches leave it out as before. */
export function fetchOnce(repoId: string, remote: string, branch: string): void {
  void runOperation({ kind: 'fetch', remote, branch }, { repoId });
}

/**
 * Fetching one branch and checking it out. It is fetched from now on, for the local branch to
 * have something to pull from.
 */
export function fetchAndSwitch(repoId: string, remote: string, branch: string): void {
  void runOperation(
    { kind: 'fetch', remote, branch, keep: true },
    {
      repoId,
      onDone: (result) => {
        if (result.status === 'done')
          void runOperation({ kind: 'checkout', target: `${remote}/${branch}` }, { repoId });
      },
    },
  );
}
