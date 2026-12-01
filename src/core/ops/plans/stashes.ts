/*
 * Plans that take a stash somewhere else than back into the working tree: a branch from it.
 */

import type { Operation } from '../../../shared/operations';
import { readStashPaths } from '../../repo/stash';
import type { PlanBuilder, PlanContext } from '../planner';
import { changesInTheWay, nameProblem } from './branches';
import { findStash, stashLabel } from './changes';
import { describePaths, dirtyCount, protectIgnored, short } from './common';

/**
 * A branch from a stash (`git stash branch`): created at the commit the stash was made on, where
 * its changes always apply, and checked out; the stash's changes come back there and it leaves
 * the list. Undo takes all of that back.
 */
export async function planStashBranch(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'stashBranch' }>,
  b: PlanBuilder,
) {
  const name = op.name;
  // Until a name is typed, the sheet says what will happen without one.
  const named = name !== '';
  const entry = await findStash(ctx, op.stash, b);
  if (!entry) return named ? `Create branch ${name} from a stash` : 'Create a branch from a stash';
  const problem = nameProblem(name, 'branch');
  if (problem) b.block(problem, { field: 'name', missing: !named });
  else if (ctx.state.refs[`refs/heads/${name}`])
    b.block(`A branch named ${name} already exists.`, { field: 'name' });
  const tree = ctx.workingTree;
  const ref = `stash@{${entry.index}}`;
  const where = named ? name : 'the new branch';
  const from = ctx.head.branch ?? short(ctx.head.sha);
  b.command(
    ['stash', 'branch', name, ref],
    `Create ${named ? name : 'the branch'} at ${short(entry.base)}, the commit ${ref} was made on, and switch to it; bring the stash’s changes back there, staged as they were; then remove it from the stash list (it stays if they cannot be brought back).`,
  );
  if (tree.conflicted > 0) b.block('Resolve the conflicts first.');
  else if (dirtyCount(tree) + tree.untracked > 0) {
    // Like any switch, it takes uncommitted changes along, unless the commit it goes to has
    // other versions of those files; then the stash's own changes need their files untouched.
    const [switching, paths, changes] = await Promise.all([
      entry.base === ctx.head.sha ? Promise.resolve<string[]>([]) : changesInTheWay(ctx, entry.base),
      readStashPaths(ctx.repo, entry),
      ctx.worktreeChanges(),
    ]);
    const touched = new Set([...paths.changed, ...paths.untracked]);
    const mine = [...changes.staged, ...changes.unstaged, ...changes.untracked].flatMap((file) =>
      file.oldPath ? [file.path, file.oldPath] : [file.path],
    );
    const overlapping = [...new Set(mine.filter((path) => touched.has(path)))].filter(
      (path) => !switching.includes(path),
    );
    if (switching.length > 0)
      b.block(
        `Your uncommitted changes to ${describePaths(switching)} are in the way: ${short(entry.base)}, where the branch starts, has other versions of ${switching.length === 1 ? 'that file' : 'those files'}. Commit or stash them first.`,
      );
    if (overlapping.length > 0)
      b.block(
        `Your uncommitted changes to ${describePaths(overlapping)} are in the way: the stash changes ${overlapping.length === 1 ? 'that file' : 'those files'} too. Commit or stash them first.`,
      );
    if (switching.length + overlapping.length === 0)
      b.notice('info', `Your uncommitted changes come along to ${where} (nothing there is in their way).`);
  }
  if (entry.base !== ctx.head.sha) {
    b.notice(
      'info',
      `The stash was made on ${short(entry.base)}${entry.branch ? ` (${entry.branch})` : ''}. The branch starts there, so its changes come back exactly as they were stashed, whatever ${from} looks like now.`,
    );
    await protectIgnored(ctx, b, ctx.head.sha, entry.base);
  }
  b.notice(
    'info',
    `Undo deletes ${where}, goes back to ${from} and puts the stash back where it was on the list.`,
  );
  if (named) {
    b.changes.push({ ref: 'HEAD', from, to: name });
    b.changes.push({ ref: `refs/heads/${name}`, to: entry.base });
  }
  b.snapshot = true;
  b.exactUndo = true;
  b.stash = { target: { index: entry.index, sha: entry.sha, subject: entry.subject }, removes: true };
  return `Create ${named ? `branch ${name}` : 'a branch'} from ${stashLabel(entry)}`;
}
