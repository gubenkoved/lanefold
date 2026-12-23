/*
 * Plans that bring commits onto the current branch or replay it: cherry-pick, revert, merge and
 * rebase.
 */

import { distinctRefName } from '../../../shared/models';
import { isObjectId } from '../../../shared/oid';
import type { Operation, OperationPlan, RebasePreview } from '../../../shared/operations';
import {
  describeFiles,
  execProblem,
  initialArrangement,
  replaysAll,
  staysInPlace,
  type FileList,
  type ReplayOptions,
  type RewriteEntry,
} from '../../../shared/rewrite';
import { revisions } from '../../git/args';
import { readRebaseRange, SimulationCache, simulateRewrite, type Range } from '../../rebase/rewrite';
import {
  mergeBaseOf,
  rebaseConfig,
  rebaseStarts,
  resolveStart,
  startName,
  StartProblem,
  type RebaseStarts,
  type ResolvedStart,
} from '../../rebase/setup';
import { readMergeSettings } from '../../repo/mergeSettings';
import type { Repository } from '../../repo/repository';
import { stagedDiff } from '../stagedReview';
import type { PlanBuilder, PlanContext } from '../planner';
import {
  otherBranchesAt,
  carryAround,
  commitName,
  commitTitle,
  count,
  describePaths,
  dirtyCount,
  flattenedMerges,
  isAncestor,
  noteLeftOut,
  oldestFirst,
  parentsOf,
  plural,
  predictConflicts,
  predictMerge,
  replayFlags,
  resolveAll,
  resolveCommit,
  revLabel,
  short,
  strategyFor,
  warnIfPublished,
} from './common';
import { noteFlattened, noteMergeCommits, noteRemade } from './flatten';

// With -z only NUL separates records. Even a leading or trailing newline belongs to the path.
function nulPaths(text: string): string[] {
  return text.split('\0').filter(Boolean);
}

/**
 * What stops git from applying commits (cherry-pick, revert) here: anything staged, as git wants
 * the index to match HEAD, or uncommitted changes to files the commits change. Unless they are
 * to be carried (set aside, then brought back), they block the plan, which offers to carry them.
 * Returns how to carry them when they are in the way and `carry` asks for it.
 */
async function changesInTheWayOfPicking(
  ctx: PlanContext,
  b: PlanBuilder,
  commits: readonly string[],
  action: 'cherry-picks' | 'reverts',
  carry: boolean,
): Promise<{ readonly untracked: boolean } | undefined> {
  const tree = ctx.workingTree;
  if (!ctx.head.sha || commits.length === 0 || tree.staged + tree.unstaged + tree.untracked === 0)
    return undefined;
  const options = IN_THE_WAY;
  const none = Promise.resolve({ stdout: '' });
  const [touched, changed, staged, untracked] = await Promise.all([
    filesChangedBy(ctx, commits),
    tree.staged + tree.unstaged > 0
      ? ctx.repo.git(['diff', '--name-only', '-z', '--no-renames', 'HEAD'], options)
      : none,
    tree.staged > 0 ? ctx.repo.git(['diff', '--cached', '--name-only', '-z', '--no-renames'], options) : none,
    tree.untracked > 0 ? ctx.repo.git(['ls-files', '--others', '--exclude-standard', '-z'], options) : none,
  ]);
  const changes = new Set(nulPaths(touched.stdout));
  const newFiles = nulPaths(untracked.stdout).filter((path) => changes.has(path));
  const inTheWay = [...nulPaths(changed.stdout).filter((path) => changes.has(path)), ...newFiles];
  if (tree.staged === 0 && inTheWay.length === 0) return undefined;
  if (carry) return { untracked: newFiles.length > 0 };
  b.carryOver = { files: [...new Set([...nulPaths(staged.stdout), ...inTheWay])] };
  b.block(
    tree.staged > 0
      ? `${plural(tree.staged, 'staged file')} ${tree.staged === 1 ? 'is' : 'are'} in the way: git ${action} only when nothing is staged. Carry your changes over, or commit or stash them first.`
      : `Your uncommitted changes to ${describePaths(inTheWay)} would be overwritten. Carry them over, or commit or stash them first.`,
  );
  return undefined;
}

const IN_THE_WAY = { readOnly: true, background: true, label: 'Changes in the way' } as const;

/** What the review says of an operation that leaves its result staged instead of committing it. */
const NOTHING_COMMITTED =
  'Nothing is committed, and nothing is left in progress. Undo takes the staged changes out again.';

/** What the confirmation says of an operation that left its result staged, as asked. */
const STAGED_NOT_COMMITTED = 'The result is staged: commit it yourself when it looks right.';

/** The files these commits change (a merge commit: against its first parent), as git lists them. */
function filesChangedBy(ctx: PlanContext, commits: readonly string[]) {
  return ctx.repo.git(
    [
      'log',
      '--no-walk=unsorted',
      '--format=', // No commit headers or separators between the NUL-delimited paths.
      '--name-only',
      '-z',
      '--no-renames', // Include both paths when a file moves.
      '-m',
      '--first-parent',
      ...revisions(...commits),
    ],
    IN_THE_WAY,
  );
}

/**
 * What stops git from applying commits without committing (`-n`): changes to files the commits
 * change that are not staged, and new files where they add one. What is staged is no obstacle:
 * git applies the commits on top of it. Such changes block the plan, and cannot be carried: the
 * result stays uncommitted, so they would be mixed with it.
 */
