/*
 * Plans for checking out, creating, renaming, moving and deleting branches and tags, and reset.
 */

import { isDeepStrictEqual } from 'node:util';
import type { RefInfo } from '../../../shared/models';
import { displayRev, isObjectId } from '../../../shared/oid';
import type { Operation, WaitingChanges } from '../../../shared/operations';
import { filePaths, revisions, validateRefName } from '../../git/args';
import { readBranchSettings, readSettingsOfBranches } from '../../repo/branchSettings';
import { readConfiguredRemotes, remoteBranchFor } from '../../repo/remotes';
import type { Repository } from '../../repo/repository';
import { readStashList, readStashPaths } from '../../repo/stash';
import { readWorktrees } from '../../repo/worktrees';
import { summarizePaths } from '../../util/wording';
import { regularBlobs } from '../checkoutReview';
import { filesInWay, ignoredInWay, isRegularFile } from '../ignored';
import type { PlanBuilder, PlanContext } from '../planner';
import { commitOfChanges } from '../snapshot';
import {
  blockIfInWorktree,
  carryAround,
  commitName,
  commitTitle,
  count,
  describeDirty,
  describePaths,
  dirtyCount,
  findRef,
  isAncestor,
  orphanedBy,
  orphanedCommits,
  plural,
  predictConflicts,
  protectIgnored,
  publishedCommits,
  quotedSubject,
  resolveCommit,
  short,
  subjectOf,
  warnIfPublished,
} from './common';
import { listOf } from './remotes';
import { deleteOnRemote, remoteBranchTarget, remoteDeleteNotices, type RemoteBranchTarget } from './sync';

/** Why a branch or tag name will not do, for the form field it was typed in. */
export function nameProblem(name: string, what: string): string | undefined {
  if (name === '') return `Enter a name for the ${what}.`;
  const error = validateRefName(name);
  return error && `${error}.`;
}

/**
 * Uncommitted changes a switch from HEAD to `target` would overwrite, so git refuses it: tracked
 * files changed here that also differ there, and untracked files the target has.
 */
export async function changesInTheWay(ctx: PlanContext, target: string): Promise<string[]> {
  return (await switchOverlaps(ctx, target)).files;
}

async function switchOverlaps(ctx: PlanContext, target: string, fresh = false) {
  const tree = ctx.workingTree;
  if (!ctx.head.sha || target === ctx.head.sha || (!fresh && tree.files === 0))
    return { files: [], tracked: [], untracked: [] };
  const options = { readOnly: true, background: true, label: 'Changes in the way' } as const;
  const [changed, differing] = await Promise.all([
    ctx.repo.git(['diff', '--name-only', '-z', '--no-renames', 'HEAD'], options),
    ctx.repo.git(['diff', '--name-only', '-z', '--no-renames', ...revisions(ctx.head.sha, target)], options),
  ]);
  const paths = (text: string) => text.split('\0').filter(Boolean);
  const differs = new Set(paths(differing.stdout));
  const tracked = paths(changed.stdout).filter((path) => differs.has(path));
  const other = fresh || tree.untracked > 0 ? await filesInWay(ctx.repo, [...differs], 'untracked') : [];
  return { files: [...tracked, ...other], tracked, untracked: other };
}

async function ignoredSwitchPaths(ctx: PlanContext, target: string): Promise<string[]> {
  const from = ctx.head.sha;
  if (from === target) return [];
  const options = { readOnly: true, background: true } as const;
  const { stdout } = await ctx.repo.git(
    from
      ? [
          'diff-tree',
          '-r',
          '-z',
          '--name-only',
          '--no-renames',
          '--diff-filter=A',
          ...revisions(from, target),
        ]
      : ['ls-tree', '-r', '-z', '--name-only', ...revisions(target)],
    options,
  );
  return ignoredInWay(ctx.repo, stdout.split('\0'));
}

/**
 * Review the actual destination and let Git guard against files appearing after review.
 * False when ignored files are in the way.
 */
async function planSwitch(
  ctx: PlanContext,
  b: PlanBuilder,
  target: string | undefined,
  args: string[],
  explanation: string,
  flags: [string, string][] = [],
  creating = false,
): Promise<boolean> {
  b.command(['switch', '--no-overwrite-ignore', ...args], explanation, [
    ...flags,
    ['--no-overwrite-ignore', 'stop if switching would overwrite ignored files'],
  ]);
  if (!target) return true;
  const ignored = await ignoredSwitchPaths(ctx, target);
  if (!ignored.length) {
    b.recheck = async () => {
      const [path] = await ignoredSwitchPaths(ctx, target);
      return path
        ? `Switching would overwrite the ignored file ${path}. Review the switch again.`
        : undefined;
    };
    return true;
  }
  const single = ignored.length === 1;
  const summary = summarizePaths(ignored);
  const what = single ? `the ignored file ${ignored[0]}` : plural(ignored.length, 'ignored file');
  const next = creating
    ? 'Uncheck “Switch to the new branch” to create it without switching.'
    : `Move ${single ? 'this file' : 'these files'} to a safe place before switching.`;
  // Ignored files must be moved first. The next review can then offer Carry for
  // edits to tracked files, without implying the ignored copies will be stashed.
  let followUp = '';
  if (!creating && dirtyCount(ctx.workingTree) > 0) {
    const { tracked } = await switchOverlaps(ctx, target);
    if (tracked.length)
      followUp = ` Review your edits to ${describePaths(tracked)} once the ignored ${single ? 'file is' : 'files are'} safe.`;
  }
  b.block(`Switching would overwrite ${what}.`, {
    detail: `${single ? '' : summary.text + '. '}${next}${followUp}`,
    paths: summary.paths,
  });
  return false;
}

/** Says that the uncommitted changes, none of them in the way, are there after the switch too. */
function changesComeAlong(ctx: PlanContext, b: PlanBuilder): void {
  const { files, conflicted } = ctx.workingTree;
  if (files > 0 && !conflicted) b.notice('info', `Your changes to ${plural(files, 'file')} come with you.`);
}

