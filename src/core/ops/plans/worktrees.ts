/*
 * Plans for linked worktrees: add, remove and forget.
 */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import type { WorktreeInfo } from '../../../shared/models';
import { isObjectId } from '../../../shared/oid';
import type { Operation } from '../../../shared/operations';
import { filePaths, validateRefName } from '../../git/args';
import { parseStatus } from '../../parsers/status';
import { isSafeSubmodulePath, parseGitlinks, parseSubmoduleConfig } from '../../parsers/submodules';
import { readWorktrees } from '../../repo/worktrees';
import type { PlanBuilder, PlanContext } from '../planner';
import { inspectMissingWorktree, worktreeFingerprint, worktreeIdentity } from '../worktreeReview';
import { describePaths, findRef, orphanedCommits, plural, resolveCommit, short } from './common';
import { listOf } from './remotes';
import { CLEAN_LISTED } from './tidy';

export async function planAddWorktree(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'addWorktree' }>,
  b: PlanBuilder,
) {
  const name = op.branch ?? op.newBranch;
  const title = name ? `Open ${name} in a new worktree` : 'New worktree';
  const folder = op.path.trim();
  if (!folder) {
    b.block('Choose a folder for the new worktree.', { field: 'path', missing: true });
    return title;
  }
  const full = resolvePath(ctx.repo.root, folder);
  if (existsSync(full) && readdirSync(full).length > 0)
    b.block(`${full} already exists and is not empty.`, { field: 'path' });
  const worktrees = await readWorktrees(ctx.repo);
  if (op.branch) {
    if (!findRef(ctx, op.branch, 'branch')) {
      b.block(`There is no branch named ${op.branch}.`, { final: true });
      return title;
    }
    const elsewhere = worktrees.find((tree) => tree.branch === op.branch);
    if (elsewhere) {
      b.block(`${op.branch} is already checked out in ${elsewhere.path}.`, { final: true });
      if (!elsewhere.current && !elsewhere.prunable) b.worktree = elsewhere.path;
    }
    b.command(['worktree', 'add', '--', folder, op.branch], `Check out ${op.branch} in “${full}”.`);
  } else if (op.newBranch) {
    const error = validateRefName(op.newBranch);
    if (error) b.block(`${error}.`, { field: 'newBranch' });
    else if (findRef(ctx, op.newBranch, 'branch'))
      b.block(`A branch named ${op.newBranch} already exists.`, { field: 'newBranch' });
    const at = await resolveCommit(ctx.repo, op.at ?? 'HEAD');
    if (!at) {
      b.block(`${op.at ?? 'HEAD'} is not a commit.`, { final: true });
      return title;
    }
    b.command(
      ['worktree', 'add', '-b', op.newBranch, '--', folder, at],
      `Create ${op.newBranch} at ${short(at)} and check it out in “${full}”.`,
      [['-b', 'create the branch']],
    );
  } else {
    if (op.newBranch !== undefined)
      b.block('Enter a name for the new branch.', { field: 'newBranch', missing: true });
    else b.block('Choose a branch to check out there.', { final: true });
    return title;
  }
  b.notice('info', 'The folder shares this repository: commits and branches made there show up here too.');
  return title;
}

const READ = { readOnly: true, background: true, label: 'What is in the worktree' } as const;

