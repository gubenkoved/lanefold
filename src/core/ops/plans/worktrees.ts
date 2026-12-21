/*
 * Plans for linked worktrees: add, remove and prune.
 */

import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import type { WorktreeInfo } from '../../../shared/models';
import type { Operation } from '../../../shared/operations';
import { filePaths, validateRefName } from '../../git/args';
import { parseStatus } from '../../parsers/status';
import { isSafeSubmodulePath, parseGitlinks, parseSubmoduleConfig } from '../../parsers/submodules';
import { readWorktrees } from '../../repo/worktrees';
import type { PlanBuilder, PlanContext } from '../planner';
import { worktreeFingerprint, worktreeIdentity } from '../worktreeReview';
import { describePaths, findRef, plural, resolveCommit, short } from './common';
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
  if (tree.prunable && !existsSync(folder))
    return { changed: [], untracked: [], ignored: [], submodules: [], identity, signature: identity };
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

export async function planRemoveWorktree(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'removeWorktree' }>,
  b: PlanBuilder,
) {
  const title = `Remove the worktree ${op.path}`;
  const tree = (await readWorktrees(ctx.repo)).find(
    (candidate) => resolvePath(candidate.path) === resolvePath(op.path),
  );
  if (!tree) {
    b.block(`${op.path} is not a worktree of this repository.`, { final: true });
    return title;
  }
  if (tree.main) b.block('The main worktree cannot be removed.', { final: true });
  else if (tree.current) b.block('This window has that worktree open.', { final: true });
  else if (tree.locked) b.block(`It is locked (${tree.locked}).`, { final: true });
  b.risk('Deletes a folder');
  const name = tree.branch ? `Remove the worktree of ${tree.branch}` : title;
  if (b.blocked) return name;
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
    const stale = 'The worktree changed or could not be checked. Review it again before removing it.';
    try {
      if ((await worktreeIdentity(tree)) !== identity) return stale;
      if ((await worktreeFingerprint(tree.path, signature, paths)) !== fingerprint) return stale;
      const current = (await readWorktrees(ctx.repo)).find((candidate) => candidate.path === tree.path);
      if (!current || current.main || current.current || current.locked) return stale;
      const now = await inspectWorktree(ctx, current);
      return now?.signature === signature ? undefined : stale;
    } catch {
      return stale;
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
  b.notice(
    'warning',
    `The folder is deleted. ${tree.branch ? `The branch ${tree.branch} and its commits stay.` : 'Its commits stay.'}`,
  );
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

export async function planPruneWorktrees(ctx: PlanContext, b: PlanBuilder) {
  const stale = (await readWorktrees(ctx.repo)).filter((tree) => tree.prunable);
  if (stale.length === 0) b.block('Every worktree still has its folder: nothing to prune.', { final: true });
  b.command(
    ['worktree', 'prune'],
    `Forget ${plural(stale.length, 'worktree')} whose folder${stale.length === 1 ? ' is' : 's are'} gone.`,
  );
  return 'Prune worktrees';
}