/** Files that would conflict if the uncommitted changes to `paths` came along to `target`. */
async function foretellConflicts(
  ctx: PlanContext,
  target: string,
  paths: readonly string[],
): Promise<readonly string[] | undefined> {
  const head = ctx.head.sha;
  if (paths.length === 0) return [];
  if (!head || !ctx.repo.runner.features.mergeTreeMergeBase) return undefined;
  try {
    const changes = await commitOfChanges(ctx.repo, head, paths);
    return (await predictConflicts(ctx.repo, target, changes, head))?.files;
  } catch {
    // A file that cannot be read, say: it is not known then, and the switch itself will tell.
    return undefined;
  }
}

/** How a stash is called that holds changes left on a branch (the list says which one). */
const LEFT = 'lanefold: left when switching to ';

/** The changes last left on this branch, if they are still on the stash list. */
export async function changesLeftOn(repo: Repository, branch: string): Promise<WaitingChanges | undefined> {
  const stash = (await readStashList(repo)).find(
    (entry) => entry.branch === branch && entry.message.startsWith(LEFT),
  );
  if (!stash) return undefined;
  const { changed, untracked } = await readStashPaths(repo, stash, true);
  return { stash: stash.sha, files: changed.length + untracked.length };
}

/**
 * Wraps the switch planned so far: when uncommitted changes are in its way, asks whether to take
 * them along or to leave them behind (unless they all fit), and does it. Taken along, they are
 * stashed before the switch and restored after it; left behind, they stay on the stash list.
 */
async function carryChanges(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'checkout' | 'createBranch' }>,
  b: PlanBuilder,
  target: string,
  branch?: string,
): Promise<void> {
  // (A new branch still without a name is blocked too, but asks for it beside this.)
  if (b.impossible || (b.blocked && op.kind === 'checkout')) return;
  const { files: inTheWay, tracked, untracked } = await switchOverlaps(ctx, target);
  if (inTheWay.length === 0) {
    if (branch) changesComeAlong(ctx, b);
    return;
  }
  // Git switches nowhere while a merge is not resolved.
  if (ctx.workingTree.conflicted > 0) {
    b.block('Resolve the conflicts first.');
    return;
  }
  const where = branch ?? short(target);
  const from = ctx.head.branch ?? short(ctx.head.sha);
  // An untracked file has no base for Git to merge. Keep it separate from the
  // tracked stash, whose pop must never try to replace a newly tracked file.
  const [conflicts, blobs] = await Promise.all([
    foretellConflicts(ctx, target, tracked),
    untracked.length > 0 ? regularBlobs(ctx.repo, target, untracked) : undefined,
  ]);
  const stuck = untracked.filter((path) => !blobs?.has(path) || !isRegularFile(ctx.repo, path));
  const fits = conflicts?.length === 0 && untracked.length === 0;
  const way = op.leave ? 'leave' : op.carry || fits ? 'take' : undefined;
  b.yourChanges = {
    from,
    onBranch: !!ctx.head.branch,
    total: Math.max(ctx.workingTree.files, inTheWay.length),
    conflicts,
    compare: untracked,
    stuck,
    way,
  };
  b.carryOver = untracked.length ? { files: inTheWay, untracked } : { files: inTheWay };
  // The switch is what this is about, whatever goes around it.
  b.summary = b.commands[0]?.explanation;
  if (!way) {
    // Not refused: the review asks what to do with them, and runs nothing until it is told.
    b.blocked = true;
    return;
  }
  if (way === 'leave') {
    const planned = b.commands.splice(0, b.commands.length);
    b.command(
      ['stash', 'push', '--include-untracked', '-m', `${LEFT}${where}`],
      `Leave your changes on ${from}: they go on the stash list.`,
      [['--include-untracked', 'new files too']],
    );
    // A switch that fails changed nothing: the changes come straight back.
    for (const command of planned) b.commands.push({ ...command, onFailure: ['stash', 'pop', '--index'] });
    b.snapshot = true;
    b.exactUndo = true;
    b.carries = true;
    b.stash = { creates: true };
    b.doneMessage = `Your changes to ${plural(b.yourChanges.total, 'file')} stay on ${from}, in a stash.`;
    return;
  }
  if (stuck.length > 0) {
    b.block(
      `Move ${describePaths(untracked)} to a safe place before switching. Only regular files can be compared after checkout.`,
    );
    return;
  }
  const checkIgnored = b.recheck;
  b.recheck = async () => {
    const ignored = await checkIgnored?.();
    if (ignored) return ignored;
    const current = await switchOverlaps(ctx, target, true);
    if (
      !isDeepStrictEqual(current.files, inTheWay) ||
      !isDeepStrictEqual(current.untracked, untracked) ||
      untracked.some((path) => !isRegularFile(ctx.repo, path))
    )
      return 'The files in the way changed. Review the checkout again.';
    return undefined;
  };
  if (tracked.length) {
    carryAround(
      ctx,
      b,
      `lanefold: carried to ${where}`,
      `Bring them back on ${where}, merged into its versions of ${describePaths(tracked)}.`,
      false,
    );
  }
  if (untracked.length) {
    const single = untracked.length === 1;
    b.notice(
      'warning',
      `${where} already tracks ${single ? untracked[0] : `${untracked.length} of your untracked files`}.`,
      single
        ? 'Your copy will be saved in a stash. Compare it with the destination after switching.'
        : `${describePaths(untracked)}. Your copies will be saved in a stash for comparison after switching.`,
    );
    b.compareTarget = target;
    b.snapshot = true;
    b.exactUndo = true;
    b.command(
      [
        'stash',
        'push',
        '--include-untracked',
        '-m',
        `lanefold: saved copies before switching to ${where}`,
        ...filePaths(...untracked),
      ],
      'Keep the overlapping untracked files in a separate stash for comparison.',
    );
    b.commands.unshift(b.commands.pop()!);
  }
  if (tracked.length)
    b.notice(
      'info',
      untracked.length
        ? `Git will reapply your edits to ${describePaths(tracked)}. Resolve any conflicts before comparing the saved files, or use Undo.`
        : fits
          ? 'Git will stash your changes, switch and reapply them.'
          : 'Git will stash your changes, switch and reapply them. If edits conflict, the stash stays available. Resolve the conflicts or use Undo.',
    );
}

