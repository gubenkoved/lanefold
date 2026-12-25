import { revisions } from '../git/args';
import { parseStatus } from '../parsers/status';
import { readConfiguredRemotes, trackingRefFor } from './remotes';
import type { Repository } from './repository';

/** A branch to offer in a picker (switch to, compare with). */
export interface BranchChoice {
  /** Short name: "main", "origin/feature". */
  readonly name: string;
  readonly kind: 'branch' | 'remote';
  readonly sha: string;
  /** Committer date of its tip (seconds). */
  readonly time: number;
  readonly subject: string;
  readonly upstream?: string;
  readonly ahead?: number;
  readonly behind?: number;
  /** The upstream was deleted on the remote. */
  readonly gone?: boolean;
  readonly current: boolean;
}

export function branchRevision(choice: BranchChoice): string {
  return `refs/${choice.kind === 'branch' ? 'heads' : 'remotes'}/${choice.name}`;
}

/** A branch as git names it in full, by its short name. */
function shortBranch(ref: string): string {
  return ref.replace(/^refs\/(?:heads|remotes)\//, '');
}

const FORMAT = [
  '%(refname)',
  '%(objectname)',
  '%(committerdate:unix)',
  '%(upstream)',
  '%(upstream:track)',
  '%(HEAD)',
  '%(symref)',
  '%(upstream:remotename)',
  '%(upstream:remoteref)',
  '%(subject)',
].join('%00');

/** Local and remote-tracking branches, most recently committed first. */
export async function branchChoices(repo: Repository): Promise<BranchChoice[]> {
  const { stdout } = await repo.git(
    ['for-each-ref', '--sort=-committerdate', `--format=${FORMAT}`, 'refs/heads/', 'refs/remotes/'],
    { readOnly: true, background: true, label: 'List branches' },
  );
  // One whose upstream is only left out of what is fetched looks the same to git.
  const remotes = stdout.includes('[gone]') ? await readConfiguredRemotes(repo).catch(() => []) : [];
  const leftOut = (remote: string, ref: string) => {
    const configured = remotes.find(({ name }) => name === remote);
    return !!configured && trackingRefFor(configured, ref) === undefined;
  };
  const choices: BranchChoice[] = [];
  for (const line of stdout.split('\n')) {
    const [ref, sha, time, upstream, track, head, symref, remote, remoteRef, ...subject] = line.split('\0');
    if (!ref || !sha || symref) continue; // refs/remotes/origin/HEAD and the like
    const local = ref.startsWith('refs/heads/');
    const ahead = /ahead (\d+)/.exec(track ?? '')?.[1];
    const behind = /behind (\d+)/.exec(track ?? '')?.[1];
    choices.push({
      name: shortBranch(ref),
      kind: local ? 'branch' : 'remote',
      sha,
      time: Number(time) || 0,
      subject: subject.join('\0'),
      upstream: upstream ? shortBranch(upstream) : undefined,
      ahead: ahead ? Number(ahead) : undefined,
      behind: behind ? Number(behind) : undefined,
      gone: (track === '[gone]' && !leftOut(remote!, remoteRef!)) || undefined,
      current: head === '*',
    });
  }
  return choices;
}

/** Branches checked out recently, newest first (from HEAD's reflog), without the current one. */
export async function recentBranches(repo: Repository, limit = 6): Promise<string[]> {
  const [result, { branch }] = await Promise.all([
    repo.git(['reflog', 'show', '--format=%gs', '-n', '400', 'HEAD', '--'], {
      readOnly: true,
      background: true,
      label: 'Recent branches',
      okExitCodes: [0, 128],
    }),
    repo.head(),
  ]);
  if (result.exitCode !== 0) return [];
  const recent: string[] = [];
  for (const line of result.stdout.split('\n')) {
    // "checkout: moving from main to feature/login"
    const from = /^checkout: moving from (\S+) to \S+$/.exec(line)?.[1];
    if (from && !/^[0-9a-f]{7,64}$/.test(from) && !recent.includes(from)) recent.push(from);
    if (recent.length > limit) break;
  }
  return recent.filter((name) => name !== branch).slice(0, limit);
}

/** A branch that is likely what the checked-out one should be rebased onto, and why. */
export interface TargetHint {
  /** Short name: "main", "origin/main". */
  readonly name: string;
  readonly reason: string;
}

/** Branches to rebase the checked-out one onto, in the order a picker lists them. */
export interface RebaseTargets {
  /** The branch checked out, when there is one. */
  readonly current?: string;
  /** Those something speaks for, the likeliest first, each with its reason. */
  readonly suggested: readonly { readonly choice: BranchChoice; readonly reason: string }[];
  /** Local branches checked out lately, the latest first. */
  readonly recent: readonly BranchChoice[];
  /** The other local branches, most recently committed first. */
  readonly branches: readonly BranchChoice[];
  /** Every remote branch (a branch is as often rebased onto `origin/main` as onto `main`). */
  readonly remotes: readonly BranchChoice[];
}

/**
 * Orders `choices` (see {@link branchChoices}) as targets of a rebase: the checked-out branch is
 * left out, the branches `hints` speak for come first (once each, with the first reason given),
 * then those named in `recent` (see {@link recentBranches}).
 */
export function rebaseTargets(
  choices: readonly BranchChoice[],
  recent: readonly string[],
  hints: readonly TargetHint[] = [],
): RebaseTargets {
  const current = choices.find((choice) => choice.current);
  const offered = choices.filter((choice) => !choice.current);
  const suggested: { choice: BranchChoice; reason: string }[] = [];
  for (const hint of hints) {
    const choice = offered.find((candidate) => candidate.name === hint.name);
    if (choice && !suggested.some((other) => other.choice === choice))
      suggested.push({ choice, reason: hint.reason });
  }
  const rest = offered.filter((choice) => !suggested.some((other) => other.choice === choice));
  const local = rest.filter((choice) => choice.kind === 'branch');
  return {
    current: current?.name,
    suggested,
    recent: recent
      .map((name) => local.find((choice) => choice.name === name))
      .filter((choice): choice is BranchChoice => !!choice),
    branches: local.filter((choice) => !recent.includes(choice.name)),
    remotes: rest.filter((choice) => choice.kind === 'remote'),
  };
}

/**
 * What speaks for a target of a rebase of the checked-out branch, the likeliest first:
 * - the one it was rebased onto last time (`lastUsed`);
 * - its upstream, when that is another branch than its own copy on a remote;
 * - the base other tools recorded for it (VS Code's `branch.<name>.vscode-merge-base`, the
 *   GitHub CLI's `gh-merge-base`), or the branch git says it was created from (its reflog);
 * - the repository's main branch (`trunk`).
 * Names only: {@link rebaseTargets} keeps those that are branches here.
 */
export async function rebaseTargetHints(
  repo: Repository,
  known: { readonly lastUsed?: string; readonly trunk?: string } = {},
): Promise<TargetHint[]> {
  const hints: TargetHint[] = [];
  if (known.lastUsed) hints.push({ name: shortBranch(known.lastUsed), reason: 'rebased onto last time' });
  const { branch, upstream } = await headStatus(repo);
  if (branch) {
    // "origin/topic" for "topic" is the branch itself, published: not something to rebase onto.
    if (upstream && upstream.slice(upstream.indexOf('/') + 1) !== branch)
      hints.push({ name: upstream, reason: 'its upstream' });
    const options = { readOnly: true, background: true, label: 'Base of the branch' } as const;
    const [vscode, gh, created] = await Promise.all([
      repo.git(['config', '--get', `branch.${branch}.vscode-merge-base`], {
        ...options,
        okExitCodes: [0, 1],
      }),
      repo.git(['config', '--get', `branch.${branch}.gh-merge-base`], { ...options, okExitCodes: [0, 1] }),
      repo.git(['reflog', 'show', '--format=%gs', ...revisions(`refs/heads/${branch}`), '--'], {
        ...options,
        okExitCodes: [0, 128],
      }),
    ]);
    for (const recorded of [vscode.stdout.trim(), gh.stdout.trim()])
      if (recorded) hints.push({ name: shortBranch(recorded), reason: 'recorded as its base' });
    // The oldest entry of its reflog: "branch: Created from main" (or from HEAD, which names none).
    const from = /^branch: Created from (\S+)$/.exec(created.stdout.trim().split('\n').at(-1) ?? '')?.[1];
    if (from && from !== 'HEAD') hints.push({ name: shortBranch(from), reason: 'created from it' });
  }
  if (known.trunk) hints.push({ name: known.trunk, reason: 'the main branch' });
  return hints;
}

/** The targets of a rebase of the checked-out branch, as a picker lists them. */
export async function readRebaseTargets(
  repo: Repository,
  known: { readonly lastUsed?: string; readonly trunk?: string } = {},
): Promise<RebaseTargets> {
  const [choices, recent, hints] = await Promise.all([
    branchChoices(repo),
    recentBranches(repo),
    rebaseTargetHints(repo, known),
  ]);
  return rebaseTargets(choices, recent, hints);
}

/** The checked-out branch and how it stands against its upstream (as of the last fetch). */
export interface HeadStatus {
  readonly branch?: string;
  readonly sha?: string;
  readonly upstream?: string;
  readonly ahead: number;
  readonly behind: number;
}

export async function headStatus(repo: Repository): Promise<HeadStatus> {
  const { stdout } = await repo.git(['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=no'], {
    readOnly: true,
    background: true,
    label: 'Branch status',
  });
  const { branch } = parseStatus(stdout);
  const name = branch.head && branch.head !== '(detached)' ? branch.head : undefined;
  const sha = branch.oid && branch.oid !== '(initial)' ? branch.oid : undefined;
  return {
    branch: name,
    sha,
    upstream: branch.upstream,
    ahead: branch.ahead ?? 0,
    behind: branch.behind ?? 0,
  };
}

/** Whether the working tree has untracked files (that are not ignored). */
export async function hasUntrackedFiles(repo: Repository): Promise<boolean> {
  const { stdout } = await repo.git(['status', '--porcelain=v2', '-z', '--untracked-files=normal'], {
    readOnly: true,
    background: true,
    label: 'Untracked files',
  });
  return parseStatus(stdout).entries.some((entry) => entry.kind === 'untracked');
}
