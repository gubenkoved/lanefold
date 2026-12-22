import { existsSync } from 'node:fs';
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { Repository } from '../../src/core/repo/repository';
import { readWorktrees } from '../../src/core/repo/worktrees';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { removeTemp, TestRepo } from '../fixtures/repoBuilder';

describe('worktrees (real git)', () => {
  let test: TestRepo;
  let repo: Repository;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];
  let outside: string;

  beforeEach(async () => {
    test = await TestRepo.create();
    await test.commits('one', 'two');
    await test.git('branch', 'feature');
    ({ repo, ops, run, dispose } = await openOps(test));
    outside = await mkdtemp(join(tmpdir(), 'lanefold-wt-'));
  });

  afterEach(async () => {
    await dispose();
    await removeTemp(outside);
  });

  it('checks a branch out in a new folder, lists it, and removes it again', async () => {
    const folder = join(outside, 'feature');
    const plan = await ops.plan({ kind: 'addWorktree', path: folder, branch: 'feature' });
    expect(plan.commands[0]!.args).toEqual(['worktree', 'add', '--', folder, 'feature']);
    expect((await ops.execute(plan.id)).status).toBe('done');
    const trees = await readWorktrees(repo);
    expect(trees.map((tree) => [tree.branch, tree.main, tree.current])).toEqual([
      ['main', true, true],
      ['feature', false, false],
    ]);
    expect(ops.undoInfo.undo).toBeUndefined();

    // The branch is now taken: a second worktree for it is refused before git is asked.
    const again = await ops.plan({ kind: 'addWorktree', path: join(outside, 'again'), branch: 'feature' });
    expect(again.blocked).toBe(true);
    expect(again.impossible).toBe(true);
    expect(again.worktree).toBe(trees[1]!.path);
    expect(again.notices).toEqual([
      {
        level: 'danger',
        headline: 'feature is already checked out.',
        text: `feature is already checked out. ${trees[1]!.path}.`,
      },
    ]);

    const remove = await ops.plan({ kind: 'removeWorktree', path: folder });
    expect(remove.destructive).toBe(true);
    expect(remove.notices).toEqual([
      {
        level: 'warning',
        headline: 'The folder is deleted.',
        text: 'The folder is deleted. The branch feature and its commits stay.',
      },
    ]);
    await ops.execute(remove.id);
    expect(existsSync(folder)).toBe(false);
    expect((await readWorktrees(repo)).length).toBe(1);
    expect(await test.git('branch', '--list', 'feature')).toContain('feature');
  });

  it('keeps new worktree guidance for editable errors and omits it for a permanent block', async () => {
    const path = join(outside, 'draft');
    const duplicate = await ops.plan({ kind: 'addWorktree', path, newBranch: 'feature' });
    expect(duplicate.impossible).toBeFalsy();
    expect(duplicate.notices).toMatchObject([
      { level: 'danger', field: 'newBranch' },
      { level: 'info', text: 'Worktrees share commits and branches. Each folder has its own files.' },
    ]);

    const current = await ops.plan({ kind: 'addWorktree', path, branch: 'main' });
    expect(current.impossible).toBe(true);
    expect(current.worktree).toBeUndefined();
    expect(current.notices).toMatchObject([{ level: 'danger', headline: 'main is already checked out.' }]);
  });

  it('creates a new branch for the worktree, and forgets it after its folder goes missing', async () => {
    const folder = join(outside, 'spike');
    await run({ kind: 'addWorktree', path: folder, newBranch: 'spike', at: 'HEAD~1' });
    expect(await test.git('rev-parse', 'spike')).toBe(await test.rev('HEAD~1'));
    await rm(folder, { recursive: true, force: true });
    expect((await readWorktrees(repo)).find((tree) => tree.branch === 'spike')?.prunable).toBeTruthy();
    await run({ kind: 'removeWorktree', path: folder, missing: true });
    expect((await readWorktrees(repo)).length).toBe(1);
    expect((await ops.plan({ kind: 'removeWorktree', path: folder, missing: true })).blocked).toBe(true);
  });

  describe('forgetting a missing worktree', () => {
    let path: string;
    let admin: string;
    const forget = () => ({ kind: 'removeWorktree', path, missing: true }) as const;
    const move = () => rename(path, path + '-moved');

    beforeEach(async () => {
      path = join(outside, 'charts');
      await test.git('worktree', 'add', '-q', '--detach', path, 'HEAD');
      admin = await test.git('-C', path, 'rev-parse', '--absolute-git-dir');
    });

    it('saves the selected tip before forgetting only its registration', async () => {
      await test.git('-C', path, 'commit', '--allow-empty', '-qm', 'charts');
      const tip = await test.git('-C', path, 'rev-parse', 'HEAD');
      await move();
      const other = join(outside, 'second');
      await test.git('worktree', 'add', '-q', '--detach', other, 'HEAD');
      await test.git('-C', other, 'commit', '--allow-empty', '-qm', 'other');
      const otherTip = await test.git('-C', other, 'rev-parse', 'HEAD');
      await rename(other, other + '-moved');
      const review = await ops.plan(forget());
      expect(review.blocked).toBe(true);
      expect(review.orphaned).toBe(1);
      expect(review.notices[0]).toMatchObject({
        level: 'warning',
        headline: 'Forgetting this worktree could lose 1 commit.',
      });
      expect(review.commands).toEqual([]);
      expect(
        (await run({ ...forget(), detached: { review: review.detachedReview!, branch: 'save/charts' } }))
          .status,
      ).toBe('done');
      expect(await test.rev('save/charts')).toBe(tip);
      expect(await readWorktrees(repo)).toHaveLength(3);
      const plan = await ops.plan(forget());
      expect(plan.action).toBe('Forget worktree');
      expect(plan.notices).toMatchObject([
        {
          level: 'warning',
          headline: 'Undo cannot restore this worktree.',
          text: 'Undo cannot restore this worktree. If you moved the folder or disconnected a drive, reconnect it instead.',
        },
        { level: 'info', text: `A branch or tag already contains ${tip.slice(0, 8)}.` },
      ]);
      expect(plan.commands.map((c) => c.args)).toEqual([['worktree', 'remove', '--', path]]);
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await readWorktrees(repo)).toMatchObject([{ main: true }, { path: other, head: otherTip }]);
      expect(existsSync(path + '-moved')).toBe(true);
    });

    it('allows explicit discard and expires consent on a changed tip', async () => {
      await test.git('-C', path, 'commit', '--allow-empty', '-qm', 'unique');
      const earlier = await test.git('-C', path, 'rev-parse', 'HEAD');
      await test.git('-C', path, 'commit', '--allow-empty', '-qm', 'later');
      await move();
      const review = (await ops.plan(forget())).detachedReview!;
      const discard = { ...forget(), detached: { review, discard: true } } as const;
      const plan = await ops.plan(discard);
      expect(plan.notices).toMatchObject([
        { level: 'danger', headline: 'Forgetting this worktree could lose 2 commits.' },
        { level: 'warning', headline: 'Undo cannot restore this worktree.' },
      ]);
      await test.git('--git-dir=' + admin, 'update-ref', 'HEAD', earlier);
      expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      expect((await ops.plan(discard)).blocked).toBe(true);
      const fresh = (await ops.plan(forget())).detachedReview!;
      expect((await run({ ...forget(), detached: { review: fresh, discard: true } })).status).toBe('done');
      expect(await readWorktrees(repo)).toHaveLength(1);
    });

    it('never converts a missing-folder review into removal of a returned folder or vice versa', async () => {
      expect((await ops.plan(forget())).blocked).toBe(true);
      const live = await ops.plan({ kind: 'removeWorktree', path });
      await move();
      expect((await ops.execute(live.id)).status).toBe('refused');
      expect((await ops.plan({ kind: 'removeWorktree', path })).blocked).toBe(true);
      const plan = await ops.plan(forget());
      await rename(path + '-moved', path);
      expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      expect((await ops.plan(forget())).blocked).toBe(true);
      expect(existsSync(join(path, '.git'))).toBe(true);
    });

    it('blocks if a new folder occupies the old path, even if Git still marks it prunable', async () => {
      await move();
      await mkdir(path);
      await writeFile(join(path, 'local.txt'), 'precious');
      expect((await ops.plan({ ...forget(), force: true })).impossible).toBe(true);
      expect(await readFile(join(path, 'local.txt'), 'utf8')).toBe('precious');
    });

    it('checks the right index when missing folders have the same name', async () => {
      const other = join(outside, 'archive', 'charts');
      await test.git('worktree', 'add', '-q', '--detach', other, 'HEAD');
      await writeFile(join(other, 'only-copy'), 'draft');
      await test.git('-C', other, 'add', 'only-copy');
      await rename(other, other + '-moved');
      await move();
      expect((await ops.plan({ ...forget(), path: other })).impossible).toBe(true);
      expect((await run(forget())).status).toBe('done');
      expect(await test.git('-C', other + '-moved', 'show', ':only-copy')).toBe('draft');
    });

    it('refuses staged changes even when they arrive after review', async () => {
      await writeFile(join(path, 'only-copy'), 'draft');
      await move();
      const plan = await ops.plan(forget());
      expect(plan.blocked).toBeFalsy();
      await test.git('-C', path + '-moved', 'add', 'only-copy');
      expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      const blocked = await ops.plan({ ...forget(), force: true });
      expect(blocked.impossible).toBe(true);
      expect(blocked.notices).toEqual([
        {
          level: 'danger',
          headline: 'Git still holds staged changes.',
          text: 'Git still holds staged changes. Reconnect the worktree and save them before forgetting it.',
        },
      ]);
      expect(await test.git('-C', path + '-moved', 'show', ':only-copy')).toBe('draft');
    });

    it('refuses an unreadable index or a registration being updated', async () => {
      await move();
      await writeFile(join(admin, 'index.lock'), '');
      const busy = await ops.plan(forget());
      expect(busy.impossible).toBe(true);
      expect(busy.notices[0]).toMatchObject({
        level: 'danger',
        headline: 'Cannot verify that the folder is missing and its Git index is clean.',
      });
      await rm(join(admin, 'index.lock'));
      await writeFile(join(admin, 'index'), 'broken');
      const broken = await ops.plan(forget());
      expect(broken.impossible).toBe(true);
      expect(broken.notices).toEqual(busy.notices);
    });
  });

  it('never removes the main worktree', async () => {
    expect((await ops.plan({ kind: 'removeWorktree', path: test.path })).blocked).toBe(true);
  });

  it('requires consent for untracked files even when status hides them in the linked worktree', async () => {
    const path = join(outside, 'feature');
    await run({ kind: 'addWorktree', path, branch: 'feature' });
    await test.git('config', 'extensions.worktreeConfig', 'true');
    await test.git('-C', path, 'config', '--worktree', 'status.showUntrackedFiles', 'no');
    await writeFile(join(path, 'notes.txt'), 'only copy\n');
    await mkdir(join(path, 'drafts'));
    await writeFile(join(path, 'drafts', 'new.txt'), 'draft\n');
    expect(await test.git('-C', path, 'status', '--porcelain')).toBe('');

    const plan = await ops.plan({ kind: 'removeWorktree', path });
    expect(plan.blocked).toBe(true);
    expect(plan.impossible).toBeFalsy();
    expect(plan.clean?.entries).toEqual(['drafts/', 'notes.txt']);
    expect((await ops.execute(plan.id)).status).toBe('refused');
    expect(await readFile(join(path, 'notes.txt'), 'utf8')).toBe('only copy\n');
    expect(await readFile(join(path, 'drafts', 'new.txt'), 'utf8')).toBe('draft\n');
    expect(await test.git('-C', path, 'config', 'status.showUntrackedFiles')).toBe('no');

    const confirmed = await ops.plan({ kind: 'removeWorktree', path, force: true });
    expect(confirmed.clean).toEqual(plan.clean);
    expect(confirmed.action).toBe('Force remove');
    expect((await ops.execute(confirmed.id)).status).toBe('done');
    expect(existsSync(path)).toBe(false);
  });

  it('keeps Git’s own untracked check active for plain removal even when status hides files', async () => {
    const path = join(outside, 'feature');
    await run({ kind: 'addWorktree', path, branch: 'feature' });
    await test.git('config', 'status.showUntrackedFiles', 'no');
    const plan = await ops.plan({ kind: 'removeWorktree', path });
    expect(plan.blocked).toBeFalsy();
    await writeFile(join(path, 'notes.txt'), 'only copy\n');
    expect((await ops.execute(plan.id)).status).not.toBe('done');
    expect(await readFile(join(path, 'notes.txt'), 'utf8')).toBe('only copy\n');
    expect(await test.git('config', 'status.showUntrackedFiles')).toBe('no');
  });

  it('blocks removal even with force if the linked worktree index cannot be read', async () => {
    const path = join(outside, 'feature');
    await run({ kind: 'addWorktree', path, branch: 'feature' });
    const dir = await test.git('-C', path, 'rev-parse', '--absolute-git-dir');
    await writeFile(join(dir, 'index'), 'broken');
    const plan = await ops.plan({ kind: 'removeWorktree', path, force: true });
    expect(plan.blocked).toBe(true);
    expect(plan.impossible).toBe(true);
    expect((await ops.execute(plan.id)).status).toBe('refused');
    expect(existsSync(path)).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'blocks removal when Git skips an unreadable folder but exits successfully',
    async () => {
      const path = join(outside, 'feature');
      await run({ kind: 'addWorktree', path, branch: 'feature' });
      const drafts = join(path, 'drafts');
      await mkdir(drafts);
      await writeFile(join(drafts, 'notes.txt'), 'only copy\n');
      await chmod(drafts, 0);
      try {
        const plan = await ops.plan({ kind: 'removeWorktree', path, force: true });
        expect(plan.impossible).toBe(true);
        expect(plan.commands).toEqual([]);
      } finally {
        await chmod(drafts, 0o700);
      }
    },
  );

  describe('detached worktree removal', () => {
    let path: string;
    const removal = () => ({ kind: 'removeWorktree', path }) as const;
    async function commit(subject: string) {
      await test.git('-C', path, 'commit', '-qm', subject, '--allow-empty');
      return test.git('-C', path, 'rev-parse', 'HEAD');
    }

    beforeEach(async () => {
      path = join(outside, 'prototype');
      await test.git('worktree', 'add', '-q', '--detach', path, 'HEAD');
    });

    it('requires an explicit choice even with force, then saves the tip without switching or removing', async () => {
      const main = await test.rev('HEAD');
      const first = await commit('first');
      const head = await commit('second');
      const review = await ops.plan({ ...removal(), force: true });
      expect(review.orphaned).toBe(2);
      expect(review.blocked).toBe(true);
      expect(review.commands).toEqual([]);
      expect(review.notices.some((n) => n.text.includes(head.slice(0, 8)))).toBe(true);
      expect((await ops.execute(review.id)).status).toBe('refused');
      expect(existsSync(path)).toBe(true);
      const save = await ops.plan({
        ...removal(),
        detached: { review: review.detachedReview!, branch: 'save/prototype' },
      });
      expect(save.commands.map((c) => c.args[0])).toEqual(['branch']);
      expect((await ops.execute(save.id)).status).toBe('done');
      expect(await test.rev('save/prototype')).toBe(head);
      expect(await test.rev('save/prototype^')).toBe(first);
      expect(await test.rev('HEAD')).toBe(main);
      expect(await test.git('branch', '--show-current')).toBe('main');
      expect(await test.git('-C', path, 'branch', '--show-current')).toBe('');
      expect(ops.undoInfo.undo).toBeUndefined();
      expect((await run(removal())).status).toBe('done');
      expect(existsSync(path)).toBe(false);
      expect(await test.git('branch', '--contains', head)).toContain('save/prototype');
    });

    it.each(['branch', 'tag', 'remote'])('accepts a tip kept by a %s', async (kind) => {
      const head = await commit('kept');
      if (kind === 'tag') await test.git('tag', '-a', 'preview', '-m', 'preview', head);
      else if (kind === 'remote') await test.git('update-ref', 'refs/remotes/origin/kept', head);
      else await test.git('branch', 'kept', head);
      const plan = await ops.plan(removal());
      expect(plan.blocked).toBeFalsy();
      expect(plan.detachedReview).toBeUndefined();
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await test.git('for-each-ref', '--contains=' + head)).not.toBe('');
    });

    it('counts only the unprotected tail, ignoring private backup refs and other detached worktrees', async () => {
      const shared = await commit('shared');
      await test.git('branch', 'kept', shared);
      const head = await commit('unique');
      await test.git('update-ref', 'refs/lanefold/backup', head);
      await test.git('worktree', 'add', '--detach', join(outside, 'second'), head);
      const plan = await ops.plan(removal());
      expect(plan.orphaned).toBe(1);
      expect(plan.blocked).toBe(true);
      expect(plan.notices.some((n) => n.text.includes('1 commit') && !n.text.includes('1 commits'))).toBe(
        true,
      );
    });

    it('does not replace an existing branch or accept an invalid name', async () => {
      const feature = await test.rev('feature');
      await commit('unique');
      const { detachedReview } = await ops.plan(removal());
      for (const branch of ['feature', 'bad..name', '-f', '']) {
        const plan = await ops.plan({ ...removal(), detached: { review: detachedReview!, branch } });
        expect(plan.blocked).toBe(true);
        expect((await ops.execute(plan.id)).status).toBe('refused');
      }
      expect(await test.rev('feature')).toBe(feature);
      expect(existsSync(path)).toBe(true);
    });

    it('never applies an earlier decision to a new detached tip', async () => {
      await commit('unique');
      const review = (await ops.plan(removal())).detachedReview!;
      const discard = { ...removal(), detached: { review, discard: true } } as const;
      const save = { ...removal(), detached: { review, branch: 'saved' } } as const;
      const pending = [await ops.plan(discard), await ops.plan(save)];
      const head = await commit('later');
      for (const plan of pending)
        expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      for (const op of [discard, save]) expect((await ops.plan(op)).blocked).toBe(true);
      expect(await test.git('-C', path, 'rev-parse', 'HEAD')).toBe(head);
      expect(await test.git('branch', '--list', 'saved')).toBe('');
    });

    it('checks reachability again even when only a remote-tracking ref disappears', async () => {
      const head = await commit('remote only');
      await test.git('update-ref', 'refs/remotes/origin/only', head);
      const plan = await ops.plan(removal());
      await test.git('update-ref', '-d', 'refs/remotes/origin/only');
      expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      expect((await ops.plan(removal())).blocked).toBe(true);
      expect(existsSync(path)).toBe(true);
    });

    it('requires independent consent for uncommitted files and unique commits', async () => {
      await commit('unique');
      await writeFile(join(path, 'notes'), 'draft');
      const review = (await ops.plan(removal())).detachedReview!;
      const discard = { ...removal(), detached: { review, discard: true } } as const;
      const files = await ops.plan(discard);
      expect(files.blocked).toBe(true);
      expect(files.clean?.entries).toContain('notes');
      const confirmed = await ops.plan({ ...discard, force: true });
      expect(confirmed.blocked).toBeFalsy();
      expect(confirmed.notices.some((n) => n.text.includes('Its commits stay'))).toBe(false);
      expect((await ops.execute(confirmed.id)).status).toBe('done');
      expect(existsSync(path)).toBe(false);
    });
  });

  describe('worktree deletion approval', () => {
    let path: string;
    beforeEach(async () => {
      path = join(outside, 'feature');
      await run({ kind: 'addWorktree', path, branch: 'feature' });
    });

    async function approved() {
      const plan = await ops.plan({ kind: 'removeWorktree', path, force: true });
      expect(plan.blocked).toBeFalsy();
      return plan.id;
    }

    async function stale(id: string) {
      expect(await ops.execute(id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      expect(existsSync(path)).toBe(true);
      expect((await readWorktrees(repo)).some((tree) => tree.path === path)).toBe(true);
    }

    it('requires fresh approval when a second file appears and accepts a fresh review', async () => {
      const first = join(path, 'notes.txt');
      const extra = join(path, 'new-draft.txt');
      await writeFile(first, 'first');
      const id = await approved();
      await writeFile(extra, 'second');
      await stale(id);
      expect(await readFile(first, 'utf8')).toBe('first');
      expect(await readFile(extra, 'utf8')).toBe('second');
      const review = await ops.plan({ kind: 'removeWorktree', path });
      expect(review.blocked).toBe(true);
      expect(review.clean?.entries).toEqual(['new-draft.txt', 'notes.txt']);
      expect((await ops.execute(await approved())).status).toBe('done');
    });

    it.each(['file-1.txt', 'notes.txt', 'drafts/notes.txt', 'cache/local.env'])(
      'detects an edit under the same name at %s',
      async (relative) => {
        await writeFile(join(path, '.gitignore'), 'cache/\n');
        const file = join(path, relative);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, 'draft v1');
        const id = await approved();
        await writeFile(file, 'draft v2');
        await stale(id);
        expect(await readFile(file, 'utf8')).toBe('draft v2');
      },
    );

    it('checks untracked siblings of ignored files inside a grouped folder', async () => {
      await writeFile(join(path, '.gitignore'), '*.tmp\n');
      const drafts = join(path, 'local', 'drafts');
      await mkdir(drafts, { recursive: true });
      await writeFile(join(drafts, 'ignored.tmp'), 'ignored');
      await writeFile(join(drafts, 'notes'), 'draft v1');
      const id = await approved();
      await writeFile(join(drafts, 'notes'), 'draft v2');
      await stale(id);
    });

    it('checks nested paths beyond the preview limit', async () => {
      for (let i = 0; i < 55; i++) await writeFile(join(path, 'file-' + i), 'draft');
      await mkdir(join(path, 'scratch'));
      await writeFile(join(path, 'scratch', 'a'), 'first');
      const id = await approved();
      await writeFile(join(path, 'scratch', 'b'), 'second');
      await stale(id);
    });

    it('checks the staged version even when status and the working file look unchanged', async () => {
      const file = join(path, 'file-1.txt');
      await writeFile(file, 'staged v1');
      await test.git('-C', path, 'add', 'file-1.txt');
      await writeFile(file, 'working');
      const id = await approved();
      await writeFile(file, 'staged v2');
      await test.git('-C', path, 'add', 'file-1.txt');
      await writeFile(file, 'working');
      await stale(id);
      expect(await test.git('-C', path, 'show', ':file-1.txt')).toBe('staged v2');
    });

    it('protects ignored files appearing in a previously clean worktree', async () => {
      await appendFile(join(test.path, '.git', 'info', 'exclude'), '.env\n');
      const id = await approved();
      await writeFile(join(path, '.env'), 'private');
      await stale(id);
      expect(await readFile(join(path, '.env'), 'utf8')).toBe('private');
      const review = await ops.plan({ kind: 'removeWorktree', path });
      expect(review.notices).toMatchObject([
        {
          level: 'danger',
          headline: 'Undo cannot restore ignored files.',
          text: 'Undo cannot restore ignored files. Removing the folder also deletes .env.',
        },
        { level: 'warning', headline: 'The folder is deleted.' },
      ]);
      expect(review.blocked).toBeFalsy();
    });

    it('checks the branch even when the target commit stays the same', async () => {
      await writeFile(join(path, 'notes.txt'), 'draft');
      const id = await approved();
      await test.git('-C', path, 'switch', '--detach', 'HEAD');
      await stale(id);
    });

    it('checks detached HEAD even if no branch moved', async () => {
      await test.git('-C', path, 'switch', '--detach', 'HEAD');
      const id = await approved();
      await test.git('-C', path, 'switch', '--detach', 'HEAD~1');
      await stale(id);
    });

    it('refuses a replacement at the same path and commit', async () => {
      const id = await approved();
      await test.git('worktree', 'remove', '--', path);
      await test.git('worktree', 'add', '--', path, 'feature');
      await stale(id);
    });

    it('refuses removal when reinspection fails', async () => {
      await writeFile(join(path, 'notes.txt'), 'draft');
      const id = await approved();
      const dir = await test.git('-C', path, 'rev-parse', '--absolute-git-dir');
      await writeFile(join(dir, 'index'), 'broken');
      await stale(id);
    });

    it.skipIf(process.platform === 'win32')('does not follow a link out of the worktree', async () => {
      const local = join(path, 'drafts');
      const external = join(outside, 'destination');
      await mkdir(external);
      await symlink(external, local);
      const id = await approved();
      await writeFile(join(external, 'notes'), 'new');
      expect((await ops.execute(id)).status).toBe('done');
      expect(await readFile(join(external, 'notes'), 'utf8')).toBe('new');
    });
  });

  it('removes a worktree with changes only when forced, and lists what goes with it', async () => {
    const folder = join(outside, 'feature');
    await run({ kind: 'addWorktree', path: folder, branch: 'feature' });
    const path = (await readWorktrees(repo)).find((tree) => tree.branch === 'feature')!.path;
    // An edited file, a new file and a new folder: git refuses to remove it as it is.
    await appendFile(join(folder, 'file-1.txt'), 'edited\n');
    await writeFile(join(folder, 'notes.txt'), 'todo\n');
    await mkdir(join(folder, 'scratch'));
    await writeFile(join(folder, 'scratch', 'a.txt'), 'a\n');

    const plan = await ops.plan({ kind: 'removeWorktree', path: folder });
    expect(plan.blocked).toBe(true);
    // Not for good: the form can force it.
    expect(plan.impossible).toBeFalsy();
    expect(plan.notices).toMatchObject([
      {
        level: 'danger',
        headline: 'The folder contains unsaved work.',
        text: 'The folder contains unsaved work. Save the edits to file-1.txt, 1 untracked file and 1 untracked folder elsewhere before removing it.',
      },
      { level: 'warning', headline: 'The folder is deleted.' },
    ]);
    expect(plan.clean).toMatchObject({
      entries: ['file-1.txt', 'notes.txt', 'scratch/'],
      total: 3,
      changed: ['file-1.txt'],
      submodules: [],
    });
    expect(plan.commands[0]!.args).toEqual([
      '-c',
      'status.showUntrackedFiles=normal',
      'worktree',
      'remove',
      '--',
      path,
    ]);

    const forced = await ops.plan({ kind: 'removeWorktree', path: folder, force: true });
    expect(forced.blocked).toBeFalsy();
    expect(forced.action).toBe('Force remove');
    expect(forced.risk).toBe('Deletes a folder · Discards changes');
    expect(forced.commands[0]!.args).toEqual(['worktree', 'remove', '--force', '--', path]);
    expect(forced.commands[0]!.flags).toEqual([
      { flag: '--force', meaning: 'even with uncommitted changes and untracked files' },
    ]);
    expect(forced.notices[0]).toEqual({
      level: 'danger',
      headline: 'Undo cannot restore local changes.',
      text: 'Undo cannot restore local changes. Deleting the folder discards edits to file-1.txt, 1 untracked file and 1 untracked folder.',
    });
    expect((await ops.execute(forced.id)).status).toBe('done');
    expect(existsSync(folder)).toBe(false);
    expect((await readWorktrees(repo)).length).toBe(1);
    expect(await test.git('branch', '--list', 'feature')).toContain('feature');
  });

  it('asks for no force where nothing is kept, even when asked to force', async () => {
    const folder = join(outside, 'feature');
    await run({ kind: 'addWorktree', path: folder, branch: 'feature' });
    const plan = await ops.plan({ kind: 'removeWorktree', path: folder, force: true });
    expect(plan.blocked).toBeFalsy();
    expect(plan.clean).toBeUndefined();
    expect(plan.risk).toBe('Deletes a folder');
    expect(plan.commands[0]!.args).not.toContain('--force');
    expect(plan.action).toBe('Remove worktree');
  });
});