export async function planCheckout(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'checkout' }>,
  b: PlanBuilder,
) {
  const local = op.detach ? undefined : findRef(ctx, op.target, 'branch');
  const remote = op.detach || local ? undefined : findRef(ctx, op.target, 'remote');
  if (local) {
    if (local.isHead) b.block(`${local.short} is already checked out.`, { final: true });
    // Checked out in another worktree: that is where to work on it (its files are there).
    const elsewhere = !local.isHead && (await blockIfInWorktree(ctx, b, local.short, 'checkout'));
    await planSwitch(
      ctx,
      b,
      local.target,
      ['--end-of-options', local.short],
      `Switch to the branch ${local.short}.`,
    );
    b.changes.push({ ref: 'HEAD', from: ctx.head.branch ?? short(ctx.head.sha), to: local.short });
    if (!local.isHead && !elsewhere) await carryChanges(ctx, op, b, local.target, local.short);
    return `Check out ${local.short}`;
  }
  if (remote) {
    const name = op.trackAs ?? remote.short.slice(remote.short.indexOf('/') + 1);
    const nameError = validateRefName(name);
    if (nameError) b.block(nameError);
    const existing = findRef(ctx, name, 'branch');
    if (existing) {
      const elsewhere = !existing.isHead && (await blockIfInWorktree(ctx, b, name, 'checkout'));
      await planSwitch(
        ctx,
        b,
        existing.target,
        ['--end-of-options', name],
        `Switch to the local branch ${name}.`,
      );
      if (!existing.isHead && !elsewhere) await carryChanges(ctx, op, b, existing.target, name);
      b.notice(
        'info',
        existing.target === remote.target
          ? `${name} already exists and matches ${remote.short}.`
          : `${name} already exists (at ${short(existing.target)}); ${remote.short} is at ${short(remote.target)}. Pull to update it.`,
      );
    } else {
      // git takes no upstream that the fetch settings leave out: it would refuse the switch.
      const tracks = !!remoteBranchFor(remote.name, await readConfiguredRemotes(ctx.repo));
      await planSwitch(
        ctx,
        b,
        remote.target,
        ['-c', name, tracks ? '--track' : '--no-track', remote.name],
        `Create the branch ${name} from ${remote.short} and switch to it.`,
        [
          ['-c', 'create a new branch'],
          tracks
            ? ['--track', `set ${remote.short} as its upstream, so pull and push know where to go`]
            : ['--no-track', 'set no upstream: git takes none that is not fetched'],
        ],
      );
      if (!tracks)
        b.notice(
          'info',
          `Fetches leave ${remote.short} out, so ${name} gets no upstream to pull from. Choose what to fetch to change that.`,
        );
      b.changes.push({ ref: `refs/heads/${name}`, to: remote.target });
      await carryChanges(ctx, op, b, remote.target, name);
    }
    b.changes.push({ ref: 'HEAD', from: ctx.head.branch ?? short(ctx.head.sha), to: name });
    return `Check out ${remote.short}`;
  }
  const commit = await resolveCommit(ctx.repo, op.target);
  if (!commit) {
    b.block(`${op.target} is not a commit.`, { final: true });
    return `Check out ${op.target}`;
  }
  await planSwitch(ctx, b, commit, ['--detach', commit], `Check out the commit ${short(commit)} itself.`, [
    ['--detach', 'no branch: HEAD points at the commit directly (“detached HEAD”)'],
  ]);
  if (commit !== ctx.head.sha) await carryChanges(ctx, op, b, commit);
  b.notice('info', 'You won’t be on a branch. Create a branch to keep any new commits you make here.');
  if (!b.blocked && !b.carryOver) changesComeAlong(ctx, b);
  b.changes.push({ ref: 'HEAD', from: ctx.head.branch ?? short(ctx.head.sha), to: short(commit) });
  // A tag (or another name) is named as given; a commit by its subject.
  return `Check out ${isObjectId(op.target) ? await commitTitle(ctx.repo, commit) : displayRev(op.target)}`;
}

/** Where a new branch starts, as it was asked for: a branch or tag by its name, else the commit. */
async function startOf(ctx: PlanContext, at: string, commit: string | undefined): Promise<string> {
  const name = at === 'HEAD' ? ctx.head.branch : findRef(ctx, at)?.short;
  if (name || !commit) return name ?? at;
  const subject = await subjectOf(ctx.repo, commit);
  return subject ? `${short(commit)} ${quotedSubject(subject)}` : short(commit);
}

export async function planCreateBranch(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'createBranch' }>,
  b: PlanBuilder,
) {
  // A folder to make it in ("feature/"): the rest of the name is still to come.
  const folder = op.name.endsWith('/');
  const problem = folder ? `Enter the rest of the name, after ${op.name}` : nameProblem(op.name, 'branch');
  if (problem) b.block(problem, { field: 'name', missing: folder || op.name === '' });
  else if (ctx.state.refs[`refs/heads/${op.name}`])
    b.block(`A branch named ${op.name} already exists.`, { field: 'name' });
  const commit = await resolveCommit(ctx.repo, op.at);
  if (!commit) b.block(`${op.at} is not a commit.`, { final: true });
  // Until a name is typed, the sheet says what will happen without one.
  const named = !folder && op.name !== '';
  const from = await startOf(ctx, op.at, commit);
  if (op.checkout) {
    const clear = await planSwitch(
      ctx,
      b,
      commit,
      ['-c', op.name, commit ?? op.at],
      `Create ${named ? op.name : 'the branch'} from ${from} and switch to it.`,
      [['-c', 'create the branch before switching']],
      true,
    );
    if (named) b.changes.push({ ref: 'HEAD', from: ctx.head.branch ?? short(ctx.head.sha), to: op.name });
    if (clear && commit) await carryChanges(ctx, op, b, commit, named ? op.name : 'the new branch');
  } else {
    b.command(
      ['branch', op.name, commit ?? op.at],
      `Create the branch ${named ? `${op.name} ` : ''}from ${from}.`,
    );
  }
  if (named) b.changes.push({ ref: `refs/heads/${op.name}`, to: commit });
  return named ? `Create branch ${op.name}` : 'Create a branch';
}