async function blockChangesInTheWayOfStaging(
  ctx: PlanContext,
  b: PlanBuilder,
  commits: readonly string[],
): Promise<void> {
  const tree = ctx.workingTree;
  if (commits.length === 0 || tree.unstaged + tree.untracked === 0) return;
  const none = Promise.resolve({ stdout: '' });
  const [touched, unstaged, untracked] = await Promise.all([
    filesChangedBy(ctx, commits),
    tree.unstaged > 0 ? ctx.repo.git(['diff', '--name-only', '-z', '--no-renames'], IN_THE_WAY) : none,
    tree.untracked > 0
      ? ctx.repo.git(['ls-files', '--others', '--exclude-standard', '-z'], IN_THE_WAY)
      : none,
  ]);
  const changes = new Set(nulPaths(touched.stdout));
  const inTheWay = [...nulPaths(unstaged.stdout), ...nulPaths(untracked.stdout)].filter((path) =>
    changes.has(path),
  );
  if (inTheWay.length > 0)
    b.block(
      `Your uncommitted changes to ${describePaths(inTheWay)} would be overwritten. Stage, commit or stash them first: they cannot be carried over a result that is not committed.`,
    );
}

/**
 * A cherry-pick or revert that stops before committing: its changes are left staged with nothing
 * in progress, and Undo takes them out again, exactly. `count`: how many commits it applies.
 */
function leaveStaged(
  ctx: PlanContext,
  b: PlanBuilder,
  op: { readonly carry?: boolean },
  what: 'cherry-pick' | 'revert',
  count: number,
): void {
  b.snapshot = true;
  b.exactUndo = true;
  // Git would take the sequence to be in progress after a conflict, and could not go on with it.
  b.afterStop = [what, '--quit'];
  if (op.carry)
    b.block(
      `Uncommitted changes cannot be carried over a ${what} that stops before committing: they would be mixed with its result. Commit or stash them first, or let it commit.`,
    );
  b.notice('info', NOTHING_COMMITTED);
  b.doneMessage = STAGED_NOT_COMMITTED;
  const staged = ctx.workingTree.staged;
  if (staged > 0)
    b.notice(
      'info',
      `${plural(staged, 'file')} ${staged === 1 ? 'is' : 'are'} staged already: the changes are added to what is staged.`,
    );
  if (count > 1)
    b.notice(
      'info',
      `If a commit conflicts, git stops there with the conflict to resolve, and the commits after it are not ${what === 'revert' ? 'reverted' : 'applied'}.`,
    );
}

/** Wraps a cherry-pick or revert planned so far so that the changes in its way come along. */
function carryPicking(
  ctx: PlanContext,
  b: PlanBuilder,
  carried: { readonly untracked: boolean },
  what: 'cherry-pick' | 'revert',
): void {
  carryAround(
    ctx,
    b,
    `lanefold: set aside for a ${what}`,
    'Bring your changes back, merged into the result.',
    carried.untracked,
  );
  b.notice(
    'info',
    `If git stops on a conflict, your changes wait on the stash list and come back once the ${what} is done or aborted. If they conflict with the result, git leaves conflict markers and keeps them on the stash list too. Undo puts everything back as it is now.`,
  );
}

/** How a merge or rebase names the commit it takes in: a name the user gave, or one at the commit. */
async function sourceLabel(ctx: PlanContext, rev: string, commit: string | undefined): Promise<string> {
  const ref = ctx.refs.refs.find((r) => r.name === rev);
  if (ref) {
    const ambiguous = distinctRefName(ref, ctx.refs.refs) === ref.name;
    const kind = ref.kind === 'remote' ? 'remote branch' : ref.kind;
    return ambiguous ? `${kind} ${ref.short}` : ref.short;
  }
  return isObjectId(rev) && commit ? commitName(ctx, commit, ctx.head.branch) : revLabel(rev);
}

