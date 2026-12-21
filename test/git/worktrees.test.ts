import { existsSync } from 'node:fs';
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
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
    expect(
      (await ops.plan({ kind: 'addWorktree', path: join(outside, 'again'), branch: 'feature' })).blocked,
    ).toBe(true);

    const remove = await ops.plan({ kind: 'removeWorktree', path: folder });
    expect(remove.destructive).toBe(true);
    await ops.execute(remove.id);
    expect(existsSync(folder)).toBe(false);
    expect((await readWorktrees(repo)).length).toBe(1);
    expect(await test.git('branch', '--list', 'feature')).toContain('feature');
  });

  it('creates a new branch for the worktree, and prunes worktrees whose folder is gone', async () => {
    const folder = join(outside, 'spike');
    await run({ kind: 'addWorktree', path: folder, newBranch: 'spike', at: 'HEAD~1' });
    expect(await test.git('rev-parse', 'spike')).toBe(await test.rev('HEAD~1'));
    await rm(folder, { recursive: true, force: true });
    expect((await readWorktrees(repo)).find((tree) => tree.branch === 'spike')?.prunable).toBeTruthy();
    await run({ kind: 'pruneWorktrees' });
    expect((await readWorktrees(repo)).length).toBe(1);
    expect((await ops.plan({ kind: 'pruneWorktrees' })).blocked).toBe(true);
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
    expect(plan.notices[0]!.text).toBe(
      'It has uncommitted changes to file-1.txt, and 1 untracked file and 1 folder. Move or save them elsewhere before removing the worktree.',
    );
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
      text: 'Its uncommitted changes to file-1.txt, and 1 untracked file and 1 folder are deleted with the folder, and Undo cannot bring them back.',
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
    expect(plan.notices[0]!.text).toBe(
      'It has the submodule libs/lib checked out: git removes it only when forced, and its repository goes with it.',
    );
    expect(plan.clean).toMatchObject({
      entries: ['libs/lib/'],
      total: 1,
      changed: [],
      submodules: ['libs/lib/'],
    });

    const forced = await ops.plan({ kind: 'removeWorktree', path: folder, force: true });
    expect(forced.blocked).toBeFalsy();
    expect(forced.commands[0]!.args).toContain('--force');
    expect(forced.notices[0]!.text).toBe(
      'The submodule libs/lib goes with it, with its repository: commits made there and not pushed are lost.',
    );
    expect((await ops.execute(forced.id)).status).toBe('done');
    expect(existsSync(folder)).toBe(false);
  });
});