export async function planDeleteBranch(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'deleteBranch' }>,
  b: PlanBuilder,
) {
  const ref = `refs/heads/${op.name}`;
  const tip = ctx.state.refs[ref];
  if (!tip) {
    b.block(`There is no branch named ${op.name}.`, { final: true });
    return `Delete branch ${op.name}`;
  }
  const current = ctx.head.branch === op.name;
  if (current) b.block(`${op.name} is checked out. Switch to another branch first.`, { final: true });
  const elsewhere = !current && (await blockIfInWorktree(ctx, b, op.name, 'delete'));
  const branchInfo = findRef(ctx, op.name, 'branch');
  // Its upstream, unless the remote deleted it already, if that is a branch there: the sheet
  // offers to delete it there too.
  const live =
    branchInfo?.upstream && !branchInfo.gone ? findRef(ctx, branchInfo.upstream, 'remote') : undefined;
  const upstream = live && (await remoteBranchTarget(ctx, live.short));
  b.remoteBranch = upstream?.tracking.short;
  b.upstreamRemote = upstream?.remote;
  // Not for good: unticked, the branch is deleted here.
  if (op.remote && !upstream)
    b.block(
      branchInfo?.gone
        ? branchInfo.unfetched
          ? `${branchInfo.upstream} is not fetched here, so Lanefold cannot tell what deleting it would lose.`
          : `${branchInfo.upstream} is gone from the remote already.`
        : live
          ? `${live.short} is not a branch Lanefold can delete from its remote.`
          : `${op.name} has no upstream on a remote to delete.`,
    );
  const target = op.remote ? upstream : undefined;
  // git deletes the branch's settings with it (its upstream): Undo puts them back.
  const settings = await readBranchSettings(ctx.repo, op.name);
  if (settings.length > 0) b.branchSettings = { [op.name]: settings };
  const keep = ctx.head.sha && !current ? [ctx.head.sha] : [];
  const orphaned = await orphanedBy(
    ctx.repo,
    tip,
    op.name,
    keep,
    target && { name: target.tracking.short, tip: target.tracking.target },
  );
  // git's rule for -d: merged into the branch's upstream if it has one, else into HEAD.
  const upstreamTip = branchInfo?.upstream ? findRef(ctx, branchInfo.upstream, 'remote')?.target : undefined;
  const mergedInto = upstreamTip ?? ctx.head.sha;
  const merged = mergedInto ? await isAncestor(ctx.repo, tip, mergedInto) : false;
  if (merged) {
    b.command(
      ['branch', '-d', '--end-of-options', op.name],
      upstreamTip
        ? `Delete ${op.name}; its commits are all in ${branchInfo!.upstream}.`
        : `Delete ${op.name}; its commits are all in the current branch.`,
      [['-d', 'delete only if fully merged (git refuses otherwise)']],
    );
  } else {
    b.command(['branch', '-D', '--end-of-options', op.name], `Delete ${op.name}.`, [
      [
        '-D',
        orphaned > 0
          ? 'delete even though some commits are on no other branch'
          : 'delete even though it is not merged into the current branch (its commits are kept by other branches)',
      ],
    ]);
  }
  if (orphaned > 0) {
    b.risk('Leaves commits behind');
    b.orphaned = orphaned;
    if (elsewhere) {
      const names = target ? `${op.name} and ${target.tracking.short}` : op.name;
      b.notice(
        'danger',
        `Deleting ${names} would leave ${plural(orphaned, 'commit')} off all branches.`,
        target ? `Undo restores only the local branch ${op.name}.` : 'Undo restores the branch.',
      );
    } else {
      const are = orphaned === 1 ? ' is' : 's are';
      b.notice(
        'danger',
        target
          ? `${orphaned} commit${are} only on ${op.name} and ${target.tracking.short}, and will no longer be on any branch.`
          : `${orphaned} commit${are} only on ${op.name} and will no longer be on any branch.`,
        target
          ? `Undo brings ${op.name} back, but not ${target.tracking.short}.`
          : 'Undo brings the branch back.',
      );
    }
  }
  b.changes.push({ ref, from: tip });
  if (target) {
    deleteOnRemote(b, target, {
      doneFirst: `${op.name} is deleted here (Undo brings it back), but ${target.tracking.short} is not`,
    });
    await remoteDeleteNotices(ctx, b, target, 0, op.name);
  } else if (live) b.notice('info', `The remote branch ${live.short} is not deleted.`);
  return target ? `Delete branch ${op.name} and ${target.tracking.short}` : `Delete branch ${op.name}`;
}

/** A branch a plan deletes, with its upstream as last fetched (none when that is gone). */
interface DeletedBranch {
  readonly name: string;
  readonly tip: string;
  readonly upstream?: RefInfo;
}

/**
 * The branches `git branch -d` deletes: merged into their upstream if they have one, else into
 * HEAD (git's rule). One `for-each-ref --merged` per commit they are checked against.
 */
async function fullyMerged(ctx: PlanContext, branches: readonly DeletedBranch[]): Promise<Set<string>> {
  const against = new Map<string, string[]>();
  for (const branch of branches) {
    const commit = branch.upstream?.target ?? ctx.head.sha;
    if (commit) against.set(commit, [...(against.get(commit) ?? []), branch.name]);
  }
  const merged = new Set<string>();
  for (const [commit, names] of against) {
    const { stdout } = await ctx.repo.git(
      ['for-each-ref', `--merged=${commit}`, '--format=%(refname)', 'refs/heads/'],
      { readOnly: true, background: true, label: 'Merged branches' },
    );
    const listed = new Set(stdout.split('\n'));
    for (const name of names) if (listed.has(`refs/heads/${name}`)) merged.add(name);
  }
  return merged;
}