export async function planCherryPick(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'cherryPick' }>,
  b: PlanBuilder,
) {
  const chosen = await oldestFirst(ctx.repo, await resolveAll(ctx, b, op.commits));
  const head = ctx.head.sha;
  const name = ctx.head.branch ?? 'HEAD';
  // Commits already in the branch would only stop the cherry-pick as empty: they are left out.
  const inBranch = head
    ? new Set(
        (await Promise.all(chosen.map(async (c) => ((await isAncestor(ctx.repo, c, head)) ? c : '')))).filter(
          Boolean,
        ),
      )
    : new Set<string>();
  const commits = chosen.filter((commit) => !inBranch.has(commit));
  // Stop before committing: the changes of all the commits are left staged.
  const stop = op.noCommit === true;
  let carried: { readonly untracked: boolean } | undefined;
  if (!head) b.block('Check out a branch with commits first.', { final: true });
  else if (chosen.length > 0 && commits.length === 0)
    b.block(
      `${chosen.length === 1 ? `${short(chosen[0])} is` : `All ${chosen.length} commits are`} already on ${name}: there is nothing to cherry-pick.`,
      { final: true },
    );
  else {
    if (inBranch.size > 0)
      b.notice(
        'info',
        `${plural(inBranch.size, 'commit')} already on ${name} ${inBranch.size === 1 ? 'is' : 'are'} left out.`,
      );
    if (stop) await blockChangesInTheWayOfStaging(ctx, b, commits);
    else carried = await changesInTheWayOfPicking(ctx, b, commits, 'cherry-picks', op.carry === true);
  }
  const merges = await Promise.all(commits.map(async (c) => (await parentsOf(ctx.repo, c)).length > 1));
  const flags: [string, string][] = [];
  const args = ['cherry-pick'];
  if (stop) {
    args.push('-n');
    flags.push(['-n', 'do not commit: the changes are left staged']);
  }
  if (op.recordOrigin && stop)
    b.block(
      '“(cherry picked from commit …)” goes into the message of each new commit: without committing, there is none to add it to.',
    );
  else if (op.recordOrigin) {
    args.push('-x');
    flags.push(['-x', 'add “(cherry picked from commit …)” to each message']);
  }
  if (merges.some(Boolean)) {
    args.push('-m', '1');
    flags.push(['-m 1', 'for merge commits, apply the changes relative to their first parent']);
  }
  const shown = commits.length > 0 ? commits : chosen;
  const picked = shown.length === 1 ? `${short(shown[0])}` : `${shown.length} commits, oldest first,`;
  b.command(
    [...args, ...shown],
    stop
      ? `Apply the changes of ${picked} to the files of ${name} and stage them, without committing.`
      : `Apply ${picked} on top of ${name}.`,
    flags,
  );
  if (carried) carryPicking(ctx, b, carried, 'cherry-pick');
  if (stop) leaveStaged(ctx, b, op, 'cherry-pick', shown.length);
  if (head) {
    if (commits.length === 1) {
      const [parent] = await parentsOf(ctx.repo, commits[0]!);
      if (parent) b.conflicts = await predictConflicts(ctx.repo, head, commits[0]!, parent);
    }
  }
  // Nothing moves when nothing is committed.
  if (commits.length > 0 && !stop)
    b.changes.push({
      ref: ctx.head.branch ? `refs/heads/${ctx.head.branch}` : 'HEAD',
      from: head,
      toNew: commits.length === 1 ? 'a new commit' : `${commits.length} new commits`,
    });
  const title =
    shown.length === 1
      ? `Cherry-pick ${await commitTitle(ctx.repo, shown[0])} onto ${name}`
      : `Cherry-pick ${shown.length} commits onto ${name}`;
  return stop ? `${title} without committing` : title;
}

export async function planRevert(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'revert' }>,
  b: PlanBuilder,
) {
  // Newest first: later changes are undone before the ones they build on.
  const commits = (await oldestFirst(ctx.repo, await resolveAll(ctx, b, op.commits))).reverse();
  const head = ctx.head.sha;
  // Stop before committing: what undoes all the commits is left staged.
  const stop = op.noCommit === true;
  let carried: { readonly untracked: boolean } | undefined;
  if (!head) b.block('Check out a branch with commits first.', { final: true });
  else if (stop) await blockChangesInTheWayOfStaging(ctx, b, commits);
  else carried = await changesInTheWayOfPicking(ctx, b, commits, 'reverts', op.carry === true);
  const merges = await Promise.all(commits.map(async (c) => (await parentsOf(ctx.repo, c)).length > 1));
  const flags: [string, string][] = stop
    ? [['-n', 'do not commit: what undoes the changes is left staged']]
    : [['--no-edit', 'use the default “Revert …” message']];
  const args = ['revert', stop ? '-n' : '--no-edit'];
  if (merges.some(Boolean)) {
    args.push('-m', '1');
    flags.push(['-m 1', 'for merge commits, undo the changes the merged branch brought in']);
  }
  const name = ctx.head.branch ?? 'HEAD';
  const undone = commits.length === 1 ? short(commits[0]) : `${commits.length} commits, newest first`;
  b.command(
    [...args, ...commits],
    stop
      ? `Undo the changes of ${undone} in the files of ${name} and stage that, without committing.`
      : `Add ${commits.length === 1 ? 'a commit' : 'commits'} to ${name} that undo${commits.length === 1 ? 'es' : ''} the changes of ${undone}.`,
    flags,
  );
  if (carried) carryPicking(ctx, b, carried, 'revert');
  if (stop) {
    // Git takes a revert it did not commit to be in progress still.
    b.command(
      ['revert', '--quit'],
      'End the revert, which git would wait to see committed: what it staged stays as it is.',
      [['--quit', 'forget the revert in progress, without committing or taking anything back']],
    );
    leaveStaged(ctx, b, op, 'revert', commits.length);
  }
  if (head && commits.length === 1) {
    const [parent] = await parentsOf(ctx.repo, commits[0]!);
    if (parent && !merges[0]) b.conflicts = await predictConflicts(ctx.repo, head, parent, commits[0]);
  }
  // Nothing moves when nothing is committed.
  if (!stop)
    b.changes.push({
      ref: ctx.head.branch ? `refs/heads/${ctx.head.branch}` : 'HEAD',
      from: head,
      toNew: commits.length === 1 ? 'a revert commit' : `${commits.length} revert commits`,
    });
  const title =
    commits.length === 1
      ? `Revert ${await commitTitle(ctx.repo, commits[0])}`
      : `Revert ${commits.length} commits`;
  return stop ? `${title} without committing` : title;
}