/**
 * Modern git refuses to clone submodules over the file transport unless allowed: the fixtures
 * (and only they) allow it, through the environment of the test's git runner.
 */
const ALLOW_FILE_PROTOCOL = {
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'protocol.file.allow',
  GIT_CONFIG_VALUE_0: 'always',
};

describe('worktrees with submodules (real git)', () => {
  let lib: TestRepo;
  let test: TestRepo;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];
  let outside: string;

  beforeEach(async () => {
    lib = await TestRepo.create();
    await lib.commits('lib one');
    test = await TestRepo.create({ runnerOptions: { env: ALLOW_FILE_PROTOCOL } });
    await test.commit('base');
    await test.git('submodule', 'add', '-q', '--', lib.path, 'libs/lib');
    await test.git('commit', '-q', '-m', 'Add lib');
    ({ ops, run, dispose } = await openOps(test));
    outside = await mkdtemp(join(tmpdir(), 'lanefold-wt-'));
  });

  afterEach(async () => {
    await dispose();
    await lib.dispose();
    await removeTemp(outside);
  });

  it('invalidates approval for edits inside an already dirty submodule', async () => {
    const path = join(outside, 'with-lib');
    await run({ kind: 'addWorktree', path, newBranch: 'with-lib' });
    await test.runner.run({ cwd: path, args: ['submodule', 'update', '--init', '-q'] });
    const file = join(path, 'libs/lib/notes.txt');
    await writeFile(file, 'draft v1');
    const plan = await ops.plan({ kind: 'removeWorktree', path, force: true });
    await writeFile(file, 'draft v2');
    expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
    expect(await readFile(file, 'utf8')).toBe('draft v2');
  });

  it('removes a worktree with a submodule checked out only when forced, though nothing changed', async () => {
    const folder = join(outside, 'with-lib');
    await run({ kind: 'addWorktree', path: folder, newBranch: 'with-lib' });
    // A new worktree leaves its submodules out: git removes it as it is.
    expect((await ops.plan({ kind: 'removeWorktree', path: folder })).blocked).toBeFalsy();
    await test.runner.run({ cwd: folder, args: ['submodule', 'update', '--init', '-q'] });

    const plan = await ops.plan({ kind: 'removeWorktree', path: folder });
    expect(plan.blocked).toBe(true);
    expect(plan.notices[0]).toEqual({
      level: 'danger',
      headline: 'A submodule is checked out.',
      text: 'A submodule is checked out. Removing the folder requires force and deletes the repository at libs/lib, including unpushed commits.',
    });
    expect(plan.clean).toMatchObject({
      entries: ['libs/lib/'],
      total: 1,
      changed: [],
      submodules: ['libs/lib/'],
    });

    const forced = await ops.plan({ kind: 'removeWorktree', path: folder, force: true });
    expect(forced.blocked).toBeFalsy();
    expect(forced.commands[0]!.args).toContain('--force');
    expect(forced.notices[0]).toEqual({
      level: 'danger',
      headline: 'Unpushed submodule commits will be lost.',
      text: 'Unpushed submodule commits will be lost. Removing the folder also deletes the repository at libs/lib.',
    });
    expect((await ops.execute(forced.id)).status).toBe('done');
    expect(existsSync(folder)).toBe(false);
  });
});