/** Inspect the linked worktree independently of the user's status display preferences. */
async function inspectWorktree(ctx: PlanContext, tree: WorktreeInfo) {
  const folder = tree.path;
  const identity = await worktreeIdentity(tree);
  const status = await ctx.repo.git(
    ['-C', folder, 'status', '--porcelain=v2', '-z', '--untracked-files=normal', '--ignore-submodules=none'],
    READ,
  );
  const ignored = await ctx.repo.git(
    ['-C', folder, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'],
    READ,
  );
  // Git can skip an unreadable directory with a warning and still exit successfully.
  if (/could not open directory/i.test(status.stderr + ignored.stderr)) return undefined;
  const declared = existsSync(join(folder, '.gitmodules'))
    ? parseSubmoduleConfig(
        (
          await ctx.repo.git(
            ['-C', folder, 'config', '--file', '.gitmodules', '-z', '--get-regexp', '^submodule\\.'],
            {
              ...READ,
              okExitCodes: [0, 1],
            },
          )
        ).stdout,
      )
        .map((entry) => entry.path)
        .filter(isSafeSubmodulePath)
    : [];
  const links =
    declared.length > 0
      ? parseGitlinks(
          (await ctx.repo.git(['-C', folder, 'ls-files', '--stage', '-z', ...filePaths(...declared)], READ))
            .stdout,
        )
      : new Map<string, unknown>();
  const submodules = [...links.keys()].filter((path) => existsSync(join(folder, path, '.git')));
  const inSubmodule = new Set(submodules);
  const entries = parseStatus(status.stdout).entries;
  const hidden = ignored.stdout.split('\0').filter(Boolean);
  // A dirty submodule stays 'dirty' across changes to its own HEAD and index.
  const state = [identity, status.stdout, ignored.stdout];
  for (const path of submodules) {
    const sub = await ctx.repo.git(
      [
        '-C',
        join(folder, path),
        'status',
        '--porcelain=v2',
        '--branch',
        '-z',
        '--ignore-submodules=none',
        '--untracked-files=normal',
      ],
      READ,
    );
    if (/could not open directory/i.test(sub.stderr)) return undefined;
    state.push(path, sub.stdout);
  }
  return {
    identity,
    signature: createHash('sha256').update(JSON.stringify(state)).digest('hex'),
    changed: entries
      .filter(
        (entry) => entry.kind !== 'untracked' && entry.kind !== 'ignored' && !inSubmodule.has(entry.path),
      )
      .map((entry) => entry.path),
    untracked: entries.filter((entry) => entry.kind === 'untracked').map((entry) => entry.path),
    ignored: hidden,
    submodules,
  };
}

/** “1 untracked file”, “2 untracked folders”, “1 untracked file and 1 folder”. */
function untrackedCount(paths: readonly string[]): string {
  const folders = paths.filter((path) => path.endsWith('/')).length;
  const files = paths.length - folders;
  if (folders === 0) return plural(files, 'untracked file');
  if (files === 0) return plural(folders, 'untracked folder');
  return `${plural(files, 'untracked file')} and ${plural(folders, 'folder')}`;
}

// --all would also count detached worktree HEADs and Lanefold's private snapshots.
// Only branches, remote-tracking branches and tags count as keeping these commits.
async function detachedCommits(ctx: PlanContext, tree: WorktreeInfo, missingIdentity?: string) {
  if (tree.branch) return undefined;
  if (!isObjectId(tree.head)) throw new Error('Missing worktree HEAD');
  const commits = await orphanedCommits(ctx.repo, [tree.head], [], []);
  if (!commits.length) return undefined;
  const review = createHash('sha256')
    .update(missingIdentity ?? (await worktreeIdentity(tree)))
    .update(commits.sort().join('\n'))
    .digest('hex');
  return { head: tree.head, count: commits.length, review };
}

const STALE = 'The worktree changed or could not be checked. Review it again before removing it.';

/** Saving the tip and deleting the folder are two separate decisions and commands. */
async function reviewDetached(
  ctx: PlanContext,
  tree: WorktreeInfo,
  decision: Extract<Operation, { kind: 'removeWorktree' }>['detached'],
  b: PlanBuilder,
  missingIdentity?: string,
): Promise<boolean> {
  const detached = await detachedCommits(ctx, tree, missingIdentity).catch(() => null);
  if (detached === null) {
    b.block('Cannot verify which commits this worktree keeps. Check its HEAD before removing it.', {
      final: true,
    });
    return false;
  }
  if (decision && (!detached || decision.review !== detached.review)) {
    b.block(STALE, { final: true });
    return false;
  }
  if (!detached) return true;
  const { head, count, review } = detached;
  b.orphaned = count;
  b.detachedReview = review;
  const discard = decision && 'discard' in decision && decision.discard === true;
  const level = discard ? 'danger' : 'warning';
  const loss = `${tree.prunable ? 'Forgetting' : 'Removing'} this worktree could lose ${plural(count, 'commit')}.`;
  const detail = `No branch or tag contains the latest commit (${short(head)}).`;
  if (tree.prunable) b.notice(level, `${loss} ${detail}`);
  else b.notice(level, loss, detail);
  if (discard) return true;

  b.action = 'Create branch first';
  b.notice(
    'info',
    tree.prunable
      ? 'Save on a branch without switching. You can then decide whether to forget this worktree.'
      : 'Creating a branch keeps the commits without switching branches. You’ll review removal separately.',
  );
  const branch = decision && 'branch' in decision ? decision.branch : '';
  const error = validateRefName(branch);
  if (!branch) b.block('Enter a branch name to keep these commits.', { field: 'name', missing: true });
  else if (error) b.block(`${error}.`, { field: 'name' });
  else if (ctx.state.refs[`refs/heads/${branch}`])
    b.block(`A branch named ${branch} already exists.`, { field: 'name' });
  else {
    b.command(['branch', branch, head], `Create ${branch} at ${short(head)}. The worktree stays registered.`);
    b.changes.push({ ref: `refs/heads/${branch}`, to: head });
    b.outcome = `Created branch ${branch}`;
    b.doneMessage = `${branch} keeps ${plural(count, 'commit')} at ${short(head)}.`;
    b.recheck = async () => {
      try {
        const current = (await readWorktrees(ctx.repo)).find((t) => t.path === tree.path);
        if (!current) return STALE;
        if (missingIdentity) {
          const now = await inspectMissingWorktree(ctx.repo, current);
          if (!now || now.staged || now.identity !== missingIdentity) return STALE;
        }
        if ((await detachedCommits(ctx, current, missingIdentity))?.review === review) return undefined;
      } catch {
        // A missing or unreadable worktree invalidates the branch choice too.
      }
      return STALE;
    };
  }
  return false;
}

export async function planRemoveWorktree(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'removeWorktree' }>,
  b: PlanBuilder,
) {
  const title = op.missing ? 'Forget missing worktree' : `Remove the worktree ${op.path}`;
  const matches = (await readWorktrees(ctx.repo)).filter(
    (candidate) => resolvePath(candidate.path) === resolvePath(op.path),
  );
  const tree = matches[0];
  if (matches.length > 1) {
    b.block('Multiple worktrees are registered at this path. Repair the registrations before continuing.', {
      final: true,
    });
    return title;
  }
  if (!tree) {
    b.block(`${op.path} is not a worktree of this repository.`, { final: true });
    return title;
  }
  if (tree.main) b.block('The main worktree cannot be removed.', { final: true });
  else if (tree.current) b.block('This window has that worktree open.', { final: true });
  else if (tree.locked) b.block(`It is locked (${tree.locked}).`, { final: true });
  else if (!!tree.prunable !== !!op.missing)
    b.block('The folder changed. Refresh the worktree list and choose the worktree again.', { final: true });
  if (op.missing) {
    if (!b.blocked) await planForget(ctx, tree, op.detached, b);
    return title;
  }
  const name = tree.branch ? `Remove the worktree of ${tree.branch}` : 'Remove detached worktree';
  if (b.blocked) return name;
  if (!(await reviewDetached(ctx, tree, op.detached, b))) return name;
  b.risk(b.detachedReview ? 'Discards commits' : 'Deletes a folder');
  const contents = await inspectWorktree(ctx, tree).catch(() => undefined);
  const paths = contents
    ? [...contents.changed, ...contents.untracked, ...contents.ignored, ...contents.submodules]
    : [];
  const fingerprint =
    contents && (await worktreeFingerprint(tree.path, contents.signature, paths).catch(() => undefined));
  if (!contents || !fingerprint) {
    b.block(
      `Cannot check which files would be deleted in ${tree.path}. Check the worktree with git status and try again.`,
      { final: true },
    );
    return name;
  }
  const { changed, untracked, submodules, ignored, identity, signature } = contents;
  // Check the reviewed files first. A large folder can take time to read, so
  // check the worktree registration, HEAD, index and file list again last.
  b.recheck = async () => {
    try {
      if ((await worktreeIdentity(tree)) !== identity) return STALE;
      if ((await worktreeFingerprint(tree.path, signature, paths)) !== fingerprint) return STALE;
      const current = (await readWorktrees(ctx.repo)).find((candidate) => candidate.path === tree.path);
      if (!current || current.main || current.current || current.locked) return STALE;
      const now = await inspectWorktree(ctx, current);
      if (now?.signature !== signature) return STALE;
      // Fetch and prune can move remote-tracking refs outside the journal.
      if ((await detachedCommits(ctx, current))?.review !== b.detachedReview) return STALE;
      return undefined;
    } catch {
      return STALE;
    }
  };
  const files = changed.length + untracked.length;
  const needsForce = files + submodules.length > 0;
  if (needsForce) {
    const all = [...changed, ...untracked, ...submodules.map((path) => `${path}/`)];
    const listed = all.slice(0, CLEAN_LISTED);
    b.cleanPreview = {
      fingerprint,
      entries: listed,
      total: all.length,
      changed: changed.filter((path) => listed.includes(path)),
      submodules: submodules.map((path) => `${path}/`).filter((path) => listed.includes(path)),
    };
    const what = [
      changed.length > 0 ? `uncommitted changes to ${describePaths(changed)}` : '',
      untracked.length > 0 ? untrackedCount(untracked) : '',
    ]
      .filter(Boolean)
      .join(', and ');
    const subs = `${submodules.length === 1 ? 'the submodule' : 'the submodules'} ${listOf(submodules, 3)}`;
    const them = files === 1 ? 'it' : 'them';
    if (!op.force) {
      b.block(
        files > 0
          ? `It has ${what}${submodules.length > 0 ? `, and ${subs} checked out` : ''}. Move or save ${them} elsewhere before removing the worktree.`
          : `It has ${subs} checked out: git removes it only when forced, and ${submodules.length === 1 ? 'its repository goes' : 'their repositories go'} with it.`,
      );
    } else {
      b.risk('Discards changes');
      if (files > 0)
        b.notice(
          'danger',
          `Its ${what} ${files === 1 ? 'is' : 'are'} deleted with the folder, and Undo cannot bring ${them} back.`,
        );
      if (submodules.length > 0)
        b.notice(
          'danger',
          `${subs[0]!.toUpperCase()}${subs.slice(1)} ${submodules.length === 1 ? 'goes' : 'go'} with it, with ${submodules.length === 1 ? 'its repository' : 'their repositories'}: commits made there and not pushed are lost.`,
        );
    }
  }
  if (needsForce && op.force) {
    b.command(
      ['worktree', 'remove', '--force', '--', tree.path],
      `Delete the folder ${tree.path}, changes and all, and forget the worktree.`,
      [
        [
          '--force',
          `even with ${listOf(
            [
              changed.length > 0 ? 'uncommitted changes' : '',
              untracked.length > 0 ? 'untracked files' : '',
              submodules.length > 0 ? 'submodules checked out' : '',
            ].filter(Boolean),
          )}`,
        ],
      ],
    );
    b.action = 'Force remove';
  } else {
    // Worktree removal itself runs status and otherwise also honors showUntrackedFiles=no.
    b.command(
      ['-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove', '--', tree.path],
      `Delete the folder ${tree.path} and forget the worktree.`,
      [['-c', 'check for untracked files even if hidden in git status']],
    );
  }
  if (!b.detachedReview) {
    const loss = 'The folder is deleted.';
    const kept = keptCommits(tree);
    // Keep file and submodule loss prominent when the folder contains local work.
    if (paths.length === 0) b.notice('warning', loss, kept);
    else b.notice('warning', `${loss} ${kept}`);
  }
  // git deletes ignored files without asking (an .env, local settings): say which.
  if (ignored.length > 0) {
    const shown = ignored.slice(0, 5).join(', ');
    b.notice(
      'danger',
      `Ignored files are deleted with it, and Undo cannot bring them back: ${shown}${ignored.length > 5 ? `, and ${ignored.length - 5} more` : ''}.`,
    );
  }
  return name;
}

