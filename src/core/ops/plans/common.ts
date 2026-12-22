/*
 * Helpers the planners share: naming commits, reading the history, wording.
 */

import { isObjectId } from '../../../shared/oid';
import type { RefInfo, WorkingTreeSummary } from '../../../shared/models';
import type { OperationPlan } from '../../../shared/operations';
import type { ReplayOptions } from '../../../shared/rewrite';
import { revisions } from '../../git/args';
import { count, resolveCommit } from '../../git/queries';
import type { Repository } from '../../repo/repository';
import { readWorktrees } from '../../repo/worktrees';
import { fileName, plural, short } from '../../util/wording';
import { filesInWay, ignoredInWay, incomingPaths, isRegularFile } from '../ignored';
import { fingerprintPaths } from '../snapshot';
import type { PlanBuilder, PlanContext } from '../planner';

// The plans' shared vocabulary, from where it lives.
export { displayRev as revLabel } from '../../../shared/oid';
export { count, isAncestor, resolveCommit } from '../../git/queries';
export { describePaths, fileName, plural, short } from '../../util/wording';

export const dirtyCount = (tree: WorkingTreeSummary) => tree.staged + tree.unstaged + tree.conflicted;

/**
 * Commits reachable from `tip` that no other branch, tag or remote-tracking branch holds (nor
 * anything reachable from `keep`): after the operation they would only be in the reflog.
 * `excludeBranch` is the (short) branch that is about to move or disappear; `alsoRemote` a
 * remote branch (short name, and its commit) that disappears with it.
 */
export async function orphanedBy(
  repo: Repository,
  tip: string,
  excludeBranch: string | undefined,
  keep: string[],
  alsoRemote?: { readonly name: string; readonly tip: string },
): Promise<number> {
  return count(
    repo,
    orphanArgs(
      [tip, ...(alsoRemote ? [alsoRemote.tip] : [])],
      excludeBranch ? [excludeBranch] : [],
      keep,
      alsoRemote?.name,
    ),
  );
}

/**
 * What {@link orphanedBy} counts, for several branches that disappear together: the commits
 * reachable from any of `tips` that no branch but `excludeBranches` (short names) holds, nor a
 * tag, a remote-tracking branch or anything reachable from `keep`. A branch leaves commits
 * behind exactly when its tip is one of them.
 */
export async function orphanedCommits(
  repo: Repository,
  tips: readonly string[],
  excludeBranches: readonly string[],
  keep: readonly string[],
): Promise<string[]> {
  if (tips.length === 0) return [];
  const { stdout } = await repo.git(['rev-list', ...orphanArgs(tips, excludeBranches, keep)], {
    readOnly: true,
    background: true,
    label: 'Commits left behind',
  });
  return stdout.split('\n').filter(Boolean);
}

/** `git rev-list` arguments for the commits of `tips` that no other ref, nor `keep`, holds. */
function orphanArgs(
  tips: readonly string[],
  excludeBranches: readonly string[],
  keep: readonly string[],
  excludeRemote?: string,
): string[] {
  // --exclude matches the short name with --branches and --remotes (and the full name in some
  // versions); it applies to the next of them only.
  const exclude = (names: readonly string[], prefix: string) =>
    names.flatMap((name) => [`--exclude=${name}`, `--exclude=${prefix}${name}`]);
  return [
    '--not',
    ...exclude(excludeBranches, 'refs/heads/'),
    '--branches',
    '--tags',
    ...exclude(excludeRemote ? [excludeRemote] : [], 'refs/remotes/'),
    '--remotes',
    '--not',
    ...revisions(...tips, ...keep.map((k) => `^${k}`)),
  ];
}

/** `git merge-tree -X …` for a preference between the target (merged as "ours") and the branch. */
export function strategyFor(prefer: ReplayOptions['prefer']): 'ours' | 'theirs' | undefined {
  return prefer === 'target' ? 'ours' : prefer === 'branch' ? 'theirs' : undefined;
}

/**
 * The flags of a rebase's replay options, with what each does, and what to know first. `target`
 * and `branch` name the two sides.
 */
