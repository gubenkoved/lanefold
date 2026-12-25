import { chmod, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Operation } from '../../src/shared/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

const lines = (edits: Record<number, string> = {}) =>
  `${['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map((line, i) => edits[i] ?? line).join('\n')}\n`;

describe('uncommitted changes in the way of a switch (real git)', () => {
  let t: TestRepo;
  let h: OpsHarness;
  let base: string;

  beforeEach(async () => {
    t = await TestRepo.create();
    base = await t.commit('base', {
      files: {
        'a.txt': lines(),
        'b.txt': lines(),
        'c.txt': lines(),
        'gone.txt': 'gone\n',
        'old.txt': `old\n${lines()}`,
      },
    });
    await t.checkoutNew('topic');
    await t.commit('topic', {
      files: { 'a.txt': lines({ 6: 'SEVEN' }), 'b.txt': lines({ 0: 'ONE' }), 'new.txt': 'theirs\n' },
    });
    await t.checkout('main');
    h = await openOps(t);
  });
  afterEach(() => h.dispose());

  const read = (path: string) => readFile(join(t.path, path), 'utf8');
  const status = () => t.git('status', '--porcelain', '-uall');
  const branch = () => t.git('branch', '--show-current');
  const stashes = () => t.git('stash', 'list', '--format=%gs');
  /** All that uncommitted changes are: the index, entry by entry, and the files, untracked ones too. */
  async function everything() {
    const files = (await t.git('ls-files', '-z', '--cached', '--others', '--exclude-standard'))
      .split('\0')
      .filter(Boolean);
    const contents: Record<string, string> = {};
    for (const path of new Set(files)) contents[path] = await read(path).catch(() => '(not there)');
    return { status: await status(), index: await t.git('ls-files', '--stage'), contents };
  }
  /** Staged, staged and changed again, changed, deleted both ways, renamed, and new: 8 files. */
  async function work() {
    await t.write('a.txt', lines({ 0: 'staged' }));
    await t.git('add', 'a.txt');
    await t.write('a.txt', lines({ 0: 'staged', 2: 'and changed again' }));
    await t.write('b.txt', lines({ 3: 'changed' }));
    await rm(join(t.path, 'c.txt'));
    await t.git('rm', '-q', 'gone.txt');
    await t.git('mv', 'old.txt', 'renamed.txt');
    await t.write('added.txt', 'staged as new\n');
    await t.git('add', 'added.txt');
    await t.write('drafts/new.txt', 'untracked\n');
    await t.write('drafts/ünï cödé.txt', 'untracked too\n');
  }
  const to = { kind: 'checkout', target: 'topic' } as const;
  const newBranch = { kind: 'createBranch', name: 'fresh', at: 'topic', checkout: true } as const;

  describe('taken along', () => {
    it.each<[string, Operation, string]>([
      ['a checkout', to, 'topic'],
      ['a new branch', newBranch, 'fresh'],
    ])('are chosen to come with %s when they all fit, and do', async (_, operation, where) => {
      await work();
      const before = await everything();
      const refs = await t.git('for-each-ref');
      const plan = await h.ops.plan(operation);
      expect(plan.yourChanges).toEqual({
        from: 'main',
        onBranch: true,
        total: 8,
        conflicts: [],
        compare: [],
        stuck: [],
        way: 'take',
      });
      expect(plan.blocked).toBeFalsy();
      // It does not speak of conflicts that will not be.
      expect(JSON.stringify(plan.notices)).not.toContain('conflict');
      const result = await h.ops.execute(plan.id);
      expect(result.status, result.message).toBe('done');
      expect(await branch()).toBe(where);
      // Both edits in the file; what was staged still is.
      expect(await read('a.txt')).toBe(lines({ 0: 'staged', 2: 'and changed again', 6: 'SEVEN' }));
      expect(await status()).toBe(before.status);
      expect(await stashes()).toBe('');

      expect((await h.ops.undo()).status).toBe('done');
      expect(await branch()).toBe('main');
      expect(await everything()).toEqual(before);
      expect(await t.git('for-each-ref', '--exclude=refs/lanefold', '--exclude=refs/stash')).toBe(refs);
    });

    it('ask first where they would conflict, and name the files that then do', async () => {
      await t.write('a.txt', lines({ 6: 'mine' }));
      await t.write('b.txt', lines({ 3: 'fits' }));
      await t.write('c.txt', lines({ 3: 'is not in the way' }));
      const before = await everything();
      const plan = await h.ops.plan(to);
      expect(plan.yourChanges).toMatchObject({ total: 3, conflicts: ['a.txt'], way: undefined });
      expect(plan).toMatchObject({ blocked: true, notices: [] });
      expect((await h.ops.execute(plan.id)).status).toBe('refused');
      expect(await everything()).toEqual(before);

      const taken = await h.ops.plan({ ...to, carry: true });
      expect(taken.yourChanges).toMatchObject({ conflicts: ['a.txt'], way: 'take' });
      const result = await h.ops.execute(taken.id);
      expect(result).toMatchObject({ status: 'conflicts', conflicts: ['a.txt'] });
      expect((await h.ops.undo()).status).toBe('done');
      expect(await everything()).toEqual(before);
      const branched = await h.attempt({ ...newBranch, carry: true });
      expect(branched).toMatchObject({ status: 'conflicts', conflicts: ['a.txt'] });
      expect(branched.message).toMatch(/^Switched; your changes conflict with the new branch in 1 file\./);
      expect((await h.ops.undo()).status).toBe('done');
      expect(await everything()).toEqual(before);
    });

    it('foretell a conflict with a file that was deleted or renamed there', async () => {
      await t.checkout('topic');
      await t.git('rm', '-q', 'c.txt');
      await t.git('mv', 'old.txt', 'moved.txt');
      await t.git('commit', '-q', '-m', 'Delete and rename');
      await t.checkout('main');
      await t.write('c.txt', lines({ 1: 'mine' }));
      await t.write('old.txt', `old\n${lines({ 1: 'mine' })}`);
      expect((await h.ops.plan(to)).yourChanges).toMatchObject({ conflicts: ['c.txt'], way: undefined });
      const result = await h.run({ ...to, carry: true });
      expect(result).toMatchObject({ status: 'conflicts', conflicts: ['c.txt'] });
    });

    it('foretell without touching the files, the index or the stash list', async () => {
      await work();
      const before = await everything();
      const refs = await t.git('for-each-ref');
      await h.ops.plan(to);
      await h.ops.plan(newBranch);
      expect(await everything()).toEqual(before);
      expect(await t.git('for-each-ref')).toBe(refs);
      expect(await stashes()).toBe('');
    });

    it('choose nothing where this git cannot tell in advance', async () => {
      await t.write('a.txt', lines({ 0: 'mine' }));
      Object.assign(h.repo.runner.features, { mergeTreeWriteTree: false, mergeTreeMergeBase: false });
      const plan = await h.ops.plan(to);
      expect(plan.yourChanges).toMatchObject({ total: 1, way: undefined });
      expect(plan.yourChanges!.conflicts).toBeUndefined();
      expect(plan.blocked).toBe(true);
      expect((await h.run({ ...to, carry: true })).status).toBe('done');
    });

    it('ask about an untracked file the target has too, which is compared after a new branch as well', async () => {
      await t.write('new.txt', 'mine\n');
      const plan = await h.ops.plan(newBranch);
      expect(plan.yourChanges).toMatchObject({ compare: ['new.txt'], stuck: [], way: undefined });
      const result = await h.run({ ...newBranch, carry: true });
      expect(result.status, result.message).toBe('done');
      const review = await h.ops.checkoutReview(result.entry!.id);
      expect(review.files).toMatchObject([{ path: 'new.txt', local: 'mine\n', destination: 'theirs\n' }]);
      expect((await h.ops.undo()).status).toBe('done');
      expect(await read('new.txt')).toBe('mine\n');
      expect(await branch()).toBe('main');
      expect(await t.git('branch', '--list', 'fresh')).toBe('');
    });
  });

  describe('left behind', () => {
    it.each<[string, Operation, string]>([
      ['a checkout', to, 'topic'],
      ['a new branch', newBranch, 'fresh'],
    ])('stay in a stash after %s, and one Undo takes all of it back', async (_, operation, where) => {
      await t.write('older.txt', 'an older stash\n');
      await t.git('stash', 'push', '-q', '-u', '-m', 'older');
      await work();
      const before = await everything();
      const result = await h.run({ ...operation, leave: true } as Operation);
      expect(result).toMatchObject({
        status: 'done',
        message: 'Your changes to 8 files stay on main, in a stash.',
      });
      expect(await branch()).toBe(where);
      expect(await status()).toBe('');
      expect(await read('a.txt')).toBe(lines({ 6: 'SEVEN' }));
      expect(await stashes()).toBe(`On main: lanefold: left when switching to ${where}\nOn main: older`);

      const undone = await h.ops.undo();
      expect(undone.status, undone.message).toBe('done');
      expect(await branch()).toBe('main');
      expect(await everything()).toEqual(before);
      // The stash is off the list again, and the older one still on it.
      expect(await stashes()).toBe('On main: older');
      expect(await t.git('branch', '--list', 'fresh')).toBe('');
    });

    it('come back exactly as they were: staged, changed again, deleted, renamed and untracked', async () => {
      await work();
      const before = await everything();
      await h.run({ ...to, leave: true });
      await h.run({ kind: 'checkout', target: 'main' });
      const stash = await t.rev('refs/stash');
      const back = await h.run({ kind: 'stashApply', stash, pop: true, index: true });
      expect(back.status, back.message).toBe('done');
      expect(await everything()).toEqual(before);
      expect(await stashes()).toBe('');
    });

    it.runIf(process.platform !== 'win32')('come back with modes and links as well', async () => {
      await t.write('b.txt', lines({ 3: 'in the way' }));
      await chmod(join(t.path, 'c.txt'), 0o755);
      await symlink('a.txt', join(t.path, 'link'));
      await symlink('nowhere', join(t.path, 'staged-link'));
      await t.git('add', 'staged-link');
      const before = await everything();
      await h.run({ ...to, leave: true });
      await h.run({ kind: 'checkout', target: 'main' });
      await h.run({ kind: 'stashApply', stash: await t.rev('refs/stash'), pop: true, index: true });
      expect(await everything()).toEqual(before);
    });

    it('stay on the list when bringing them back conflicts, and Undo clears the conflict away', async () => {
      await work();
      const before = await everything();
      await h.run({ ...to, leave: true });
      await h.run({ kind: 'checkout', target: 'main' });
      // Meanwhile main moved on, in the same lines.
      await t.commit('elsewhere', { files: { 'b.txt': lines({ 3: 'other' }) } });
      const clean = await everything();
      const stash = await t.rev('refs/stash');
      const back = await h.attempt({ kind: 'stashApply', stash, pop: true, index: true });
      expect(back).toMatchObject({ status: 'conflicts', conflicts: ['b.txt'] });
      expect(await t.rev('refs/stash')).toBe(stash);
      expect((await h.ops.undo()).status).toBe('done');
      expect(await everything()).toEqual(clean);
      expect(await t.rev('refs/stash')).toBe(stash);
      // Nothing of them was lost: where they were made, they are as they were.
      await t.git('reset', '-q', '--hard', base);
      await h.run({ kind: 'stashApply', stash, pop: true, index: true });
      expect(await everything()).toEqual(before);
    });

    it('take an untracked file with them that the target has, or that cannot be compared', async () => {
      await t.write('new.txt', 'mine\n');
      await h.run({ ...to, leave: true });
      expect(await read('new.txt')).toBe('theirs\n');
      expect((await h.ops.undo()).status).toBe('done');
      expect(await read('new.txt')).toBe('mine\n');
      await rm(join(t.path, 'new.txt'));
      await t.write('new.txt/inside', 'a folder now\n');
      const plan = await h.ops.plan(to);
      expect(plan.yourChanges!.stuck).toHaveLength(1);
      expect((await h.ops.plan({ ...to, carry: true })).blocked).toBe(true);
      await h.run({ ...to, leave: true });
      expect(await read('new.txt')).toBe('theirs\n');
      const undone = await h.ops.undo();
      expect(undone.status, undone.message).toBe('done');
      expect(await read('new.txt/inside')).toBe('a folder now\n');
    });

    it('come straight back when git does not switch', async () => {
      await work();
      const before = await everything();
      const plan = await h.ops.plan({ ...to, leave: true });
      // Another worktree takes the branch between the review and the run.
      await t.git('worktree', 'add', '-q', join(t.path, '..', 'taken'), 'topic');
      const result = await h.ops.execute(plan.id);
      expect(result.status).toBe('failed');
      expect(await branch()).toBe('main');
      expect(await everything()).toEqual(before);
      expect(await stashes()).toBe('');
    });

    it('are offered on coming back to the branch, newest first, until they are off the list', async () => {
      const main = { kind: 'checkout', target: 'main' } as const;
      await t.git('switch', '-q', '-c', 'elsewhere');
      await t.checkout('main');
      await work();
      expect((await h.run({ ...to, leave: true })).waiting).toBeUndefined();
      const first = await t.rev('refs/stash');
      // Not on another branch, nor for a stash of one's own.
      await t.write('own.txt', 'mine\n');
      await t.git('stash', 'push', '-q', '-u', '-m', 'my own');
      expect((await h.run({ kind: 'checkout', target: 'elsewhere' })).waiting).toBeUndefined();
      expect((await h.run(main)).waiting).toEqual({ stash: first, files: 8 });

      await t.write('a.txt', lines({ 6: 'later' }));
      await h.run({ ...to, leave: true });
      const second = await t.rev('refs/stash');
      expect((await h.run(main)).waiting).toEqual({ stash: second, files: 1 });
      await h.run({ kind: 'stashApply', stash: second, pop: true, index: true });
      expect(await read('a.txt')).toBe(lines({ 6: 'later' }));
      await t.git('reset', '-q', '--hard');
      await h.run(to);
      expect((await h.run(main)).waiting).toEqual({ stash: first, files: 8 });
      await t.git('stash', 'drop', '-q', 'stash@{1}');
      await h.run(to);
      expect((await h.run(main)).waiting).toBeUndefined();
    });

    it('from a commit checked out are named by it', async () => {
      await t.git('switch', '-q', '--detach', base);
      await t.write('a.txt', lines({ 6: 'mine' }));
      expect((await h.ops.plan(to)).yourChanges).toMatchObject({ from: base.slice(0, 8), onBranch: false });
    });
  });

  it('a new branch asks about them while its name is still missing, and wants both', async () => {
    await t.write('a.txt', lines({ 6: 'mine' }));
    const unnamed = await h.ops.plan({ ...newBranch, name: '' });
    expect(unnamed.yourChanges).toMatchObject({ conflicts: ['a.txt'], way: undefined });
    expect(unnamed.notices.map(({ field }) => field)).toEqual(['name']);
    expect((await h.ops.plan({ ...newBranch, name: '', leave: true })).blocked).toBe(true);
    expect((await h.ops.plan({ ...newBranch, leave: true })).blocked).toBeFalsy();
    // Nothing to ask when it does not switch.
    expect((await h.ops.plan({ ...newBranch, checkout: false })).yourChanges).toBeUndefined();
  });

  it('asks nothing while conflicts are unresolved: git switches nowhere then', async () => {
    await t.write('a.txt', lines({ 6: 'mine' }));
    await h.run({ ...to, carry: true });
    const plan = await h.ops.plan({ kind: 'checkout', target: 'main' });
    expect(plan.yourChanges).toBeUndefined();
    expect(plan.notices.find(({ level }) => level === 'danger')?.text).toBe('Resolve the conflicts first.');
  });
});
