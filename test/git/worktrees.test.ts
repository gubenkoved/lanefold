import { existsSync } from 'node:fs';
import { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
    expect(plan.clean).toEqual({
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
    expect(plan.clean).toEqual({ entries: ['libs/lib/'], total: 1, changed: [], submodules: ['libs/lib/'] });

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