export function replayFlags(
  options: ReplayOptions,
  names: { readonly target: string; readonly branch: string },
): { readonly args: string[]; readonly flags: [string, string][]; readonly notices: string[] } {
  const args: string[] = [];
  const flags: [string, string][] = [];
  const notices: string[] = [];
  const strategy = strategyFor(options.prefer);
  if (strategy) {
    const kept = options.prefer === 'target' ? names.target : names.branch;
    args.push('-X', strategy);
    flags.push([
      `-X ${strategy}`,
      strategy === 'ours'
        ? `where a commit and ${names.target} changed the same lines, keep ${names.target}’s (in a rebase, “ours” is what is rebased onto)`
        : `where a commit and ${names.target} changed the same lines, keep the commit’s (in a rebase, “theirs” is the commit replayed)`,
    ]);
    notices.push(
      `Where a commit of ${names.branch} and ${names.target} changed the same lines, ${kept}’s are kept and the other side’s are dropped, without stopping to show it.`,
    );
  }
  if (options.dates === 'author') {
    args.push('--committer-date-is-author-date');
    flags.push(['--committer-date-is-author-date', 'give each commit its author date as its commit date']);
  } else if (options.dates === 'now') {
    args.push('--reset-author-date');
    flags.push(['--reset-author-date', 'give each commit the current time as its author date']);
  }
  if (options.signoff) {
    args.push('--signoff');
    flags.push(['--signoff', 'add a “Signed-off-by” line with your name to each commit']);
  }
  return { args, flags, notices };
}

/** The other local branches at one of `commits`: a rebase replaying those can move them along. */
export function otherBranchesAt(ctx: PlanContext, commits: ReadonlySet<string>): RefInfo[] {
  return ctx.refs.refs.filter((ref) => ref.kind === 'branch' && !ref.isHead && commits.has(ref.target));
}

/** What a rebase does with the merge commits among the commits it replays (git's own default). */
export function flattenedMerges(merges: number): string {
  return `${plural(merges, 'merge commit')} ${merges === 1 ? 'is' : 'are'} among the commits to replay. A rebase leaves merges out: the commits they brought in follow one another in a straight line, and what a merge itself changed (a conflict resolved there, say) is not replayed.`;
}

/**
 * Says that a rebase starting after `start` leaves older commits of the branch out, and how many
 * of them no other branch holds: those go with the rebase (Undo brings them back).
 */
export async function noteLeftOut(
  ctx: PlanContext,
  b: PlanBuilder,
  options: {
    readonly leftOut: number;
    /** The commit the rebase starts after, and how it is named. */
    readonly start: string;
    readonly label: string;
    /** The commit rebased onto. */
    readonly target: string;
    /** Why it starts there, when Lanefold picked the start. */
    readonly why?: string;
  },
): Promise<void> {
  const { leftOut } = options;
  if (leftOut === 0) return;
  const name = ctx.head.branch ?? 'HEAD';
  const lost = await orphanedBy(ctx.repo, options.start, ctx.head.branch, [options.target]);
  const text = `${options.why ? `${options.why} ` : ''}The rebase starts after ${options.label}: ${plural(leftOut, 'older commit')} of ${name} ${leftOut === 1 ? 'is' : 'are'} left out.`;
  if (lost === 0) {
    b.notice('info', text);
    return;
  }
  b.orphaned = lost;
  b.notice(
    'warning',
    `${text} ${lost === leftOut && lost === 1 ? 'It is' : lost === leftOut ? 'They are' : `${lost} of them are`} on no other branch or tag; Undo puts ${name} back.`,
  );
}

/** Files git would stop on: `git merge-tree --write-tree` (git ≥ 2.38), never touches the tree. */
export async function predictConflicts(
  ...args: Parameters<typeof predictMerge>
): Promise<OperationPlan['conflicts']> {
  return (await predictMerge(...args))?.conflicts;
}