export async function planDeleteBranches(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'deleteBranches' }>,
  b: PlanBuilder,
) {
  const names = [...new Set(op.names)];
  // Git deletes no branch that is checked out, here or in another worktree: those stay.
  const worktrees = await readWorktrees(ctx.repo).catch(() => []);
  const missing = names.filter((name) => !ctx.state.refs[`refs/heads/${name}`]);
  const staying: string[] = [];
  if (missing.length > 0)
    staying.push(
      missing.length === 1
        ? `There is no branch named ${missing[0]}.`
        : `There are no branches named ${listOf(missing)}.`,
    );
  const branches: DeletedBranch[] = [];
  for (const name of names) {
    const tip = ctx.state.refs[`refs/heads/${name}`];
    if (!tip) continue;
    const tree = worktrees.find((candidate) => !candidate.current && candidate.branch === name);
    if (name === ctx.head.branch)
      staying.push(`${name} is checked out, so it stays: switch to another branch to delete it.`);
    else if (tree?.prunable)
      staying.push(
        `${name} is checked out in a worktree whose folder is gone (${tree.path}), so it stays. Reconnect it or choose “Forget this worktree” first.`,
      );
    else if (tree) staying.push(`${name} is checked out in another worktree, ${tree.path}, so it stays.`);
    else {
      const upstream = findRef(ctx, name, 'branch')?.upstream;
      branches.push({ name, tip, upstream: upstream ? findRef(ctx, upstream, 'remote') : undefined });
    }
  }
  if (branches.length === 0) {
    if (names.length === 0) b.block('There are no branches to delete.', { final: true });
    for (const reason of staying) b.block(reason, { final: true });
    return 'Delete branches';
  }
  for (const reason of staying) b.notice('info', reason);
  const deleted = branches.map((branch) => branch.name);
  const merged = await fullyMerged(ctx, branches);
  // HEAD keeps its commits (the branch checked out stays).
  const left = new Set(
    await orphanedCommits(
      ctx.repo,
      branches.map((branch) => branch.tip),
      deleted,
      ctx.head.sha ? [ctx.head.sha] : [],
    ),
  );
  const leaving = branches.filter((branch) => left.has(branch.tip)).map((branch) => branch.name);
  const safe = branches.filter((branch) => merged.has(branch.name));
  if (safe.length > 0) {
    const intoUpstream = safe.filter((branch) => branch.upstream);
    const where =
      safe.length === 1
        ? (safe[0]!.upstream?.short ?? 'the current branch')
        : intoUpstream.length === 0
          ? 'the current branch'
          : intoUpstream.length === safe.length
            ? 'their upstreams'
            : 'their upstreams or the current branch';
    b.command(
      ['branch', '-d', '--end-of-options', ...safe.map((branch) => branch.name)],
      `Delete ${listOf(safe.map((branch) => branch.name))}; ${safe.length === 1 ? 'its' : 'their'} commits are all in ${where}.`,
      [['-d', 'delete only if fully merged (git refuses otherwise)']],
    );
  }
  const forced = branches.filter((branch) => !merged.has(branch.name)).map((branch) => branch.name);
  if (forced.length > 0) {
    const one = forced.length === 1;
    b.command(['branch', '-D', '--end-of-options', ...forced], `Delete ${listOf(forced)}.`, [
      [
        '-D',
        leaving.length > 0
          ? `delete even though some${one ? '' : ' of their'} commits are on no other branch`
          : one
            ? 'delete even though it is not merged into the current branch (its commits are kept by other branches)'
            : 'delete even though they are not merged into the current branch (their commits are kept by other branches)',
      ],
    ]);
  }
  if (left.size > 0) {
    b.risk('Leaves commits behind');
    b.orphaned = left.size;
    b.notice(
      'danger',
      `${plural(left.size, 'commit')} of ${listOf(leaving)} ${left.size === 1 ? 'is' : 'are'} on no other branch and will no longer be on any branch.`,
      `Undo brings ${deleted.length === 1 ? 'the branch' : 'the branches'} back.`,
    );
  }
  const remoteBranches = branches.flatMap((branch) => (branch.upstream ? [branch.upstream.short] : []));
  if (remoteBranches.length > 0)
    b.notice(
      'info',
      remoteBranches.length === 1
        ? `The remote branch ${remoteBranches[0]} is not deleted.`
        : `The remote branches ${listOf(remoteBranches)} are not deleted.`,
    );
  // git deletes the branches' settings with them (their upstreams): Undo puts them back.
  const settings = await readSettingsOfBranches(ctx.repo, deleted);
  if (Object.keys(settings).length > 0) b.branchSettings = settings;
  for (const branch of branches) b.changes.push({ ref: `refs/heads/${branch.name}`, from: branch.tip });
  if (deleted.length === 1) b.action = 'Delete branch';
  // Past a few, where each was makes a long confirmation (git's output in the console has it).
  if (deleted.length > 3) b.doneMessage = `${listOf(deleted, 3)}.`;
  return deleted.length === 1
    ? `Delete branch ${deleted[0]}`
    : `Delete ${plural(deleted.length, 'branch', 'branches')}`;
}

