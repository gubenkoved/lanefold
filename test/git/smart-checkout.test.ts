import { readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validJournal, type Journal } from '../../src/core/ops/journal';
import { RepoOperations } from '../../src/core/ops/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

describe('smart checkout with overlapping untracked files', () => {
  let t: TestRepo, h: OpsHarness;
  let stored: Journal | undefined;
  const store = {
    load: () => validJournal(stored),
    save: (journal: Journal) => {
      stored = structuredClone(journal);
    },
  };
  const path = 'config/theme.json',
    base = 'one\ntwo\nthree\nfour\nfive\nsix\n';
  const checkout = { kind: 'checkout', target: 'layout', carry: true } as const;
  const read = (name: string) => readFile(join(t.path, name), 'utf8');
  beforeEach(async () => {
    t = await TestRepo.create();
    await t.commit('base', { files: { 'README.md': base } });
    await t.checkoutNew('layout');
    await t.commit('layout', {
      files: {
        [path]: 'destination\n',
        'z.bin': '\0binary',
        'README.md': base.replace('six', 'branch'),
        'folder/child': 'file',
        same: 'same',
        '[abc]': 'literal',
      },
    });
    await t.checkout('main');
    await t.write(path, 'local\n');
    await t.write('notes.txt', 'untouched');
    stored = undefined;
    h = await openOps(t, { store });
  });
  afterEach(() => h.dispose());
  async function compare(detach = false) {
    const result = await h.run({ ...checkout, detach });
    expect(result.status, result.message).toBe('done');
    expect(result.entry?.checkoutReview).toBeDefined();
    return h.ops.checkoutReview(result.entry!.id);
  }
  async function undo() {
    const result = await h.ops.undo();
    expect(result.status, result.message).toBe('done');
    expect(await t.git('branch', '--show-current')).toBe('main');
    expect(await read(path)).toBe('local\n');
    expect(await read('notes.txt')).toBe('untouched');
  }
  it.each(['destination', 'local', 'combined'] as const)(
    'restores the original branch, files, index and stash list in one Undo after %s',
    async (take) => {
      await t.write('older', 'previous');
      await t.git('stash', 'push', '-u', '--', 'older');
      const previous = await t.rev('refs/stash');
      await t.write('README.md', base.replace('one', 'staged'));
      await t.git('add', 'README.md');
      const before = await t.git('status', '--porcelain');
      const review = await compare();
      expect(review.files).toMatchObject([{ path, local: 'local\n', destination: 'destination\n' }]);
      expect(await read('README.md')).toBe(base.replace('one', 'staged').replace('six', 'branch'));
      const sha = await t.rev('refs/stash');
      expect(await t.git('show', sha + '^3:' + path)).toBe('local');
      const applied = await h.ops.applyCheckoutReview(review.entryId, review.state, [
        { path, take, text: 'combined\n' },
      ]);
      expect(applied.status, applied.message).toBe('done');
      expect(applied.entry?.id).toBe(review.entryId);
      expect(await read(path)).toBe(take + '\n');
      expect(await t.git('diff', '--cached', '--name-only', '--', path)).toBe('');
      expect(await t.rev('refs/stash')).toBe(sha);
      expect(h.ops.undoInfo.checkoutReview).toBeUndefined();
      await undo();
      expect(await t.rev('refs/stash')).toBe(previous);
      expect(await t.git('status', '--porcelain')).toBe(before);
      expect(await read('README.md')).toBe(base.replace('one', 'staged'));
    },
  );
  it('handles detached, literal and binary paths, skipping identical files', async () => {
    await t.write('same', 'same');
    await t.write('z.bin', '\0mine');
    await t.write('[abc]', 'special');
    const review = await compare(true);
    expect(review.files.map((f) => f.path)).toEqual(['[abc]', path, 'z.bin']);
    expect(review.files.at(-1)?.local).toBeUndefined();
    const result = await h.ops.applyCheckoutReview(
      review.entryId,
      review.state,
      review.files.map((f) => ({ path: f.path, take: f.path === path ? 'destination' : 'local' })),
    );
    expect(result.status, result.message).toBe('done');
    expect(await read('z.bin')).toBe('\0mine');
    expect(await read('[abc]')).toBe('special');
    await undo();
    expect(await read('z.bin')).toBe('\0mine');
  });
  it('resumes from a saved journal using the stash identity even when a different stash is on top', async () => {
    const review = await compare();
    await t.write('other', 'unrelated');
    await t.git('stash', 'push', '-u', '--', 'other');
    const later = await t.rev('refs/stash');
    const resumed = new RepoOperations(h.repo, h.data, { store });
    try {
      expect(await resumed.checkoutReview(review.entryId)).toEqual(review);
      expect(
        (await resumed.applyCheckoutReview(review.entryId, review.state, [{ path, take: 'local' }])).status,
      ).toBe('done');
      expect((await resumed.undo()).status).toBe('done');
      expect(await t.rev('refs/stash')).toBe(later);
      expect(await read(path)).toBe('local\n');
    } finally {
      resumed.dispose();
    }
  });
  it('refuses a missing backup, a changed branch or a choice outside the reviewed paths', async () => {
    const review = await compare();
    const apply = (name: string) =>
      h.ops.applyCheckoutReview(review.entryId, review.state, [{ path: name, take: 'local' }]);
    expect((await apply('notes.txt')).status).toBe('refused');
    await t.git('checkout', '-qb', 'other');
    expect((await apply(path)).status).toBe('refused');
    await t.git('checkout', 'layout');
    await t.git('branch', '-D', 'other');
    await t.git('stash', 'drop');
    expect((await apply(path)).status).toBe('refused');
    expect(await read(path)).toBe('destination\n');
    expect(await read('notes.txt')).toBe('untouched');
  });
  it('protects edits made after applying choices', async () => {
    const review = await compare();
    expect(
      (await h.ops.applyCheckoutReview(review.entryId, review.state, [{ path, take: 'local' }])).status,
    ).toBe('done');
    await t.write('notes.txt', 'newer work');
    expect((await h.ops.undo()).status).toBe('refused');
    expect(await read('notes.txt')).toBe('newer work');
  });
  it('blocks ignored collisions before carrying any files', async () => {
    await t.write('.git/info/exclude', path + '\n');
    const plan = await h.ops.plan(checkout);
    expect(plan.blocked).toBe(true);
    expect(plan.carryOver).toBeUndefined();
    expect(await t.git('stash', 'list')).toBe('');
  });
  it('skips comparison if every saved version matches the destination', async () => {
    await t.write(path, 'destination\n');
    const result = await h.run(checkout);
    expect(result.status).toBe('done');
    expect(result.entry?.checkoutReview).toBeUndefined();
    expect((await h.ops.undo()).status).toBe('done');
    expect(await read(path)).toBe('destination\n');
    expect(await t.git('stash', 'list')).toBe('');
  });
  it('can undo a mixed checkout while Git still has conflict markers', async () => {
    await t.write('README.md', base.replace('six', 'mine'));
    const result = await h.run(checkout);
    expect(result.status).toBe('conflicts');
    await undo();
    expect(await read('README.md')).toBe(base.replace('six', 'mine'));
    expect(await t.git('ls-files', '--unmerged')).toBe('');
  });
  it('keeps the original stash available for deferred review and Undo even with hidden untracked status', async () => {
    await t.git('config', 'status.showUntrackedFiles', 'no');
    const review = await compare();
    expect(h.ops.undoInfo.checkoutReview?.entryId).toBe(review.entryId);
    expect(await read(path)).toBe('destination\n');
    await undo();
  });
  it('rejects stale reviews and protects edits made after checkout', async () => {
    const review = await compare();
    const apply = () => h.ops.applyCheckoutReview(review.entryId, review.state, [{ path, take: 'local' }]);
    await t.write(path, 'new work\n');
    expect((await apply()).status).toBe('refused');
    expect((await h.ops.undo()).status).toBe('refused');
    expect(await read(path)).toBe('new work\n');
    const refreshed = await h.ops.checkoutReview(review.entryId);
    expect(refreshed.files[0]).toMatchObject({ destination: 'new work\n', edited: true });
    expect(refreshed.separateUndo).toBe(true);
    expect(
      (await h.ops.applyCheckoutReview(review.entryId, refreshed.state, [{ path, take: 'local' }])).status,
    ).toBe('done');
    expect((await h.ops.undo()).status).toBe('done');
    expect(await read(path)).toBe('new work\n');
  });
  it('defers review until tracked conflicts are resolved and preserves the resolution on Undo', async () => {
    await t.write('README.md', base.replace('six', 'mine'));
    const result = await h.run(checkout);
    expect(result.status, result.message).toBe('conflicts');
    const id = result.entry!.id;
    await expect(h.ops.checkoutReview(id)).rejects.toThrow(/conflict/);
    await t.write('README.md', 'resolved');
    await t.git('add', 'README.md');
    const review = await h.ops.checkoutReview(id);
    expect(review.separateUndo).toBe(true);
    const applied = await h.ops.applyCheckoutReview(id, review.state, [{ path, take: 'local' }]);
    expect(applied.status, applied.message).toBe('done');
    expect((await h.ops.undo()).status).toBe('done');
    expect(await read('README.md')).toBe('resolved');
    expect(await read(path)).toBe('destination\n');
  });
  it('blocks file/directory swaps, links and changes after planning', async () => {
    const plan = await h.ops.plan(checkout);
    await t.write('folder', 'blocker');
    expect((await h.ops.execute(plan.id)).status).toBe('refused');
    expect((await h.ops.plan(checkout)).blocked).toBe(true);
    if (process.platform !== 'win32') {
      await rm(join(t.path, 'folder'));
      await rm(join(t.path, path));
      await symlink('../notes.txt', join(t.path, path));
      expect((await h.ops.plan(checkout)).blocked).toBe(true);
    }
  });
});