/** Keep Git's clean result tree for operations that also need to verify what they will commit. */
export async function predictMerge(
  repo: Repository,
  ours: string,
  theirs: string,
  mergeBase?: string,
  /** The side whose lines are kept where both changed the same ones (`-X`): no conflict there. */
  strategy?: 'ours' | 'theirs',
  /** The two have no commit in common, and are merged all the same. */
  unrelated = false,
): Promise<{ conflicts: NonNullable<OperationPlan['conflicts']>; tree?: string } | undefined> {
  const features = repo.runner.features;
  if (!features.mergeTreeWriteTree || (mergeBase && !features.mergeTreeMergeBase)) return undefined;
  if (strategy && !features.mergeTreeStrategyOption) return undefined;
  // (An option `merge-tree` has had for about as long as `--write-tree`: asked for only from the
  // next version Lanefold tells apart, where it is sure to be there.)
  if (unrelated && !features.mergeTreeMergeBase) return undefined;
  const args = ['merge-tree', '--write-tree', '--name-only', '--no-messages'];
  if (mergeBase) args.push(`--merge-base=${mergeBase}`);
  if (strategy) args.push('-X', strategy);
  if (unrelated) args.push('--allow-unrelated-histories');
  const result = await repo.git([...args, ...revisions(ours, theirs)], {
    readOnly: true,
    background: true,
    label: 'Predict conflicts',
    okExitCodes: [0, 1, 128],
  });
  if (result.exitCode === 0) {
    const tree = result.stdout.split('\n', 1)[0]?.trim();
    return { conflicts: { predicted: false, files: [] }, tree: isObjectId(tree) ? tree : undefined };
  }
  if (result.exitCode !== 1) return undefined;
  const files = result.stdout.split('\n').slice(1).filter(Boolean);
  return { conflicts: { predicted: true, files } };
}

export function findRef(ctx: PlanContext, name: string, kind?: RefInfo['kind']): RefInfo | undefined {
  return ctx.refs.refs.find((ref) => ref.short === name && (!kind || ref.kind === kind));
}

/** A commit's subject (the first line of its message), if it has one. */
export async function subjectOf(repo: Repository, commit: string): Promise<string | undefined> {
  const result = await repo.git(['log', '-1', '--format=%s', ...revisions(commit)], {
    readOnly: true,
    background: true,
    label: 'Commit subject',
    okExitCodes: [0, 128],
  });
  return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
}

/** A subject as titles quote it: “Fix the parser”, shortened past 40 characters. */
export function quotedSubject(subject: string): string {
  return `“${subject.length > 40 ? `${subject.slice(0, 39)}…` : subject}”`;
}

/** How a title names a commit as a change: its subject in quotes (“Fix the parser”), else its short name. */
export async function commitTitle(repo: Repository, commit: string | undefined): Promise<string> {
  if (!commit) return '';
  const subject = await subjectOf(repo, commit);
  return subject ? quotedSubject(subject) : short(commit);
}

/**
 * How a title names a commit as a place: a branch there (else a tag, else a remote branch), else
 * its subject. `except`: a branch not to name it by (the one being moved).
 */
export async function commitName(
  ctx: PlanContext,
  commit: string | undefined,
  except?: string,
): Promise<string> {
  if (!commit) return '';
  const at = ctx.refs.refs.filter(
    (ref) => ref.target === commit && ref.short !== except && !ref.short.endsWith('/HEAD'),
  );
  const ref =
    at.find((candidate) => candidate.kind === 'branch') ??
    at.find((candidate) => candidate.kind === 'tag') ??
    at.find((candidate) => candidate.kind === 'remote');
  return ref ? ref.short : commitTitle(ctx.repo, commit);
}

/**
 * Blocks the plan when another worktree has `branch` checked out: git will not check it out
 * twice, move it or delete it under that worktree. `remedy` says what to do instead; opening
 * that worktree becomes the plan's way on. True when it blocked.
 */
export async function blockIfInWorktree(
  ctx: PlanContext,
  b: PlanBuilder,
  branch: string,
  action: 'checkout' | 'move' | 'delete',
): Promise<boolean> {
  const tree = (await readWorktrees(ctx.repo).catch(() => [])).find(
    (candidate) => !candidate.current && candidate.branch === branch,
  );
  if (!tree) return false;
  if (action === 'checkout') {
    if (tree.prunable) {
      b.block(`The worktree for ${branch} is missing.`, {
        detail: [tree.path, 'Reconnect the folder or choose “Forget this worktree” first.'],
        final: true,
      });
    } else {
      b.block(`${branch} is already checked out in another worktree.`, { detail: tree.path, final: true });
      b.worktree = tree.path;
    }
    return true;
  }
  if (tree.prunable) {
    b.block(
      `${branch} is checked out in a worktree whose folder is gone (${tree.path}). Reconnect it or choose “Forget this worktree” first.`,
      { final: true },
    );
  } else {
    const remedy =
      action === 'delete'
        ? 'Switch that worktree to another branch, or remove it, first.'
        : 'Move it there, with Reset.';
    b.block(`${branch} is checked out in another worktree, ${tree.path}. ${remedy}`, { final: true });
    b.worktree = tree.path;
  }
  return true;
}