async function reviewSquash(
  ctx: PlanContext,
  b: PlanBuilder,
  head: string,
  stop: boolean,
  fastForward: boolean,
  expected: string | undefined,
) {
  const staged = await stagedDiff(ctx.repo, head);
  b.recheck = async () => {
    const now = await stagedDiff(ctx.repo, head).catch(() => undefined);
    return now?.equals(staged) ? undefined : 'The staging area changed. Review the squash merge again.';
  };
  if (staged.length) {
    const paths = staged
      .toString()
      .split('\0')
      .filter((_, i) => i % 2 === 1);
    const files = describePaths(paths);
    if (!fastForward) {
      b.block(`The branches have diverged. Commit, stash or unstage ${files} before squashing.`);
    } else if (!stop) {
      b.block(
        `An automatic squash could also commit ${files}. Unstage first or choose “Stop before committing” to review everything together.`,
      );
    } else {
      b.notice(
        'warning',
        `The incoming changes will be staged alongside ${files}. Review everything before committing. Undo restores your original staging.`,
      );
    }
  }
  if (!staged.length && stop) b.notice('info', NOTHING_COMMITTED);
  if (stop || b.blocked) return;
  if (!expected && !b.conflicts?.predicted) {
    b.block(
      'Git cannot preview the full squash result. Choose “Stop before committing” to review the staged changes yourself.',
    );
    return;
  }
  b.verifySquash = async () => {
    if (!expected) return false;
    const current = await ctx.repo.head();
    if (current.sha !== head || current.branch !== ctx.head.branch) return false;
    const result = await ctx.repo.git(
      ['diff-index', '--cached', '--quiet', '--no-ext-diff', '--ignore-submodules=none', expected, '--'],
      { ...IN_THE_WAY, okExitCodes: [0, 1] },
    );
    return result.exitCode === 0;
  };
}

