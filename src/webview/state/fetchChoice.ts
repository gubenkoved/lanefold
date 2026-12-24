import type { BranchesOf, FetchChoice } from '../../shared/fetchChoice';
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
  change: (choice: FetchChoice, here: readonly string[]) => FetchChoice = (choice) => choice,
  wanted?: readonly string[],
): Promise<void> {
  try {
    const [{ choice }, { refs }] = await Promise.all([
      hostRpc().call('remote.fetched', { repoId, remote }),
      hostRpc().call('repo.refs', { repoId }),
    ]);
    const here = refs
      .filter((ref) => ref.kind === 'remote' && ref.remote === remote)
      .map((ref) => ref.short.slice(remote.length + 1));
    await runOperation(
      { kind: 'chooseFetched', remote, ...(wanted ? { wanted } : {}), ...change(choice, here) },
      { review: true, repoId },
    );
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
  void choose(repoId, remote, (choice, here) => withoutBranches(choice, folded(branches, here)));
}

/** Fetching some of a remote's branches and no others. */
export function fetchOnly(repoId: string, remote: string, branches: readonly string[]): void {
  void choose(repoId, remote, (_, here) => ({
    mode: 'only',
    patterns: folded(branches, here),
    except: [],
  }));
}

/**
 * Fetching branches from now on that the remote's fetches leave out. `all`: every branch it has, as
 * it said when it was asked.
 */
export function fetchFromNowOn(
  repoId: string,
  { remote, names }: BranchesOf,
  all: readonly string[] | undefined,
): void {
  void choose(repoId, remote, (choice) => withBranches(choice, names, all), names);
}

/**
 * Fetching branches as they are now, all in one go; later fetches leave them out as before.
 * `onGone` is told of each remote that no longer has some of them.
 */
export function fetchOnce(
  repoId: string,
  branches: readonly BranchesOf[],
  onGone: (remote: string) => void,
): void {
  const [first] = branches;
  // (Just one that is gone is a fetch that failed, and says so.)
  if (branches.length === 1 && first!.names.length === 1)
    return void runOperation({ kind: 'fetch', remote: first!.remote, branch: first!.names[0]! }, { repoId });
  const tellGone = async () => {
    const { refs } = await hostRpc().call('repo.refs', { repoId });
    const here = new Set(refs.map((ref) => ref.name));
    for (const { remote, names } of branches)
      if (names.some((name) => !here.has(`refs/remotes/${remote}/${name}`))) onGone(remote);
  };
  void runOperation(
    { kind: 'fetch', branches },
    {
      repoId,
      onDone: ({ status }) => {
        if (status === 'done') void tellGone().catch(() => undefined);
      },
    },
  );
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