/**
 * Sets uncommitted changes aside around the commands planned so far: stashed first, back after,
 * merged into the result (what was staged staged again). `back` explains that last step; with
 * `untracked`, new files are set aside too. Undo puts the files back exactly as they are now.
 */
export function carryAround(
  ctx: PlanContext,
  b: PlanBuilder,
  message: string,
  back: string,
  untracked: boolean,
): void {
  const staged = ctx.workingTree.staged > 0;
  const pop = staged ? ['stash', 'pop', '--index'] : ['stash', 'pop'];
  const planned = b.commands.splice(0, b.commands.length);
  b.command(
    ['stash', 'push', ...(untracked ? ['--include-untracked'] : []), '-m', message],
    'Set your uncommitted changes aside on the stash list.',
    untracked ? [['--include-untracked', 'new files too (some are in the way)']] : [],
  );
  // A step that fails without stopping changed nothing: the changes come straight back.
  for (const command of planned) b.commands.push({ ...command, onFailure: pop });
  b.command(
    pop,
    back,
    staged ? [['--index', 'what was staged stays staged']] : [],
    // Staged changes that cannot be restored as staged come back unstaged.
    staged ? { fallback: ['stash', 'pop'] } : {},
  );
  b.snapshot = true;
  b.exactUndo = true;
  b.carries = true;
}

/** Commits that would leave the branch and have already been pushed. */
export async function publishedCommits(
  ctx: PlanContext,
  removedFrom: string,
  /** Where the branch ends up (undefined: nothing of it stays, e.g. amending a root commit). */
  newTip: string | undefined,
  branchName = ctx.head.branch,
) {
  const branch = branchName ? findRef(ctx, branchName, 'branch') : undefined;
  const upstream = branch?.upstream ? findRef(ctx, branch.upstream, 'remote') : undefined;
  if (!upstream) return;
  const kept = newTip ? [`^${newTip}`] : [];
  const published = await count(ctx.repo, [...revisions(removedFrom, ...kept, `^${upstream.target}`)]).then(
    async (unpublished) => (await count(ctx.repo, revisions(removedFrom, ...kept))) - unpublished,
  );
  if (published > 0) return { published, upstream: upstream.short };
}

export async function warnIfPublished(
  ctx: PlanContext,
  b: PlanBuilder,
  removedFrom: string,
  newTip: string | undefined,
  branchName = ctx.head.branch,
): Promise<void> {
  const result = await publishedCommits(ctx, removedFrom, newTip, branchName);
  if (!result) return;
  const { published, upstream } = result;
  b.notice(
    'warning',
    `${published === 1 ? '1 commit that leaves' : `${published} commits that leave`} ${branchName} ${published === 1 ? 'is' : 'are'} already on ${upstream}. Publishing the result will need a force push (Lanefold uses --force-with-lease).`,
  );
}

export function describeDirty(tree: WorkingTreeSummary): string {
  const parts = [
    tree.conflicted ? `${tree.conflicted} conflicted` : '',
    tree.staged ? `${tree.staged} staged` : '',
    tree.unstaged ? `${tree.unstaged} modified` : '',
    tree.untracked ? `${tree.untracked} untracked` : '',
  ].filter(Boolean);
  return parts.join(', ');
}

export async function parentsOf(repo: Repository, commit: string): Promise<string[]> {
  const { stdout } = await repo.git(['rev-list', '--parents', '-n', '1', ...revisions(commit)], {
    readOnly: true,
    background: true,
  });
  return stdout.trim().split(' ').slice(1);
}

export async function resolveAll(
  ctx: PlanContext,
  b: PlanBuilder,
  revs: readonly string[],
): Promise<string[]> {
  const commits: string[] = [];
  for (const rev of revs) {
    const commit = await resolveCommit(ctx.repo, rev);
    if (commit) commits.push(commit);
    else b.block(`${rev} is not a commit.`, { final: true });
  }
  if (commits.length === 0) b.block('No commits selected.', { final: true });
  return commits;
}