export async function planSetUpstream(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'setUpstream' }>,
  b: PlanBuilder,
) {
  const title = op.upstream
    ? `Set the upstream of ${op.branch} to ${op.upstream}`
    : `Unset the upstream of ${op.branch}`;
  const branch = findRef(ctx, op.branch, 'branch');
  if (!branch) {
    b.block(`There is no branch named ${op.branch}.`, { final: true });
    return title;
  }
  const previous = branch.upstream;
  const settings = (back: string) =>
    `This changes ${op.branch}’s settings, not its history: Undo cannot take it back. ${back}`;
  if (op.upstream === undefined) {
    if (!previous) {
      b.block(`${op.branch} has no upstream.`, { final: true });
      return title;
    }
    b.command(
      ['branch', '--unset-upstream', '--end-of-options', op.branch],
      `Forget ${op.branch}’s upstream: pull and push no longer go to ${previous} by themselves.`,
      [['--unset-upstream', 'remove the setting of the branch to pull from and push to']],
    );
    b.notice('info', settings(`To go back, set its upstream to ${previous} again.`));
    b.doneMessage = `${op.branch} has no upstream now: pull needs one, and its next push sets one.`;
    return `Stop tracking ${previous}`;
  }
  const upstream = findRef(ctx, op.upstream, 'remote');
  if (!upstream) {
    b.block(`There is no remote branch named ${op.upstream}.`, { final: true });
    return title;
  }
  if (previous === op.upstream) {
    b.block(`${op.branch} already tracks ${op.upstream}.`, { final: true });
    return title;
  }
  // Git records the remote and its branch from the remote's fetch settings: one must store it.
  const stored = remoteBranchFor(upstream.name, await readConfiguredRemotes(ctx.repo));
  if (!stored?.ref.startsWith('refs/heads/')) {
    b.block(`${op.upstream} is not a branch of a remote of this repository.`, { final: true });
    return title;
  }
  // The full name: a local branch named “origin/x” would make the short one ambiguous.
  b.command(
    ['branch', `--set-upstream-to=${upstream.name}`, '--end-of-options', op.branch],
    `Make ${op.branch} track ${op.upstream}: pull brings in its new commits, and push sends ${op.branch}’s there.`,
    [['--set-upstream-to', 'the remote branch to pull from and push to']],
  );
  const [ahead, behind, related] = await Promise.all([
    count(ctx.repo, revisions(branch.target, `^${upstream.target}`)),
    count(ctx.repo, revisions(upstream.target, `^${branch.target}`)),
    ctx.repo
      .git(['merge-base', ...revisions(branch.target, upstream.target)], {
        readOnly: true,
        background: true,
        label: 'Common history',
        okExitCodes: [0, 1],
      })
      .then((result) => result.exitCode === 0),
  ]);
  const apart = [
    ahead > 0 ? `${plural(ahead, 'commit')} to push` : '',
    behind > 0 ? `${plural(behind, 'commit')} to pull` : '',
  ].filter(Boolean);
  if (!related)
    b.notice(
      'warning',
      `${op.branch} and ${op.upstream} have no commit in common: git refuses to pull unrelated histories.`,
    );
  else
    b.notice(
      'info',
      apart.length > 0
        ? `As of the last fetch, ${op.branch} has ${apart.join(' and ')}.`
        : `${op.branch} is at the same commit as ${op.upstream}.`,
    );
  b.notice(
    'info',
    settings(
      previous ? `To go back, set its upstream to ${previous} again.` : 'To go back, stop tracking it.',
    ),
  );
  b.doneMessage = `${op.branch} tracks ${op.upstream} now${apart.length > 0 && related ? `: ${apart.join(' and ')}` : ''}.`;
  return title;
}

/**
 * Plans renaming a branch's upstream on its remote too, once the branch is renamed here (`from`
 * to `to`, at `tip`): pushed there under the new name, which it tracks from then on, then
 * deleted there under the old one; each leased to the remote as last fetched. Blocked when the
 * new name is taken there, or when commits only the old one has there would go.
 */
async function renameOnRemote(
  ctx: PlanContext,
  b: PlanBuilder,
  target: RemoteBranchTarget,
  from: string,
  to: string,
  tip: string,
): Promise<void> {
  const { remote, tracking } = target;
  if (target.branch === to) {
    b.block(`${from} tracks ${tracking.short}, which has that name already: rename it here only.`);
    return;
  }
  if (findRef(ctx, `${remote}/${to}`, 'remote'))
    b.block(`${remote} has a branch named ${to} already.`, { field: 'to' });
  const [ahead, behind] = await Promise.all([
    count(ctx.repo, revisions(tip, `^${tracking.target}`)),
    count(ctx.repo, revisions(tracking.target, `^${tip}`)),
  ]);
  if (behind > 0)
    b.block(
      `${tracking.short} has ${plural(behind, 'commit')} that ${from} lacks, which renaming it on ${remote} would drop: pull first.`,
    );
  b.command(
    ['push', '--set-upstream', `--force-with-lease=refs/heads/${to}:`, remote, `refs/heads/${to}`],
    `Publish ${to} on ${remote}, and track it there (if git cannot, ${to} takes back its old name).`,
    [
      ['--set-upstream', `remember ${remote}/${to} as ${to}’s upstream (for pull and push)`],
      ['--force-with-lease', `create ${remote}/${to}, but only if it does not exist yet`],
    ],
    { onFailure: ['branch', '-m', '--end-of-options', to, from] },
  );
  b.changes.push({ ref: `refs/remotes/${remote}/${to}`, to: tip });
  if (ahead > 0)
    b.notice(
      'info',
      `${plural(ahead, 'commit')} of ${from} that ${tracking.short} lacks ${ahead === 1 ? 'is' : 'are'} published with it.`,
    );
  deleteOnRemote(b, target, {
    risk: 'Renames it on the remote',
    doneFirst: `${from} is renamed to ${to}, here and on ${remote}, but ${tracking.short} is still there`,
  });
  await remoteDeleteNotices(ctx, b, target, 0, from, to);
}

export async function planRenameBranch(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'renameBranch' }>,
  b: PlanBuilder,
) {
  const tip = ctx.state.refs[`refs/heads/${op.from}`];
  if (!tip) b.block(`There is no branch named ${op.from}.`, { final: true });
  // The sheet opens with the current name: nothing to rename yet.
  const same = op.to === op.from;
  const problem = same ? `Enter a new name for ${op.from}.` : nameProblem(op.to, 'branch');
  if (problem) b.block(problem, { field: 'to', missing: same || op.to === '' });
  else if (ctx.state.refs[`refs/heads/${op.to}`])
    b.block(`A branch named ${op.to} already exists.`, { field: 'to' });
  // Its upstream, unless the remote deleted it already, if that is a branch there: the sheet
  // offers to rename it there too.
  const branch = findRef(ctx, op.from, 'branch');
  const live = branch?.upstream && !branch.gone ? findRef(ctx, branch.upstream, 'remote') : undefined;
  const upstream = live && (await remoteBranchTarget(ctx, live.short));
  b.remoteBranch = upstream?.tracking.short;
  b.upstreamRemote = upstream?.remote;
  if (op.remote && !upstream)
    b.block(
      branch?.gone
        ? branch.unfetched
          ? `${branch.upstream} is not fetched here: rename it on its remote.`
          : `${branch.upstream} is gone from the remote already.`
        : `${op.from} has no upstream branch on a remote to rename.`,
    );
  const target = op.remote ? upstream : undefined;
  // Until a new name is typed, the command shows where it goes (it cannot run like that).
  b.command(
    ['branch', '-m', '--end-of-options', op.from, same ? '' : op.to],
    `Rename ${op.from} to ${op.to && !same ? op.to : '…'} (its reflog and upstream come along).`,
    [['-m', 'move (rename) the branch']],
  );
  if (op.to && !same)
    b.changes.push({ ref: `refs/heads/${op.from}`, from: tip }, { ref: `refs/heads/${op.to}`, to: tip });
  if (target && tip && !problem) await renameOnRemote(ctx, b, target, op.from, op.to, tip);
  else if (live && !target)
    b.notice('info', `The remote branch ${live.short} keeps its name, and the branch still tracks it.`);
  const where = target ? `, here and on ${target.remote}` : '';
  return op.to && !same ? `Rename ${op.from} to ${op.to}${where}` : `Rename ${op.from}${where}`;
}