export async function planMerge(ctx: PlanContext, op: Extract<Operation, { kind: 'merge' }>, b: PlanBuilder) {
  const source = await resolveCommit(ctx.repo, op.source);
  const head = ctx.head.sha;
  const name = ctx.head.branch ?? 'HEAD';
  const label = await sourceLabel(ctx, op.source, source);
  if (!head) b.block('Check out a branch with commits first.', { final: true });
  if (!source) {
    b.block(`${label} is not a commit.`, { final: true });
    return `Merge ${label} into ${name}`;
  }
  if (head && (await isAncestor(ctx.repo, source, head))) {
    b.block(`${name} already contains ${label}: there is nothing to merge.`, { final: true });
    return `Merge ${label} into ${name}`;
  }
  // git resolves the name again when it runs (a fetch may have moved origin/main meanwhile).
  b.pinned.push({ rev: op.source, sha: source });
  // Git copies the argument into its default merge message. Keep the usual short
  // branch name when unique, and recheck that spelling too before executing.
  const selected = ctx.refs.refs.find((r) => r.name === op.source);
  const revision =
    selected && selected.kind !== 'tag' && !selected.short.startsWith('-')
      ? distinctRefName(selected, ctx.refs.refs)
      : op.source;
  if (revision !== op.source) b.pinned.push({ rev: revision, sha: source });
  const readSettings = () => readMergeSettings(ctx.repo, ctx.head.branch);
  const [canFastForward, policy] = await Promise.all([
    head ? isAncestor(ctx.repo, head, source) : false,
    readSettings(),
  ]);
  // No commit in common: git refuses to merge the two unless told to.
  const unrelated = !!head && !canFastForward && (await mergeBaseOf(ctx.repo, head, source)) === null;
  const incoming = head ? await count(ctx.repo, revisions(source, `^${head}`)) : 0;
  const squash = op.strategy === 'squash';
  const ffOnly = op.strategy === 'ff-only';
  // Stop before committing: a merge stays in progress, a squash leaves its changes staged.
  const stop = op.noCommit === true;
  b.mergePreview = { branch: name, source: label, fastForward: canFastForward, unrelated };
  const useDefault = op.strategy === 'auto' && !stop;
  // An annotated tag outside its normal place can force a merge commit even with --ff.
  // The peeled commit alone cannot tell us whether Git will take that path.
  const tag =
    useDefault &&
    canFastForward &&
    policy.mode === 'ff' &&
    op.source !== source &&
    (
      await ctx.repo.git(['rev-parse', '--verify', ...revisions(op.source)], {
        readOnly: true,
        background: true,
        label: 'Check merge source',
      })
    ).stdout.trim() !== source;
  const unknown =
    tag || (policy.mode === 'unknown' && (useDefault || squash || policy.setting !== 'merge.ff'));
  const willFastForward = canFastForward && (ffOnly || (useDefault && policy.mode !== 'no-ff'));
  const args = ['merge'];
  const flags: [string, string][] = [];
  switch (op.strategy) {
    case 'no-ff':
      args.push('--no-ff');
      flags.push(['--no-ff', 'always create a merge commit, even when a fast-forward is possible']);
      break;
    case 'ff-only':
      args.push('--ff-only');
      flags.push(['--ff-only', 'only fast-forward; stop if a merge commit would be needed']);
      if (!canFastForward && head)
        b.block(`${name} and ${label} have diverged: a fast-forward is not possible.`);
      if (stop)
        b.block(
          `A fast-forward only moves ${name} forward: it makes no commit to stop before. Merge another way to stop before committing.`,
        );
      break;
    case 'squash':
      args.push('--squash');
      // Configured autostash can restore a partially staged draft as an unstaged edit.
      if (stop) args.push('--no-autostash');
      flags.push([
        '--squash',
        stop
          ? 'apply the combined changes without recording a merge; git leaves them staged'
          : 'apply the combined changes as one new commit, without recording a merge',
      ]);
      break;
    case 'auto':
      if (stop) {
        // Git would fast-forward past the stop: there would be nothing left to commit.
        args.push('--no-ff');
        flags.push([
          '--no-ff',
          'prepare a merge commit even when a fast-forward is possible: a fast-forward leaves nothing to stop before',
        ]);
      }
      break;
  }
  if (stop && !squash && !ffOnly) {
    args.push('--no-commit');
    flags.push(['--no-commit', 'stop before committing: the merge stays in progress, its result staged']);
  }
  // Whose lines to keep where both changed the same ones: only where lines are merged at all.
  const prefer = ffOnly || canFastForward ? undefined : op.prefer;
  const strategy = prefer === 'current' ? 'ours' : prefer === 'incoming' ? 'theirs' : undefined;
  // (A commit merged in is named by its subject, in quotes: “those of “Fix the parser””.)
  const whose = (side: string) => (side.startsWith('“') ? `those of ${side}` : `${side}’s`);
  if (strategy) {
    args.push('-X', strategy);
    flags.push([
      `-X ${strategy}`,
      strategy === 'ours'
        ? `where ${name} and ${label} changed the same lines, keep ${whose(name)} (in a merge, “ours” is the branch merged into)`
        : `where ${name} and ${label} changed the same lines, keep ${whose(label)} (in a merge, “theirs” is what is merged in)`,
    ]);
  }
  if (unrelated && op.allowUnrelated && !ffOnly) {
    args.push('--allow-unrelated-histories');
    flags.push(['--allow-unrelated-histories', 'merge although the two have no commit in common']);
  }
  if (!squash && !ffOnly) {
    if (op.message?.trim()) {
      args.push('-m', op.message.trim());
      flags.push(['-m', stop ? 'the message prepared for the merge commit' : 'the merge commit message']);
    } else if (!stop) {
      args.push('--no-edit');
      flags.push(['--no-edit', `use the default “Merge … into ${name}” message`]);
    }
  }
  const brought = `Bring the ${incoming} commit${incoming === 1 ? '' : 's'} of ${label} into ${name}`;
  b.command(
    [...args, revision],
    !stop || ffOnly
      ? `${brought}.`
      : squash
        ? `${brought} as staged changes, without committing them.`
        : `${brought}, and stop before committing: the result is staged, to look over or adjust.`,
    flags,
  );
  if (squash && !stop) {
    const message = op.message?.trim();
    b.command(message ? ['commit', '-m', message] : ['commit', '--no-edit'], 'Commit the squashed changes.', [
      message
        ? ['-m', 'the commit message']
        : ['--no-edit', 'use the prepared “Squashed commit of …” message'],
    ]);
  }
  if (unrelated && !ffOnly) {
    if (op.allowUnrelated)
      b.notice(
        'warning',
        `${name} and ${label} have no commit in common. Merged all the same, the files of both end up side by side, and a file both have conflicts.`,
      );
    else
      b.block(
        `${name} and ${label} have no commit in common: they are unrelated histories, which git merges only when told to.`,
        { field: 'allowUnrelated' },
      );
  }
  if (tag) {
    b.notice(
      'warning',
      `Git may create a merge commit for an annotated tag even though ${name} can fast-forward.`,
    );
  } else if (unknown) {
    b.notice(
      'warning',
      `Git will apply ${policy.setting}. Lanefold cannot predict how this will change ${name}.`,
    );
  } else if ((useDefault || squash) && policy.mode === 'ff-only' && !canFastForward && head) {
    b.block(
      `${policy.setting} allows only fast-forwards. ${name} cannot fast-forward to ${label}. Choose “Merge commit” to merge the histories.`,
    );
  } else if (squash && policy.mode === 'no-ff') {
    b.block(`Git cannot combine Squash with the no-fast-forward rule from ${policy.setting}.`);
  } else if (useDefault && canFastForward) {
    if (policy.mode === 'no-ff')
      b.notice(
        'info',
        `${policy.setting} requires a merge commit even though ${name} can fast-forward to ${label}.`,
      );
    else b.notice('info', `${name} will simply move forward to ${label} (fast-forward, no merge commit).`);
  }
  if (stop && squash) {
    // Nothing is in progress afterwards: Undo takes the staged changes out again, exactly.
    b.snapshot = true;
    b.exactUndo = true;
    b.action = 'Stage changes';
    b.doneMessage = STAGED_NOT_COMMITTED;
  }
  if (strategy)
    b.notice(
      'warning',
      `Where ${name} and ${label} changed the same lines, ${whose(strategy === 'ours' ? name : label)} are kept and ${whose(strategy === 'ours' ? label : name)} are dropped, without stopping to show it.`,
    );
  const prediction =
    head && !canFastForward && !(unrelated && !op.allowUnrelated) && !(unknown && useDefault)
      ? await predictMerge(ctx.repo, head, source, undefined, strategy, unrelated)
      : undefined;
  b.conflicts = prediction?.conflicts;
  if (squash && head) {
    await reviewSquash(ctx, b, head, stop, canFastForward, canFastForward ? source : prediction?.tree);
  }
  if (dirtyCount(ctx.workingTree) > 0 && !(squash && ctx.workingTree.staged > 0)) {
    b.notice('info', 'You have uncommitted changes. Git stops before merging if the merge would touch them.');
  }
  // Config can change without moving any refs. Keep the staging check for squash as well.
  const checkStaging = b.recheck;
  b.recheck = async () =>
    (await readSettings()).key !== policy.key
      ? 'Git’s merge settings changed. Review the merge again.'
      : checkStaging?.();
  const ref = ctx.head.branch ? `refs/heads/${ctx.head.branch}` : 'HEAD';
  // Nothing moves before a commit is made. (A merge is concluded later, under its own name.)
  if (stop && !ffOnly) return `Merge ${label} into ${name}${squash ? ' without committing' : ''}`;
  if (b.blocked || unknown) return `Merge ${label} into ${name}`;
  if (willFastForward) b.changes.push({ ref, from: head, to: source });
  else
    b.changes.push({
      ref,
      from: head,
      toNew: op.strategy === 'squash' ? 'a squashed commit' : 'a merge commit',
    });
  return `Merge ${label} into ${name}`;
}

