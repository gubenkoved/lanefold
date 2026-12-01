import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { RepoData } from '../../src/core/repo/repoData';
import type { Operation } from '../../src/shared/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

describe('a branch from a stash (real git)', () => {
  let test: TestRepo;
  let data: RepoData;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];
  let base: string;

  beforeEach(async () => {
    test = await TestRepo.create();
    base = await test.commit('base', { files: { 'a.txt': 'a\n', 'b.txt': 'b\n' } });
    ({ data, ops, run, dispose } = await openOps(test));
  });

  afterEach(() => dispose());

  const read = (file: string) => readFile(join(test.path, file), 'utf8');
  const status = () => test.git('status', '--porcelain=v1', '--untracked-files=all');
  const stashes = () => test.git('stash', 'list', '--format=%gd %gs');
  const branches = () => test.git('branch', '--format=%(refname:short)');
  const current = () => test.git('rev-parse', '--abbrev-ref', 'HEAD');

  /** Three stashes of a.txt; the middle one made on `base`, the others on later commits. */
  async function threeStashes(): Promise<void> {
    await test.write('a.txt', 'oldest\n');
    await test.git('stash', 'push', '-q', '-m', 'oldest');
    await test.write('a.txt', 'a staged\n');
    await test.git('add', 'a.txt');
    await test.write('b.txt', 'b edited\n');
    await test.git('stash', 'push', '-q', '-m', 'middle');
    await test.commit('later', { files: { 'a.txt': 'a later\n', 'c.txt': 'c\n' } });
    await test.write('c.txt', 'newest\n');
    await test.git('stash', 'push', '-q', '-m', 'newest');
  }

  it('creates the branch where the stash was made, with its changes staged as they were; Undo puts everything back', async () => {
    await threeStashes();
    const head = await test.rev('HEAD');
    const list = await data.stashList();
    const middle = list[1]!;
    expect(middle).toMatchObject({ message: 'middle', base });

    const plan = await ops.plan({ kind: 'stashBranch', stash: middle.sha, name: 'rescue' });
    expect(plan.title).toBe('Create branch rescue from stash@{1} “middle”');
    expect(plan.action).toBe('Create branch');
    expect(plan.commands.map((command) => command.args)).toEqual([
      ['stash', 'branch', 'rescue', 'stash@{1}'],
    ]);
    expect(plan.changes).toEqual([
      { ref: 'HEAD', from: 'main', to: 'rescue' },
      { ref: 'refs/heads/rescue', to: base },
    ]);
    expect(plan.blocked).toBeFalsy();
    expect(plan.destructive).toBe(false);
    expect(plan.notices.map((notice) => notice.text).join('\n')).toMatch(
      /Undo deletes rescue, goes back to main/,
    );

    const result = await ops.execute(plan.id);
    expect(result).toMatchObject({
      status: 'done',
      outcome: 'Created branch rescue from stash@{1} “middle”',
      message: 'Its changes are back there, uncommitted; the stash is off the list.',
    });
    expect(await current()).toBe('rescue');
    expect(await test.rev('rescue')).toBe(base);
    // What was staged is staged again (git stash branch applies with --index).
    expect(await status()).toBe('M  a.txt\n M b.txt');
    expect(await read('a.txt')).toBe('a staged\n');
    expect(await stashes()).toBe('stash@{0} On main: newest\nstash@{1} On main: oldest');

    expect(await ops.undo()).toMatchObject({ status: 'done' });
    expect(await current()).toBe('main');
    expect(await test.rev('HEAD')).toBe(head);
    expect(await branches()).toBe('main');
    expect(await status()).toBe('');
    expect(await read('a.txt')).toBe('a later\n');
    // Back where it was: between the two others, not on top.
    expect(await stashes()).toBe(
      'stash@{0} On main: newest\nstash@{1} On main: middle\nstash@{2} On main: oldest',
    );
    expect((await data.stashList()).map((stash) => stash.sha)).toEqual(list.map((stash) => stash.sha));
    // Like the other stash operations, it is not redone.
    expect(ops.undoInfo.redo).toBeUndefined();
  });

  it('brings back the untracked files a stash holds; Undo removes them, also where the branch gone back to has them', async () => {
    await test.write('b.txt', 'b edited\n');
    await test.write('notes/new.txt', 'untracked\n');
    await test.git('stash', 'push', '-q', '--include-untracked', '-m', 'with a new file');
    // main goes on to track a file of the same name.
    await test.commit('add notes', { files: { 'notes/new.txt': 'tracked on main\n' } });
    const [stash] = await data.stashList();
    expect(stash).toMatchObject({ untracked: true });

    expect((await run({ kind: 'stashBranch', stash: stash!.sha, name: 'topic' })).status).toBe('done');
    expect(await current()).toBe('topic');
    expect(await status()).toBe(' M b.txt\n?? notes/new.txt');
    expect(await read('notes/new.txt')).toBe('untracked\n');
    expect(await stashes()).toBe('');

    expect(await ops.undo()).toMatchObject({ status: 'done' });
    expect(await current()).toBe('main');
    expect(await branches()).toBe('main');
    expect(await status()).toBe('');
    expect(await read('notes/new.txt')).toBe('tracked on main\n');
    expect(await read('b.txt')).toBe('b\n');
    expect((await data.stashList()).map((entry) => entry.sha)).toEqual([stash!.sha]);
  });

  it('removes the untracked files of the stash on Undo when nothing has them', async () => {
    await test.write('new.txt', 'untracked\n');
    await test.write('a.txt', 'a edited\n');
    await test.git('stash', 'push', '-q', '--include-untracked');
    const [stash] = await data.stashList();
    await run({ kind: 'stashBranch', stash: stash!.sha, name: 'topic' });
    expect(await status()).toBe(' M a.txt\n?? new.txt');
    expect((await ops.undo()).status).toBe('done');
    expect(await status()).toBe('');
    expect(existsSync(join(test.path, 'new.txt'))).toBe(false);
    expect(await stashes()).toMatch(/^stash@\{0\} WIP on main: [0-9a-f]+ base$/);
  });

  it('takes uncommitted changes that are in nothing’s way along, and Undo brings them back exactly', async () => {
    await test.write('a.txt', 'a stashed\n');
    await test.git('stash', 'push', '-q', '-m', 'only a');
    await test.commit('later', { files: { 'c.txt': 'c\n' } });
    // Unrelated to the stash, and the same on both commits: staged, unstaged and untracked.
    await test.write('b.txt', 'b mine\n');
    await test.git('add', 'b.txt');
    await test.write('b.txt', 'b mine, edited again\n');
    await test.write('mine.txt', 'mine\n');
    const before = await status();
    expect(before).toBe('MM b.txt\n?? mine.txt');
    const [stash] = await data.stashList();

    const plan = await ops.plan({ kind: 'stashBranch', stash: stash!.sha, name: 'topic' });
    expect(plan.blocked).toBeFalsy();
    expect(plan.notices.map((notice) => notice.text)).toContain(
      'Your uncommitted changes come along to topic (nothing there is in their way).',
    );
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await current()).toBe('topic');
    expect(await status()).toBe(' M a.txt\nMM b.txt\n?? mine.txt');

    expect((await ops.undo()).status).toBe('done');
    expect(await current()).toBe('main');
    expect(await status()).toBe(before);
    expect(await read('b.txt')).toBe('b mine, edited again\n');
    expect(await test.git('show', ':b.txt')).toBe('b mine');
    expect(await read('a.txt')).toBe('a\n');
    expect(await stashes()).toBe('stash@{0} On main: only a');
  });

  it('is blocked, saying why, when uncommitted changes are in the way', async () => {
    await test.write('a.txt', 'a stashed\n');
    await test.write('new.txt', 'stashed new file\n');
    await test.git('stash', 'push', '-q', '--include-untracked', '-m', 'a and a new file');
    await test.commit('later', { files: { 'b.txt': 'b later\n' } });
    const [stash] = await data.stashList();
    const blocked = async () => {
      const plan = await ops.plan({ kind: 'stashBranch', stash: stash!.sha, name: 'topic' });
      expect(plan.blocked).toBe(true);
      return plan.notices
        .filter((notice) => notice.level === 'danger')
        .map((notice) => notice.text)
        .join('\n');
    };

    // In the way of the switch: the commit the branch starts at has another b.txt.
    await test.write('b.txt', 'b mine\n');
    expect(await blocked()).toMatch(/changes to b\.txt are in the way: [0-9a-f]{8}, where the branch starts/);
    await test.git('checkout', '-q', '--', 'b.txt');

    // In the way of the stash's own changes: a file it changes, and one it holds untracked.
    await test.write('a.txt', 'a mine\n');
    expect(await blocked()).toMatch(/changes to a\.txt are in the way: the stash changes that file too/);
    await test.git('add', 'a.txt');
    expect(await blocked()).toMatch(/changes to a\.txt are in the way/);
    await test.git('reset', '-q', '--hard');
    await test.write('new.txt', 'mine\n');
    expect(await blocked()).toMatch(/changes to new\.txt are in the way/);

    // Nothing ran, and a blocked plan is refused.
    const plan = await ops.plan({ kind: 'stashBranch', stash: stash!.sha, name: 'topic' });
    expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused' });
    expect(await branches()).toBe('main');
    expect(await stashes()).toBe('stash@{0} On main: a and a new file');
    expect(await read('new.txt')).toBe('mine\n');
  });

  it('asks for a name that will do, and for a stash that is still there', async () => {
    await test.write('a.txt', 'a stashed\n');
    await test.git('stash', 'push', '-q');
    await test.branch('taken');
    const [stash] = await data.stashList();
    const notice = async (operation: Operation) => {
      const plan = await ops.plan(operation);
      expect(plan.blocked).toBe(true);
      return plan.notices.find((entry) => entry.level === 'danger')!;
    };
    const named = (name: string): Operation => ({ kind: 'stashBranch', stash: stash!.sha, name });
    expect(await notice(named(''))).toMatchObject({ field: 'name', missing: true });
    expect((await ops.plan(named(''))).title).toMatch(/^Create a branch from stash@\{0\} \(WIP on main\)$/);
    expect(await notice(named('bad name'))).toMatchObject({ field: 'name' });
    expect(await notice(named('taken'))).toMatchObject({
      field: 'name',
      text: 'A branch named taken already exists.',
    });
    expect(await notice({ kind: 'stashBranch', stash: 'f'.repeat(40), name: 'topic' })).toMatchObject({
      text: 'That stash is no longer on the stash list.',
    });
  });

  it('is refused when the stash list moved since planning', async () => {
    await test.write('a.txt', 'first\n');
    await test.git('stash', 'push', '-q', '-m', 'first');
    const [first] = await data.stashList();
    const plan = await ops.plan({ kind: 'stashBranch', stash: first!.sha, name: 'topic' });
    await test.write('b.txt', 'second\n');
    await test.git('stash', 'push', '-q', '-m', 'made elsewhere');
    expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
    expect(await branches()).toBe('main');
    expect(await stashes()).toBe('stash@{0} On main: made elsewhere\nstash@{1} On main: first');
  });

  it('says what is left when git gives up half-way, and Undo takes the branch back', async () => {
    await test.write('a.txt', 'a stashed\n');
    await test.git('stash', 'push', '-q', '-m', 'only a');
    const [stash] = await data.stashList();
    const plan = await ops.plan({ kind: 'stashBranch', stash: stash!.sha, name: 'topic' });
    expect(plan.blocked).toBeFalsy();
    // Edited after the review: git switches to the new branch, then finds the file in the way.
    await test.write('a.txt', 'a edited since\n');
    const result = await ops.execute(plan.id);
    expect(result.status).toBe('failed');
    expect(result.message).toMatch(
      /^topic was created and checked out, but the stash’s changes are not back \(it stays on the list\)\. /,
    );
    expect(await current()).toBe('topic');
    expect(await stashes()).toBe('stash@{0} On main: only a');
    expect(await read('a.txt')).toBe('a edited since\n');

    expect(result.entry).toBeDefined();
    expect((await ops.undo(result.entry!.id)).status).toBe('done');
    expect(await current()).toBe('main');
    expect(await branches()).toBe('main');
    expect(await read('a.txt')).toBe('a edited since\n');
    expect(await stashes()).toBe('stash@{0} On main: only a');
  });

  it('starts from a detached HEAD too, and Undo goes back to that commit', async () => {
    await test.write('a.txt', 'a stashed\n');
    await test.git('stash', 'push', '-q');
    const later = await test.commit('later');
    await test.git('checkout', '-q', '--detach', later);
    const [stash] = await data.stashList();
    await run({ kind: 'stashBranch', stash: stash!.sha, name: 'topic' });
    expect(await current()).toBe('topic');
    expect((await ops.undo()).status).toBe('done');
    expect(await current()).toBe('HEAD');
    expect(await test.rev('HEAD')).toBe(later);
    expect(await branches()).not.toContain('topic');
    expect((await data.stashList()).map((entry) => entry.sha)).toEqual([stash!.sha]);
  });

  it('refuses to undo when files changed since, and changes nothing', async () => {
    await test.write('a.txt', 'a stashed\n');
    await test.git('stash', 'push', '-q');
    const [stash] = await data.stashList();
    await run({ kind: 'stashBranch', stash: stash!.sha, name: 'topic' });
    await test.write('b.txt', 'work on the new branch\n');
    expect(await ops.undo()).toMatchObject({ status: 'refused', errorKind: 'dirtyWorkTree' });
    expect(await current()).toBe('topic');
    expect(await read('b.txt')).toBe('work on the new branch\n');
    expect(await stashes()).toBe('');
  });

  it('puts a dropped or popped stash back where it was, too', async () => {
    await threeStashes();
    const list = await data.stashList();
    await run({ kind: 'stashDrop', stash: list[2]!.sha });
    expect(await stashes()).toBe('stash@{0} On main: newest\nstash@{1} On main: middle');
    expect((await ops.undo()).status).toBe('done');
    expect((await data.stashList()).map((stash) => stash.sha)).toEqual(list.map((stash) => stash.sha));

    // A stash made since stays on top: the one put back goes under it, above the older ones.
    await run({ kind: 'stashDrop', stash: list[1]!.sha });
    await test.write('b.txt', 'made since\n');
    await test.git('stash', 'push', '-q', '-m', 'made since');
    expect((await ops.undo()).status).toBe('done');
    expect(await stashes()).toBe(
      [
        'stash@{0} On main: made since',
        'stash@{1} On main: newest',
        'stash@{2} On main: middle',
        'stash@{3} On main: oldest',
      ].join('\n'),
    );
  });
});