function keptCommits(tree: WorktreeInfo): string {
  return tree.branch
    ? `The branch ${tree.branch} and its commits stay.`
    : `A branch or tag already contains ${short(tree.head)}.`;
}

// A repository-wide prune can also forget other worktrees, including newly missing ones.
async function planForget(
  ctx: PlanContext,
  tree: WorktreeInfo,
  decision: Extract<Operation, { kind: 'removeWorktree' }>['detached'],
  b: PlanBuilder,
) {
  const checked = await inspectMissingWorktree(ctx.repo, tree).catch(() => undefined);
  if (!checked || checked.staged) {
    b.block(
      checked?.staged
        ? 'Git still holds staged changes. Reconnect the worktree and save them before forgetting it.'
        : 'Cannot verify that the folder is missing and its Git index is clean. Check the folder and worktree registration first.',
      { final: true },
    );
    return;
  }
  if (!(await reviewDetached(ctx, tree, decision, b, checked.identity))) return;
  b.risk(b.detachedReview ? 'Discards commits' : 'No Undo');
  b.command(
    ['worktree', 'remove', '--', tree.path],
    'Forget only this worktree. Other worktrees stay registered.',
  );
  const undo = 'Undo cannot restore this worktree.';
  const reconnect = 'If you moved the folder or disconnected a drive, reconnect it instead.';
  if (b.detachedReview) {
    // The risk of losing commits already leads this review.
    b.notice('warning', `${reconnect} ${undo}`);
  } else {
    b.notice('warning', undo, reconnect);
    b.notice('info', keptCommits(tree));
  }
  b.recheck = async () => {
    try {
      const matches = (await readWorktrees(ctx.repo)).filter((t) => t.path === tree.path);
      const current = matches[0];
      if (matches.length !== 1 || !current || current.main || current.current || current.locked) return STALE;
      if ((await detachedCommits(ctx, current, checked.identity))?.review !== b.detachedReview) return STALE;
      const now = await inspectMissingWorktree(ctx.repo, current);
      return now && !now.staged && now.identity === checked.identity ? undefined : STALE;
    } catch {
      return STALE;
    }
  };
}