export async function planRebase(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'rebase' }>,
  b: PlanBuilder,
) {
  const onto = await resolveCommit(ctx.repo, op.onto);
  const head = ctx.head.sha;
  const name = ctx.head.branch ?? 'HEAD';
  const label = await sourceLabel(ctx, op.onto, onto);
  const title = `Rebase ${name} onto ${label}`;
  if (!head) b.block('Check out a branch with commits first.', { final: true });
  if (!onto) {
    b.block(`${label} is not a commit.`, { final: true });
    return title;
  }
  if (!ctx.head.branch) b.notice('info', 'HEAD is detached: the rebased commits will belong to no branch.');
  // Where it starts: after where the branch and the target part, or after a commit chosen for it.
  let resolved: ResolvedStart | undefined;
  let offered: RebaseStarts = { starts: [] };
  // Nothing says where: after the commit Lanefold is sure the older ones are not the branch's own.
  let asked = op.start;
  let why: string | undefined;
  if (head) {
    const names = { branch: name, target: label };
    const parted = await mergeBaseOf(ctx.repo, head, onto);
    offered = await rebaseStarts(ctx.repo, ctx.refs, head, { rev: op.onto, sha: onto }, parted);
    if (!asked && offered.suggested) {
      asked = { kind: 'after', rev: offered.suggested.rev };
      why = offered.suggested.why;
    }
    try {
      resolved = await resolveStart(ctx.repo, head, onto, asked, names, parted);
    } catch (error) {
      if (!(error instanceof StartProblem)) throw error;
      b.block(error.message);
      // The review still shows the commits, to choose another start from.
      resolved = await resolveStart(ctx.repo, head, onto, undefined, names, parted);
    }
  }
  const start = resolved?.start;
  const startLabel = start ? startName(ctx.refs, start.sha, start.rev) : '';
  // What git is told to leave out: the start as it was asked for, else the target.
  const since = start?.sha ?? onto;
  const contained = !start && !!head && (await isAncestor(ctx.repo, onto, head));
  const merges = head ? await count(ctx.repo, ['--merges', ...revisions(head, `^${since}`)]) : 0;
  // What the operation leaves unsaid is as git is set to.
  const config = await rebaseConfig(ctx.repo);
  const keepMerges = (op.merges ?? (config.rebaseMerges ? 'keep' : 'flatten')) === 'keep';
  // Git lays the commits of merged branches out in a straight line, unless told to keep merges.
  const flattens = merges > 0 && !keepMerges;
  // A command to run after each commit: one line of git's todo.
  const execProblemText = op.exec === undefined ? undefined : execProblem(op.exec);
  if (execProblemText) b.block(execProblemText, { field: 'exec' });
  const exec = op.exec === undefined || execProblemText ? undefined : op.exec.trim();
  // A branch that holds the target stays as it is, unless merges after it are to be laid out, its
  // commits are made anew (a sign-off, their dates), or a command is to run on them as they are.
  const forced = replaysAll(op);
  const stays = contained && !flattens && !forced;
  // The merges among the commits, and what each of them changed itself: git's own rebase loses
  // that. It is kept as a commit of its own, which takes a todo of Lanefold's.
  const range =
    merges > 0 && resolved
      ? await readRebaseRange(ctx.repo, op.onto, { start: asked }).catch(() => undefined)
      : undefined;
  const known = range?.onto && !range.tooMany ? range : undefined;
  const mergeChanges = known?.commits.filter((commit) => commit.fromMerge) ?? [];
  const keepsChanges = flattens && mergeChanges.length > 0 && !op.dropMergeChanges && ctx.canRewrite;
  const entries = known
    ? initialArrangement(known).map((entry): RewriteEntry =>
        !keepsChanges && mergeChanges.some((commit) => commit.sha === entry.sha)
          ? { sha: entry.sha, action: 'drop' }
          : entry,
      )
    : [];
  if (stays && !exec) {
    b.block(
      merges > 0
        ? `${name} already contains ${label}: with its merges kept, there is nothing to rebase.`
        : `${name} already contains ${label}: there is nothing to rebase.`,
    );
  }
  b.pinned.push({ rev: op.onto, sha: onto });
  if (start) b.pinned.push(start);
  const replayed = head
    ? await ctx.repo
        .git(['rev-list', '--no-merges', `--max-count=${MAX_REPLAYED}`, ...revisions(head, `^${since}`)], {
          readOnly: true,
          background: true,
          label: 'Commits to rebase',
        })
        .then((result) => new Set(result.stdout.split('\n').filter(Boolean)))
    : new Set<string>();
  const replay = head ? await count(ctx.repo, ['--no-merges', ...revisions(head, `^${since}`)]) : 0;
  const args = ['rebase'];
  const flags: [string, string][] = [];
  if (keepsChanges) {
    noteMergeCommits(b, known!, entries);
    args.push('-i', '--no-autosquash', '--empty=drop', '--reapply-cherry-picks');
    flags.push(
      ['-i', 'follow a todo that picks the commits as they are, and what the merges changed themselves'],
      ['--no-autosquash', 'leave “fixup!” and “squash!” commits where they are'],
      ['--empty=drop', `leave out a commit whose changes ${label} has already`],
      ['--reapply-cherry-picks', `the todo leaves out the commits ${label} has already`],
    );
  }
  // Other branches at the commits replayed: they move along, or keep pointing at the old ones.
  const canMove = ctx.repo.runner.features.rebaseUpdateRefs;
  const others = canMove ? otherBranchesAt(ctx, replayed) : [];
  const updateRefs = canMove && (op.updateRefs ?? config.updateRefs);
  if (canMove) {
    args.push(updateRefs ? '--update-refs' : '--no-update-refs');
    flags.push(
      updateRefs
        ? ['--update-refs', 'move other branches that point into this history along with their commits']
        : ['--no-update-refs', 'leave other branches that point into this history alone'],
    );
  }
  if (merges > 0) {
    args.push(keepMerges ? '--rebase-merges' : '--no-rebase-merges');
    flags.push(
      keepMerges
        ? ['--rebase-merges', 'make the merge commits again, instead of a straight line of commits']
        : ['--no-rebase-merges', 'replay a straight line of commits, without the merges'],
    );
  }
  if (dirtyCount(ctx.workingTree) > 0) {
    args.push('--autostash');
    flags.push([
      '--autostash',
      'set your uncommitted changes aside during the rebase and restore them afterwards',
    ]);
  } else {
    args.push('--no-autostash');
  }
  const replayOptions = replayFlags(op, { target: label, branch: name });
  args.push(...replayOptions.args);
  flags.push(...replayOptions.flags);
  if (exec) {
    // In a todo of its own, the command is a line after each commit.
    if (!keepsChanges) args.push('--exec', exec);
    args.push('--reschedule-failed-exec');
    flags.push(
      ...(keepsChanges
        ? []
        : ([['--exec', 'run this command after each commit; the rebase stops where it fails']] as [
            string,
            string,
          ][])),
      ['--reschedule-failed-exec', 'a command that failed runs again when the rebase goes on'],
    );
  }
  if (start) {
    args.push('--onto', op.onto, keepsChanges ? resolved!.base! : start.rev);
    flags.push([
      '--onto',
      `replay onto ${label} only the commits after ${startLabel}, not the older ones ${label} lacks`,
    ]);
  } else args.push(op.onto);
  const ran = exec ? ` “${exec}” runs after each of them.` : '';
  const summary = stays
    ? `Run “${exec ?? ''}” after each of the ${plural(replay, 'commit')} of ${name} after ${label}: they stay as they are.`
    : (start
        ? `Replay the ${plural(replay, 'commit')} of ${name} after ${startLabel} on top of ${label}, one by one.`
        : contained && flattens
          ? `Replay the ${plural(replay, 'commit')} of ${name} after ${label} in a straight line, one by one.`
          : contained
            ? `Make the ${plural(replay, 'commit')} of ${name} after ${label} again where they are, one by one.`
            : `Replay the ${replay} commit${replay === 1 ? '' : 's'} of ${name} on top of ${label}, one by one.`) +
      ran;
  b.command(args, summary, flags);
  b.summary = summary;
  if (replay + (flattens ? merges : 0) > 0 && !stays) {
    b.risk('Rewrites commits');
    b.notice(
      'info',
      contained && replay === 0
        ? `${merges === 1 ? 'The merge leaves' : `The ${merges} merges leave`} the branch. Undo moves ${name} back to ${short(head)}.`
        : contained && !forced
          ? `The commits from the first merge on get new hashes. Undo moves ${name} back to ${short(head)}.`
          : `${replay === 1 ? 'The commit gets a new hash' : `The ${replay} commits get new hashes`}. Undo moves ${name} back to ${short(head)}.`,
    );
    if (head) await warnIfPublished(ctx, b, head, onto);
  }
  for (const text of replayOptions.notices) b.notice('warning', text);
  if (exec)
    b.notice(
      'info',
      `The rebase stops where “${exec}” fails, to fix the commit and run it again, or to go on without it there. What the command does cannot be predicted.`,
    );
  if (flattens && known) noteFlattened(b, known, entries);
  else if (flattens) b.notice('warning', flattenedMerges(merges));
  else if (merges > 0 && !stays) noteRemade(b, mergeChanges);
  if (others.length > 0) {
    const names = others.map((ref) => ref.short).join(', ');
    b.notice(
      'info',
      updateRefs
        ? `${names} ${others.length === 1 ? 'moves along with its commit' : 'move along with their commits'}. Undo puts ${others.length === 1 ? 'it' : 'them'} back too.`
        : `${names} ${others.length === 1 ? 'points' : 'point'} at commits being rebased and will keep pointing at the old ones.`,
    );
  }
  if (start && resolved)
    await noteLeftOut(ctx, b, {
      leftOut: resolved.leftOut,
      start: resolved.base!,
      label: startLabel,
      target: onto,
      why,
    });
  if (head && resolved) {
    // Replayed one by one, a conflict that a merge resolved comes back: merging the two tips
    // would not show it.
    // (The target is "ours" where the branch is merged onto it, "theirs" the other way round.)
    const strategy = strategyFor(op.prefer);
    const simulation =
      flattens && known ? await predictReplay(ctx.repo, known, entries, op.prefer) : undefined;
    const prediction = flattens
      ? simulation?.conflicts
      : start
        ? await predictConflicts(ctx.repo, onto, head, resolved.base!, strategy)
        : await predictConflicts(
            ctx.repo,
            head,
            onto,
            undefined,
            strategy && (strategy === 'ours' ? 'theirs' : 'ours'),
          );
    if (prediction?.predicted) b.conflicts = prediction;
    if (simulation?.differing) {
      const { differing } = simulation;
      if (differing.fileCount === 0) b.notice('info', 'Every file ends up as it is now.');
      // With what a merge changed left out they do, as said above.
      else if (mergeChanges.length === 0 || keepsChanges)
        b.notice('warning', `Not every file ends up as it is now: ${describeFiles(differing)}.`);
    }
    b.rebasePreview = {
      ...(await rebasePreview(ctx, head, onto, resolved, startLabel)),
      branch: name,
      auto: start ? why : undefined,
      starts: offered.starts,
      merges,
      ...(flattens && mergeChanges.length > 0 && ctx.canRewrite
        ? {
            mergeChanges: mergeChanges.map((commit) => ({
              ...commit.fromMerge!,
              sha: commit.sha,
              parent: commit.parents[0]!,
              subject: commit.subject,
            })),
          }
        : {}),
      ...(simulation?.differing ? { differing: simulation.differing } : {}),
      movable: others.map((ref) => ref.short),
      options: { updateRefs, keepMerges },
    };
  }
  // Nothing moves when only a command runs on the commits a branch has after its target.
  if (!stays)
    b.changes.push({
      ref: ctx.head.branch ? `refs/heads/${ctx.head.branch}` : 'HEAD',
      from: head,
      ...(replay === 0 && !keepsChanges
        ? { to: onto }
        : { toNew: plural(replay + (keepsChanges ? mergeChanges.length : 0), 'rebased commit') }),
    });
  if (keepsChanges)
    // Without the “rebase” of the command, which runs the same whatever its arguments are.
    b.rewrite = { range: known!, entries, args: args.slice(1), exec, plain: true };
  b.flattens = flattens && (known ? staysInPlace(known) : contained);
  for (const ref of updateRefs && !stays ? others : [])
    b.changes.push({ ref: ref.name, from: ref.target, toNew: 'its rebased commit' });
  return title;
}

