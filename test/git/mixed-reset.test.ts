import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { validJournal, type Journal } from '../../src/core/ops/journal';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

describe('mixed reset (real git)', () => {
  let test: TestRepo;
  let h: OpsHarness;
  let tip: string;
  let base: string;
  const reset = (to = base) => h.run({ kind: 'reset', mode: 'mixed', to });
  const index = () => test.git('write-tree');
  const head = () => test.rev('HEAD');
  const status = () => test.git('status', '--porcelain=v1', '-z', '--untracked-files=all');
  async function disk(path = 'a') {
    const file = join(test.path, path);
    const { ino, mtimeNs } = await stat(file, { bigint: true });
    return { ino, mtimeNs, contents: await readFile(file, 'utf8') };
  }
  async function partial() {
    await test.write('a', 'staged\n');
    await test.git('add', 'a');
    await test.write('a', 'unstaged too\n');
  }

  beforeEach(async () => {
    test = await TestRepo.create();
    base = await test.commit('base', { files: { a: 'base\n', b: 'keep\n' } });
    tip = await test.commit('tip', { files: { new: 'new\n' } });
    h = await openOps(test);
  });
  afterEach(() => h.dispose());

  it.each(['earlier commit', 'HEAD', 'detached HEAD'])(
    'round-trips partial staging and deletions at %s',
    async (mode) => {
      if (mode === 'detached HEAD') await test.git('switch', '--detach', tip);
      const target = mode === 'HEAD' ? tip : base;
      await partial();
      await test.git('rm', '-q', 'b');
      await test.write('notes', 'untracked\n');
      const before = { index: await index(), status: await status() };
      const files = await Promise.all(['a', 'new', 'notes'].map(disk));
      expect((await reset(target)).status).toBe('done');
      const post = { index: await index(), status: await status() };
      expect(await head()).toBe(target);
      expect(await test.git('show', ':a')).toBe('base');
      for (let i = 0; i < 2; i++) {
        const undo = await h.ops.undo();
        expect(undo, undo.message).toMatchObject({ status: 'done', redoable: true });
        expect(await head()).toBe(tip);
        expect(await test.git('show', ':a')).toBe('staged');
        expect({ index: await index(), status: await status() }).toEqual(before);
        expect(await Promise.all(['a', 'new', 'notes'].map(disk))).toEqual(files);
        expect((await h.ops.redo()).status).toBe('done');
        expect(await head()).toBe(target);
        expect({ index: await index(), status: await status() }).toEqual(post);
        expect(await Promise.all(['a', 'new', 'notes'].map(disk))).toEqual(files);
      }
      expect(await test.git('branch', '--show-current')).toBe(mode === 'detached HEAD' ? '' : 'main');
    },
  );

  it.each([false, true])(
    'preserves later edits, deletions and untracked files without rewriting them (staged %s)',
    async (staged) => {
      if (staged) await partial();
      const before = await index();
      await reset();
      const post = await index();
      await test.write('a', 'later edit');
      await test.write('new', 'later untracked edit');
      await test.remove('b');
      const files = await Promise.all(['a', 'new'].map(disk));
      expect((await h.ops.undo()).status).toBe('done');
      expect(await head()).toBe(tip);
      expect(await index()).toBe(before);
      expect(await Promise.all(['a', 'new'].map(disk))).toEqual(files);
      await test.write('a', 'yet another edit');
      const latest = await disk();
      expect((await h.ops.redo()).status).toBe('done');
      expect(await head()).toBe(base);
      expect(await index()).toBe(post);
      expect(await disk()).toEqual(latest);
      expect(await disk('new')).toEqual(files[1]);
      await expect(disk('b')).rejects.toMatchObject({ code: 'ENOENT' });
    },
  );

  it.each(['undo', 'redo'] as const)(
    'protects new staging before %s and keeps the action available',
    async (direction) => {
      await partial();
      await reset();
      if (direction === 'redo') expect((await h.ops.undo()).status).toBe('done');
      await test.write('b', 'later staged');
      await test.git('add', 'b');
      const now = { head: await head(), index: await index(), info: h.ops.undoInfo };
      expect(await h.ops[direction]()).toMatchObject({
        status: 'refused',
        message: expect.stringMatching(/stag/i),
      });
      expect({ head: await head(), index: await index(), info: h.ops.undoInfo }).toEqual(now);
      await test.git('restore', '--staged', 'b');
      expect((await h.ops[direction]()).status).toBe('done');
      expect((await disk('b')).contents).toBe('later staged');
    },
  );

  it('protects staging added while Undo moves HEAD, without rolling back unrelated refs', async () => {
    await partial();
    await reset();
    const git = h.repo.git.bind(h.repo);
    vi.spyOn(h.repo, 'git').mockImplementation(async (args, options) => {
      const result = await git(args, options);
      if (args[0] === 'update-ref' && args.at(-2) === tip) {
        await test.write('a', 'external');
        await test.git('add', 'a');
        await test.branch('independent', tip);
      }
      return result;
    });
    const info = h.ops.undoInfo;
    expect(await h.ops.undo()).toMatchObject({ status: 'failed', message: expect.stringMatching(/stag/i) });
    expect(await head()).toBe(base);
    expect(await test.git('show', ':a')).toBe('external');
    expect((await disk()).contents).toBe('external');
    expect(await test.rev('independent')).toBe(tip);
    expect(h.ops.undoInfo).toEqual(info);
  });

  it('never rolls a branch back over a commit created while Undo moved HEAD', async () => {
    await partial();
    await reset();
    let concurrent: string | undefined;
    const git = h.repo.git.bind(h.repo);
    vi.spyOn(h.repo, 'git').mockImplementation(async (args, options) => {
      const result = await git(args, options);
      if (args[0] === 'update-ref' && args.at(-2) === tip)
        concurrent = await test.commit('new work', { files: { a: 'external' } });
      return result;
    });
    expect(await h.ops.undo()).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('Could not restore refs/heads/main'),
    });
    expect(await head()).toBe(concurrent);
    expect(await test.git('show', ':a')).toBe('external');
    expect((await disk()).contents).toBe('external');
  });

  it('does not drop an intent-to-add entry that a tree cannot represent', async () => {
    await test.write('draft', 'draft');
    await test.git('add', '-N', 'draft');
    const before = await status();
    expect(await reset()).toMatchObject({
      status: 'refused',
      message: expect.stringContaining('intent-to-add'),
    });
    expect(await head()).toBe(tip);
    expect(await status()).toBe(before);
  });

  it('keeps new history when the branch moves after reset', async () => {
    await partial();
    await reset();
    const commit = await test.commit('external commit', { files: { a: 'later' } });
    const before = await index();
    expect(await h.ops.undo()).toMatchObject({ status: 'refused', errorKind: 'stale' });
    expect(await head()).toBe(commit);
    expect(await index()).toBe(before);
  });

  it('creates no Undo step for a mixed reset that changes nothing', async () => {
    await test.write('a', 'unstaged');
    expect((await reset(tip)).entry).toBeUndefined();
    expect(h.ops.undoInfo.undo).toBeUndefined();
  });

  it('saves staging added while the review was open and recovers it after reload', async () => {
    let saved: Journal | undefined;
    const store = {
      load: () => saved,
      save: (journal: Journal) => {
        saved = validJournal(JSON.parse(JSON.stringify(journal)));
      },
    };
    h.ops.dispose();
    h.data.dispose();
    h = await openOps(test, { store });
    const plan = await h.ops.plan({ kind: 'reset', mode: 'mixed', to: base });
    await partial();
    expect((await h.ops.execute(plan.id)).status).toBe('done');
    h.ops.dispose();
    h.data.dispose();
    h = await openOps(test, { store });
    expect((await h.ops.undo()).status).toBe('done');
    expect(await test.git('show', ':a')).toBe('staged');
    expect((await disk()).contents).toBe('unstaged too\n');
  });
});