export async function planMoveBranch(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'moveBranch' }>,
  b: PlanBuilder,
) {
  const ref = `refs/heads/${op.name}`;
  const tip = ctx.state.refs[ref];
  const target = await resolveCommit(ctx.repo, op.to);
  if (!tip) b.block(`There is no branch named ${op.name}.`, { final: true });
  if (!target) b.block(`${op.to} is not a commit.`, { final: true });
  const current = ctx.head.branch === op.name;
  if (current) b.block(`${op.name} is checked out: use Reset to move it.`, { final: true });
  const elsewhere = !current && tip && (await blockIfInWorktree(ctx, b, op.name, 'move'));
  if (tip && target && tip === target) b.block(`${op.name} is already at ${short(target)}.`, { final: true });
  b.command(
    ['branch', '--force', '--end-of-options', op.name, target ?? op.to],
    `Point ${op.name} at ${short(target)}.`,
    [['--force', 'move a branch that already exists']],
  );
  if (tip && target) {
    const orphaned = await orphanedBy(ctx.repo, tip, op.name, [target]);
    if (orphaned > 0) {
      b.risk('Leaves commits behind');
      b.orphaned = orphaned;
      const undo = `Undo moves ${op.name} back.`;
      const commits = plural(orphaned, 'commit');
      if (elsewhere) b.notice('warning', `Moving ${op.name} would leave ${commits} off all branches.`, undo);
      else b.notice('warning', `${commits} will no longer be on any branch.`, undo);
      await warnIfPublished(ctx, b, tip, target, op.name);
    } else if (await isAncestor(ctx.repo, tip, target)) {
      b.notice('info', `${op.name} moves forward (fast-forward): no commit leaves it.`);
    }
  }
  b.changes.push({ ref, from: tip, to: target });
  return `Move ${op.name} to ${(await commitName(ctx, target, op.name)) || op.to}`;
}

export async function planCreateTag(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'createTag' }>,
  b: PlanBuilder,
) {
  const problem = nameProblem(op.name, 'tag');
  if (problem) b.block(problem, { field: 'name', missing: op.name === '' });
  else if (ctx.state.refs[`refs/tags/${op.name}`])
    b.block(`A tag named ${op.name} already exists.`, { field: 'name' });
  const commit = await resolveCommit(ctx.repo, op.at);
  if (!commit) b.block(`${op.at} is not a commit.`, { final: true });
  const named = op.name !== '';
  const tag = named ? `${op.name} ` : '';
  if (op.message?.trim()) {
    b.command(
      ['tag', '-a', '-m', op.message.trim(), op.name, commit ?? op.at],
      `Create the annotated tag ${tag}at ${short(commit)}.`,
      [
        ['-a', 'annotated: records who tagged, when, and the message'],
        ['-m', 'the tag message'],
      ],
    );
  } else {
    b.command(['tag', op.name, commit ?? op.at], `Create the tag ${tag}at ${short(commit)}.`);
  }
  if (named) b.changes.push({ ref: `refs/tags/${op.name}`, to: commit });
  return named ? `Create tag ${op.name}` : 'Create a tag';
}

export async function planDeleteTag(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'deleteTag' }>,
  b: PlanBuilder,
) {
  const value = ctx.state.refs[`refs/tags/${op.name}`];
  if (!value) b.block(`There is no tag named ${op.name}.`, { final: true });
  b.command(['tag', '-d', op.name], `Delete the tag ${op.name} locally.`, [['-d', 'delete']]);
  // What the remotes have of it, as their tags were last read (absent: none's are known).
  const onRemotes = ctx.refs.refs.find(
    (ref) => ref.kind === 'tag' && ref.name === `refs/tags/${op.name}`,
  )?.remotes;
  const holders = Object.entries(onRemotes ?? {}).flatMap(([remote, has]) =>
    has === 'none' ? [] : [remote],
  );
  if (holders.length > 0) {
    const one = holders.length === 1;
    b.notice(
      'info',
      `${listOf(holders)} ${one ? 'keeps its' : 'keep their'} ${op.name}: deleting a tag here does not delete it there.`,
    );
  } else if (!onRemotes && ctx.refs.refs.some((ref) => ref.kind === 'remote')) {
    b.notice('info', 'If the tag was pushed, it stays on the remote.');
  }
  b.changes.push({ ref: `refs/tags/${op.name}`, from: value });
  return `Delete tag ${op.name}`;
}

export function planDeleteTags(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'deleteTags' }>,
  b: PlanBuilder,
) {
  const all = [...new Set(op.names)];
  const names = all.filter((name) => ctx.state.refs[`refs/tags/${name}`]);
  const missing = all.filter((name) => !names.includes(name));
  if (missing.length > 0) {
    const text =
      missing.length === 1
        ? `There is no tag named ${missing[0]}.`
        : `There are no tags named ${listOf(missing)}.`;
    if (names.length === 0) b.block(text, { final: true });
    else b.notice('info', text);
  } else if (names.length === 0) b.block('There are no tags to delete.', { final: true });
  if (names.length === 0) return 'Delete tags';
  b.command(['tag', '-d', '--end-of-options', ...names], `Delete ${listOf(names)} locally.`, [
    ['-d', 'delete'],
  ]);
  const mine = new Set(names.map((name) => `refs/tags/${name}`));
  const tags = ctx.refs.refs.filter((ref) => mine.has(ref.name));
  // What the remotes have of them, as their tags were last read (absent: none's are known).
  const holders = [
    ...new Set(
      tags.flatMap((tag) =>
        Object.entries(tag.remotes ?? {}).flatMap(([remote, has]) => (has === 'none' ? [] : [remote])),
      ),
    ),
  ];
  if (holders.length > 0)
    b.notice(
      'info',
      `${listOf(holders)} ${holders.length === 1 ? 'keeps its' : 'keep their'} copies: deleting tags here does not delete them there.`,
    );
  else if (tags.some((tag) => !tag.remotes) && ctx.refs.refs.some((ref) => ref.kind === 'remote'))
    b.notice('info', 'Tags that were pushed stay on the remote.');
  for (const name of names)
    b.changes.push({ ref: `refs/tags/${name}`, from: ctx.state.refs[`refs/tags/${name}`] });
  if (names.length === 1) b.action = 'Delete tag';
  if (names.length > 3) b.doneMessage = `${listOf(names, 3)}.`;
  return names.length === 1 ? `Delete tag ${names[0]}` : `Delete ${plural(names.length, 'tag')}`;
}