/** How many replayed commits are looked at for other branches pointing at them. */
const MAX_REPLAYED = 2000;

/** How many of a rebase's commits its review lists, to choose where it starts. */
const MAX_PREVIEW = 200;

/** The commits the target lacks, newest first, with those the start leaves out marked. */
async function rebasePreview(
  ctx: PlanContext,
  head: string,
  onto: string,
  resolved: ResolvedStart,
  startLabel: string,
): Promise<Pick<RebasePreview, 'mergeBase' | 'start' | 'leftOut' | 'commits' | 'total'>> {
  const options = { readOnly: true, background: true, label: 'Commits to rebase' } as const;
  const lacking = revisions(head, `^${onto}`);
  const [total, listed, replayed] = await Promise.all([
    count(ctx.repo, ['--no-merges', ...lacking]),
    ctx.repo.git(
      [
        'log',
        '--no-merges',
        '--topo-order',
        '-z',
        `--max-count=${MAX_PREVIEW}`,
        '--format=%H%x00%P%x00%s',
        ...lacking,
      ],
      options,
    ),
    resolved.start
      ? ctx.repo
          .git(
            [
              'rev-list',
              '--no-merges',
              `--max-count=${MAX_PREVIEW}`,
              ...revisions(head, `^${resolved.start.sha}`),
            ],
            options,
          )
          .then((result) => new Set(result.stdout.split('\n').filter(Boolean)))
      : undefined,
  ]);
  const fields = listed.stdout.split('\0');
  const commits: RebasePreview['commits'][number][] = [];
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const sha = fields[i]!.trim();
    const parent = fields[i + 1]!.split(' ').find(Boolean);
    commits.push({
      sha,
      subject: fields[i + 2]!,
      ...(parent ? { parent } : {}),
      ...(replayed && !replayed.has(sha) ? { out: true as const } : {}),
    });
  }
  return {
    mergeBase: resolved.mergeBase,
    start: resolved.start && { sha: resolved.base!, rev: startLabel },
    leftOut: resolved.leftOut,
    commits,
    total,
  };
}

/**
 * How a rebase that lays merges out in a straight line goes: its commits replayed one by one, as
 * the history editor's dry run does.
 */
async function predictReplay(
  repo: Repository,
  range: Range,
  entries: readonly RewriteEntry[],
  prefer: ReplayOptions['prefer'],
): Promise<{ conflicts: OperationPlan['conflicts']; differing?: FileList } | undefined> {
  try {
    const simulation = await simulateRewrite(repo, range, entries, new SimulationCache(), undefined, prefer);
    if (!simulation.supported) return undefined;
    const conflict = simulation.steps.find((step) => step.status === 'conflict');
    return {
      conflicts: { predicted: !!conflict, files: [...(conflict?.files ?? [])] },
      differing: simulation.differing,
    };
  } catch {
    // Only a prediction: without it the rebase runs all the same.
    return undefined;
  }
}