/** Orders commits oldest first (by ancestry; unrelated ones keep their given order). */
export async function oldestFirst(repo: Repository, commits: string[]): Promise<string[]> {
  if (commits.length < 2) return commits;
  const { stdout } = await repo.git(
    ['rev-list', '--topo-order', '--reverse', '--no-walk=sorted', ...revisions(...commits)],
    {
      readOnly: true,
      background: true,
    },
  );
  const order = stdout.split('\n').filter(Boolean);
  return order.length === commits.length ? order : commits;
}

/** "forecast.ts", or "3 files". */
export function filesLabel(paths: readonly string[]): string {
  return paths.length === 1 ? fileName(paths[0]!) : plural(paths.length, 'file');
}

/**
 * Only the ignored copies reviewed here may be included in the safety snapshot.
 * Recheck even an empty list: an ignored file can appear without moving a ref.
 */
export async function reviewIgnored(
  ctx: PlanContext,
  b: PlanBuilder,
  incoming: () => readonly string[] | Promise<readonly string[]>,
  includeUntracked = false,
): Promise<string[]> {
  const repo = ctx.repo;
  const paths = await incoming();
  const ignored = await ignoredInWay(repo, paths);
  // A file/folder swap or a link cannot be promised a lossless path restore.
  const targets = new Set(paths);
  const unsafe = ignored.find((path) => !targets.has(path) || !isRegularFile(repo, path));
  if (unsafe) {
    b.block(`Move the ignored path ${unsafe} to a safe place first. Undo cannot safely restore it.`);
    return [];
  }
  const reviewed = await fingerprintPaths(repo, ignored);
  const unreadable = ignored.find((path) => !reviewed[path]);
  if (unreadable) {
    b.block(`Cannot read the ignored file ${unreadable}. Move it to a safe place first.`);
    return [];
  }
  // Hard reset also overwrites ordinary untracked files. Only ignored paths
  // need special snapshot handling, but both sets belong in the review.
  const untracked = includeUntracked ? await filesInWay(repo, paths, 'untracked') : undefined;
  if (untracked) b.resetFiles = [...ignored, ...untracked].sort();
  b.recheck = async () => {
    const latest = await incoming();
    const now = await ignoredInWay(repo, latest);
    const present = new Set(now);
    const changed =
      now.find((path) => !Object.hasOwn(reviewed, path) || !isRegularFile(repo, path)) ??
      ignored.find((path) => !present.has(path));
    if (changed) return `The ignored files in the way changed (${changed}). Review the operation again.`;
    if (untracked) {
      const current = new Set(await filesInWay(repo, latest, 'untracked'));
      if (current.size !== untracked.length || untracked.some((path) => !current.has(path)))
        return 'The untracked files in the way changed. Review the operation again.';
    }
    const prints = await fingerprintPaths(repo, now);
    const edited = ignored.find((path) => reviewed[path] !== prints[path]);
    return edited ? `The ignored file ${edited} changed. Review the operation again.` : undefined;
  };
  if (ignored.length) b.snapshotIgnored = ignored;
  return ignored;
}

export async function protectIgnored(
  ctx: PlanContext,
  b: PlanBuilder,
  to: string,
  resetMode?: 'keep' | 'hard',
) {
  const ignored = await reviewIgnored(ctx, b, () => incomingPaths(ctx.repo, to), resetMode === 'hard');
  if (ignored.length === 0) return;
  b.risk('Replaces ignored files');
  b.snapshot = true;
  // A full snapshot (hard reset) restores everything; otherwise only these files come back.
  if (resetMode === 'hard') return;
  b.restorePaths = ignored;
  if (resetMode) {
    b.notice(
      'warning',
      ignored.length === 1
        ? `Git replaces the ignored file ${ignored[0]} with the version at the target.`
        : `Git replaces ${ignored.length} ignored files tracked at the target.`,
    );
    return;
  }
  b.notice(
    'warning',
    `${ignored.length === 1 ? ignored[0] : plural(ignored.length, 'ignored file')} ${ignored.length === 1 ? 'is ignored here but tracked there, so git replaces it' : 'are tracked there, so git replaces them'}. Lanefold saves ${ignored.length === 1 ? 'it' : 'them'} first, so Undo brings ${ignored.length === 1 ? 'it' : 'them'} back.`,
  );
}