const RESET_EXPLANATION: Record<string, [string, string]> = {
  soft: ['--soft', 'keep the index and working tree: the changes of the commits left behind become staged'],
  mixed: ['--mixed', 'reset the index but not the working tree: those changes become unstaged'],
  keep: ['--keep', 'update files that differ, but stop if that would overwrite local changes'],
  hard: [
    '--hard',
    'make the index and working tree match the target exactly, discarding uncommitted changes',
  ],
};

export async function planReset(ctx: PlanContext, op: Extract<Operation, { kind: 'reset' }>, b: PlanBuilder) {
  const target = await resolveCommit(ctx.repo, op.to);
  const head = ctx.head.sha;
  const name = ctx.head.branch ?? 'HEAD';
  b.action = `Reset ${name}`;
  if (!head) b.block('There is nothing to reset: the branch has no commits yet.', { final: true });
  if (!target) {
    b.block(`${op.to} is not a commit.`, { final: true });
    return `Reset ${name}`;
  }
  if (head === target && op.mode !== 'hard' && op.mode !== 'mixed')
    b.block(`${name} is already at ${short(target)}.`);
  b.command(['reset', `--${op.mode}`, target], `Move ${name} to ${short(target)}.`, [
    RESET_EXPLANATION[op.mode]!,
  ]);
  if (head) {
    const orphaned = await orphanedBy(ctx.repo, head, ctx.head.branch, [target]);
    if (orphaned > 0) {
      b.risk('Leaves commits behind');
      b.orphaned = orphaned;
      b.notice('warning', `${plural(orphaned, 'commit')} will no longer be on any branch.`);
      const pushed = await publishedCommits(ctx, head, target);
      if (pushed) {
        const { published, upstream } = pushed;
        b.notice(
          'warning',
          `${plural(published, 'commit')} ${published === 1 ? 'is' : 'are'} on ${upstream}. Publishing requires a force push (--force-with-lease).`,
        );
      }
    }
  }
  const dirty = dirtyCount(ctx.workingTree);
  // A hard reset always keeps a snapshot: files saved after this plan was made are discarded
  // too, and Undo must bring them back.
  if (op.mode === 'hard') b.snapshot = true;
  // Mixed reset checks for staging at execution time: it can change during review.
  if (op.mode === 'hard' || op.mode === 'keep') await protectIgnored(ctx, b, target, op.mode);
  const files = b.resetFiles ?? [];
  const ignored = b.snapshotIgnored?.length ?? 0;
  const discards = op.mode === 'hard' && (dirty > 0 || files.length > 0);
  if (op.mode === 'hard') {
    // Keep the confirmation even when the current untracked files do not overlap.
    if (dirty || ctx.workingTree.untracked || files.length > ignored) b.risk('Discards changes');
    if (dirty)
      b.notice('danger', `Discard local changes (${describeDirty({ ...ctx.workingTree, untracked: 0 })}).`);
    if (files.length) {
      const kind = !ignored ? 'untracked' : ignored === files.length ? 'ignored' : 'untracked or ignored';
      if (files.length === 1) b.notice('danger', `Git replaces the ${kind} file ${files[0]}.`);
      else b.notice('danger', `Git replaces ${files.length} ${kind} files.`, `${describePaths(files)}.`);
    } else if (!dirty && ctx.workingTree.untracked && !b.blocked) {
      b.notice('info', 'No untracked files are in the way.');
    }
  }
  if (!b.blocked) {
    const guidance: string[] = [];
    const tip = ctx.head.branch ? 'branch tip' : 'HEAD';
    if (discards || b.snapshotIgnored) {
      guidance.push(head !== target ? `Undo restores the files and ${tip}.` : 'Undo restores the files.');
    } else if (b.orphaned) {
      guidance.push(`Undo restores the previous ${tip}.`);
    }
    if (op.mode === 'keep' && dirty) guidance.push('Git stops before overwriting local changes.');
    if (guidance.length) b.notice('info', guidance.join(' '));
  }
  if (ctx.head.branch) b.changes.push({ ref: `refs/heads/${ctx.head.branch}`, from: head, to: target });
  else b.changes.push({ ref: 'HEAD', from: short(head), to: short(target) });
  const destination = await commitName(ctx, target, ctx.head.branch);
  if (head) b.summary = await resetSummary(ctx.repo, name, head, target, destination);
  return `Reset ${name} to ${destination}`;
}

/** How far a reset moves, and to which commit: its subject too, unless the title names it by that. */
async function resetSummary(repo: Repository, name: string, head: string, target: string, titled: string) {
  const [back, forward, subject] = await Promise.all([
    count(repo, revisions(head, `^${target}`)),
    count(repo, revisions(target, `^${head}`)),
    subjectOf(repo, target),
  ]);
  const quoted = subject && quotedSubject(subject);
  const commit = quoted && quoted !== titled ? `${short(target)} ${quoted}` : short(target);
  if (!back && !forward) return `${name} stays at ${commit}.`;
  if (back && forward) return `Move ${name} to ${commit}.`;
  return `Move ${name} ${back ? 'back' : 'forward'} by ${plural(back || forward, 'commit')}, to ${commit}.`;
}
