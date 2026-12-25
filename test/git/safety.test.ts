import { existsSync } from 'node:fs';
import { readFile, readlink, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RepoOperations } from '../../src/core/ops/operations';
import { readRefState } from '../../src/core/ops/refState';
import { KEEP_REFS, takeSnapshot } from '../../src/core/ops/snapshot';
import { RepoData } from '../../src/core/repo/repoData';
import { Repository } from '../../src/core/repo/repository';
import type { RewriteEntry } from '../../src/shared/rewrite';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/** The safety review's scenarios: each one used to lose work, or let Undo take other work away. */
describe('safety (real git)', () => {
  let test: TestRepo;
  let repo: Repository;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];
  let commits: string[];

  beforeEach(async () => {
    test = await TestRepo.create();
    commits = [
      await test.commit('base', { files: { 'a.txt': 'a\n', 'shared.txt': 'base\n' } }),
      await test.commit('one', { files: { 'one.txt': 'one\n' } }),
      await test.commit('two', { files: { 'two.txt': 'two\n' } }),
      await test.commit('three', { files: { 'three.txt': 'three\n' } }),
    ];
    ({ repo, ops, run, dispose } = await openOps(test, { rebaseScript: REBASE_SCRIPT }));
  });

  afterEach(() => dispose());

  const read = (file: string) => readFile(join(test.path, file), 'utf8');
  const stashes = () => test.git('stash', 'list', '--format=%gs');

  /** Stops a history edit at `two` (an edit line). */
  async function stopAtEdit(): Promise<void> {
    const [base, one, two, three] = commits;
    const entries: RewriteEntry[] = [
      { sha: one!, action: 'pick' },
      { sha: two!, action: 'edit' },
      { sha: three!, action: 'pick' },
    ];
    expect(await run({ kind: 'rewrite', base: base!, entries })).toMatchObject({ status: 'stopped' });
  }

  /** Stops a merge on a conflict in shared.txt. */
  async function stopOnConflict(): Promise<void> {
    await test.checkoutNew('side', commits[0]);
    await test.commit('side edit', { files: { 'shared.txt': 'side\n' } });
    await test.checkout('main');
    await test.commit('main edit', { files: { 'shared.txt': 'main\n' } });
    expect(await run({ kind: 'merge', source: 'side', strategy: 'auto' })).toMatchObject({
      status: 'conflicts',
    });
  }

  it('aborting at an edit stop keeps the edits made there, as a stash', async () => {
    await stopAtEdit();
    await test.write('two.txt', 'edited while stopped\n');
    const plan = await ops.plan({ kind: 'abort' });
    expect(plan.destructive).toBe(true);
    expect(plan.notices.map((n) => n.text).join('\n')).toMatch(/saves them as a stash/);

    const result = await ops.execute(plan.id);
    expect(result.status).toBe('done');
    expect(result.message).toBe('Your changes since git stopped were saved as stash@{0}.');
    expect((await ops.opState()).kind).toBeUndefined();
    expect(await read('two.txt')).toBe('two\n');
    expect(await stashes()).toMatch(/changes saved before/);
    await test.git('stash', 'apply');
    expect(await read('two.txt')).toBe('edited while stopped\n');
  });

  it('aborting after resolving a conflict keeps the resolution, as a stash', async () => {
    await stopOnConflict();
    await writeFile(join(test.path, 'shared.txt'), 'hand-merged\n');
    await test.git('add', 'shared.txt');
    const result = await run({ kind: 'abort' });
    // One thing at a time: not that nothing changed as well.
    expect(result).toMatchObject({
      outcome: 'Aborted the merge',
      message: 'Your changes since git stopped were saved as stash@{0}.',
    });
    expect(await read('shared.txt')).toBe('main\n');
    await test.git('stash', 'apply');
    expect(await read('shared.txt')).toBe('hand-merged\n');
  });

  it('aborting a stop nobody touched saves nothing and needs no review', async () => {
    await stopOnConflict();
    const plan = await ops.plan({ kind: 'abort' });
    expect(plan.destructive).toBe(false);
    expect((await ops.execute(plan.id)).message).not.toMatch(/stash/);
    expect(await stashes()).toBe('');
  });

  it('skipping at an edit stop says what it does and keeps the edits', async () => {
    await stopAtEdit();
    await test.write('extra.txt', 'new while stopped\n');
    await test.git('add', 'extra.txt');
    const plan = await ops.plan({ kind: 'skip' });
    expect(plan.commands[0]!.explanation).toMatch(/it stays as it is/);
    expect(plan.destructive).toBe(true);
    const result = await ops.execute(plan.id);
    expect(result.message).toMatch(/saved as stash@\{0\}/);
    expect(existsSync(join(test.path, 'extra.txt'))).toBe(false);
    expect(await test.log('HEAD')).toEqual(['three', 'two', 'one', 'base']);
  });

  it('a hard reset keeps files saved after it was planned: Undo brings them back', async () => {
    const plan = await ops.plan({ kind: 'reset', to: 'HEAD', mode: 'hard' });
    expect(plan.destructive).toBe(false); // clean when planned
    await test.write('a.txt', 'saved after the plan\n');
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await read('a.txt')).toBe('a\n');
    expect((await ops.undo()).status).toBe('done');
    expect(await read('a.txt')).toBe('saved after the plan\n');
  });

  it('keeps the snapshots Undo needs with refs, and lets go of them when no entry needs them', async () => {
    await test.write('a.txt', 'work\n');
    await run({ kind: 'reset', to: 'HEAD~1', mode: 'hard' });
    const keep = async () =>
      (await test.git('for-each-ref', '--format=%(refname)', KEEP_REFS)).split('\n').filter(Boolean);
    await expect.poll(keep).toHaveLength(1);
    // Undone, the entry can be redone: still needed.
    await ops.undo();
    await expect.poll(keep).toHaveLength(1);
    // A new operation clears Redo: nothing needs the snapshot any more.
    await run({ kind: 'createBranch', name: 'x', at: 'HEAD' });
    await expect.poll(keep).toHaveLength(0);
  });

  it('refuses an Undo whose snapshot is gone, and leaves the refs alone', async () => {
    await test.write('a.txt', 'work\n');
    await run({ kind: 'reset', to: 'HEAD~1', mode: 'hard' });
    const before = await readRefState(repo);
    const keepRefs = (await test.git('for-each-ref', '--format=%(refname)', KEEP_REFS)).split('\n');
    for (const ref of [...keepRefs.filter(Boolean), 'refs/lanefold/backup'])
      await test.git('update-ref', '-d', ref);
    await test.git('reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all');
    await test.git('gc', '--prune=now', '--quiet');
    expect(await ops.undo()).toMatchObject({ status: 'refused', errorKind: 'snapshotGone' });
    expect(await readRefState(repo)).toEqual(before);
  });

  it('a snapshot never records HEAD for the index when git cannot write it (a lock)', async () => {
    await test.write('a.txt', 'staged\n');
    await test.git('add', 'a.txt');
    await writeFile(join(test.path, '.git', 'index.lock'), '');
    // write-tree needs the lock; only a conflict (unmerged entries) may stand in HEAD's tree.
    await expect(takeSnapshot(repo, 'test')).rejects.toThrow(/index\.lock/);
  });

  it('a snapshot during a conflict keeps the working tree, with HEAD standing in for the index', async () => {
    await stopOnConflict();
    await writeFile(join(test.path, 'shared.txt'), 'half resolved\n');
    const snapshot = await takeSnapshot(repo, 'test');
    expect(await test.git('show', `${snapshot}:shared.txt`)).toBe('half resolved');
    expect(await test.git('rev-parse', `${snapshot}^1^{tree}`)).toBe(
      await test.git('rev-parse', 'HEAD^{tree}'),
    );
  });

  it('Undo leaves a branch alone that is checked out in another worktree', async () => {
    await run({ kind: 'createBranch', name: 'topic', at: 'HEAD~1' });
    await test.git('worktree', 'add', '-q', join(test.path, '..', `wt-${Date.now()}`), 'topic');
    expect(await ops.undo()).toMatchObject({ status: 'refused', errorKind: 'branchInWorktree' });
    expect(await test.rev('topic')).toBe(commits[2]);
  });

  it('refuses a merge whose source moved since it was planned (a fetch)', async () => {
    await test.git('update-ref', 'refs/remotes/origin/side', commits[1]!);
    await test.checkoutNew('older', commits[0]);
    const plan = await ops.plan({ kind: 'merge', source: 'origin/side', strategy: 'auto' });
    await test.git('update-ref', 'refs/remotes/origin/side', commits[3]!);
    expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
    expect(await test.rev('HEAD')).toBe(commits[0]);
  });

  it('undoing a commit made in detached HEAD brings its changes back', async () => {
    await test.git('switch', '-q', '--detach', 'HEAD');
    await test.write('detached.txt', 'made detached\n');
    await test.git('add', 'detached.txt');
    expect((await run({ kind: 'commit', message: 'detached work' })).status).toBe('done');
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(commits[3]);
    expect(await read('detached.txt')).toBe('made detached\n');
    expect(await test.git('status', '--porcelain')).toBe('A  detached.txt');
  });

  it('restoring a file over an ignored local copy keeps that copy for Undo', async () => {
    await test.commit('tracked once', { files: { 'settings.local.json': '{"old": true}\n' } });
    const old = await test.rev('HEAD');
    await test.git('rm', '-q', '--cached', 'settings.local.json');
    await test.commit('ignore it', { files: { '.gitignore': 'settings.local.json\n' } });
    await test.write('settings.local.json', '{"mine": true}\n');
    const plan = await ops.plan({ kind: 'restoreFiles', source: old, paths: ['settings.local.json'] });
    expect(plan.destructive).toBe(true);
    await ops.execute(plan.id);
    expect(await read('settings.local.json')).toBe('{"old": true}\n');
    expect((await ops.undo()).status).toBe('done');
    expect(await read('settings.local.json')).toBe('{"mine": true}\n');
  });

  describe('ignored paths during review and recovery', () => {
    async function targetWith(path: string, ignore: string) {
      const target = await test.commit('tracked once', { files: { [path]: 'shared\n' } });
      await test.commit('keep local', { files: { [path]: null, '.gitignore': ignore + '\n' } });
      return target;
    }

    async function expectProtected(direction: 'undo' | 'redo', path = '.env') {
      const before = await readRefState(repo);
      const index = await test.git('ls-files', '--stage', '-z');
      const history = ops.undoInfo;
      await test.write(path, 'private v2\n');
      expect(await ops[direction]()).toMatchObject({
        status: 'refused',
        errorKind: 'dirtyWorkTree',
        message: expect.stringContaining(path),
      });
      expect(await read(path)).toBe('private v2\n');
      expect(await readRefState(repo)).toEqual(before);
      expect(await test.git('ls-files', '--stage', '-z')).toBe(index);
      expect(ops.undoInfo).toEqual(history);
      await test.remove(path);
      expect((await ops[direction]()).status).toBe('done');
    }

    it.each(['undo', 'redo'] as const)(
      'protects a new ignored file on %s and allows retry',
      async (direction) => {
        const at = await targetWith('.env', '.env');
        await test.git('branch', 'legacy', at);
        if (direction === 'undo') await test.checkout('legacy');
        expect(
          (await run({ kind: 'checkout', target: direction === 'undo' ? 'main' : 'legacy' })).status,
        ).toBe('done');
        if (direction === 'redo') expect((await ops.undo()).status).toBe('done');
        await expectProtected(direction);
        expect(await read('.env')).toBe('shared\n');
      },
    );

    it('protects a new ignored file when undoing a hard reset', async () => {
      const at = await targetWith('.env', '.env');
      const to = await test.rev('HEAD');
      await test.git('reset', '--hard', at);
      expect((await run({ kind: 'reset', mode: 'hard', to })).status).toBe('done');
      await expectProtected('undo');
      expect(await read('.env')).toBe('shared\n');
    });

    it('keeps the reviewed ignored copy for Undo and protects later edits on Redo', async () => {
      const to = await targetWith('.env', '.env');
      await test.write('.env', 'private v1\n');
      expect((await run({ kind: 'reset', mode: 'hard', to })).status).toBe('done');
      expect(await read('.env')).toBe('shared\n');
      expect((await ops.undo()).status).toBe('done');
      expect(await read('.env')).toBe('private v1\n');
      await expectProtected('redo');
      expect(await read('.env')).toBe('shared\n');
    });

    for (const kind of ['reset', 'restoreFiles'] as const) {
      it.each(['new', 'edited'])('protects %s ignored files after reviewing ' + kind, async (change) => {
        const to = await targetWith('.env', '.env');
        if (change === 'edited') await test.write('.env', 'private v1\n');
        const plan = await ops.plan(
          kind === 'reset' ? { kind, mode: 'hard', to } : { kind, source: to, paths: ['.env'] },
        );
        expect(plan.blocked).toBeFalsy();
        const before = await readRefState(repo);
        await test.write('.env', 'private v2\n');
        const blob = await test.git('hash-object', '.env');
        expect(await ops.execute(plan.id)).toMatchObject({
          status: 'refused',
          errorKind: 'stale',
          message: expect.stringContaining('.env'),
        });
        expect(await read('.env')).toBe('private v2\n');
        expect(await readRefState(repo)).toEqual(before);
        await expect(test.git('cat-file', '-t', blob)).rejects.toThrow();
      });
    }

    it.skipIf(process.platform === 'win32')(
      'protects a dangling ignored link on Undo of a discard',
      async () => {
        await test.write('.env', 'original\n');
        expect((await run({ kind: 'discard', paths: ['.env'] })).status).toBe('done');
        await writeFile(join(test.path, '.git', 'info', 'exclude'), '.env\n', { flag: 'a' });
        await symlink('absent', join(test.path, '.env'));
        expect(await ops.undo()).toMatchObject({
          status: 'refused',
          message: expect.stringContaining('.env'),
        });
        expect(await readlink(join(test.path, '.env'))).toBe('absent');
      },
    );

    it('rechecks an ignored .gitignore before Stop Tracking updates it', async () => {
      await writeFile(join(test.path, '.git', 'info', 'exclude'), '.gitignore\n', { flag: 'a' });
      await test.write('.gitignore', 'private-v1\n');
      const plan = await ops.plan({ kind: 'stopTracking', paths: ['a.txt'], ignore: true });
      await test.write('.gitignore', 'private-v2\n');
      expect(await ops.execute(plan.id)).toMatchObject({
        status: 'refused',
        errorKind: 'stale',
        message: expect.stringContaining('.gitignore'),
      });
      expect(await read('.gitignore')).toBe('private-v2\n');
      expect(await test.git('ls-files', 'a.txt')).toBe('a.txt');
    });

    it('protects an ignored copy when only the stash snapshot would write that file', async () => {
      await test.write('.env', 'original\n');
      expect((await run({ kind: 'stashPush', includeUntracked: true })).status).toBe('done');
      await writeFile(join(test.path, '.git', 'info', 'exclude'), '.env\n', { flag: 'a' });
      await expectProtected('undo');
      expect(await read('.env')).toBe('original\n');
      expect(await stashes()).toBe('');
    });

    it('checks a hard reset to HEAD when the file is absent from the index', async () => {
      await test.commit('local settings', { files: { '.env': 'shared\n' } });
      await writeFile(join(test.path, '.git', 'info', 'exclude'), '.env\n', { flag: 'a' });
      await test.git('rm', '-q', '.env');
      const plan = await ops.plan({ kind: 'reset', mode: 'hard', to: 'HEAD' });
      await test.write('.env', 'private\n');
      expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
      expect(await read('.env')).toBe('private\n');
      expect(await test.git('ls-files', '.env')).toBe('');
    });

    it('protects the ignored file above an incoming path on Undo', async () => {
      const at = await targetWith('settings/template', 'settings');
      await test.git('branch', 'legacy', at);
      await test.checkout('legacy');
      expect((await run({ kind: 'checkout', target: 'main' })).status).toBe('done');
      await expectProtected('undo', 'settings');
      expect(await read('settings/template')).toBe('shared\n');
    });

    it('blocks a hard reset over an ignored folder and names the file inside', async () => {
      const to = await targetWith('settings', 'settings/');
      await test.write('settings/private', 'private\n');
      const plan = await ops.plan({ kind: 'reset', mode: 'hard', to });
      expect(plan.blocked).toBe(true);
      expect(plan.notices.some((n) => n.text.includes('settings/private'))).toBe(true);
      expect((await ops.execute(plan.id)).status).toBe('refused');
      expect(await read('settings/private')).toBe('private\n');
    });

    it('leaves unrelated ignored files alone through review, reset, Undo and Redo', async () => {
      const to = await targetWith('settings/template', 'settings/');
      const plan = await ops.plan({ kind: 'reset', mode: 'hard', to });
      await test.write('settings/private', 'private\n');
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect((await ops.undo()).status).toBe('done');
      expect((await ops.redo()).status).toBe('done');
      expect(await read('settings/private')).toBe('private\n');
    });

    it('blocks create and switch but can create and undo the branch without switching', async () => {
      const at = await targetWith('.env', '.env');
      await test.write('.env', 'personal\n');
      const before = await readRefState(repo);
      const create = { kind: 'createBranch', name: 'legacy', at } as const;
      const plan = await ops.plan({ ...create, checkout: true });
      expect(plan.blocked).toBe(true);
      expect(plan.notices).toContainEqual(
        expect.objectContaining({
          level: 'danger',
          text: expect.stringMatching(/ignored.*\.env.*Switch to the new branch/),
        }),
      );
      expect((await ops.execute(plan.id)).status).toBe('refused');
      expect(await readRefState(repo)).toEqual(before);
      expect((await run({ ...create, checkout: false })).status).toBe('done');
      expect(await test.rev('legacy')).toBe(at);
      expect(await test.git('branch', '--show-current')).toBe('main');
      expect(await read('.env')).toBe('personal\n');
      expect((await ops.undo()).status).toBe('done');
      expect(await readRefState(repo)).toEqual(before);
      expect(await read('.env')).toBe('personal\n');
    });

    for (const kind of ['local', 'detached', 'new tracking branch', 'existing tracking branch'] as const) {
      it(`checks the actual checkout destination (${kind})`, async () => {
        const at = await targetWith('.env', '.env');
        await test.write('.env', 'personal\n');
        if (kind === 'local' || kind === 'existing tracking branch') await test.git('branch', 'legacy', at);
        await test.git('remote', 'add', 'origin', test.path);
        await test.git(
          'update-ref',
          'refs/remotes/origin/legacy',
          kind === 'existing tracking branch' ? 'HEAD' : at,
        );
        const before = await readRefState(repo);
        const target = kind === 'local' ? 'legacy' : kind === 'detached' ? at : 'origin/legacy';
        const plan = await ops.plan({ kind: 'checkout', target, detach: kind === 'detached' });
        expect(plan.blocked).toBe(true);
        expect(plan.notices).toContainEqual(
          expect.objectContaining({ level: 'danger', text: expect.stringMatching(/ignored.*\.env/) }),
        );
        expect((await ops.execute(plan.id)).status).toBe('refused');
        expect(await readRefState(repo)).toEqual(before);
        expect(await read('.env')).toBe('personal\n');
      });
    }

    it('names both ignored files without a redundant disclosure', async () => {
      const files = { 'a.env': 'shared', 'b.env': 'shared' };
      const target = await test.commit('shared', { files });
      await test.commit('local', { files: { 'a.env': null, 'b.env': null, '.gitignore': '*.env\n' } });
      await test.write('a.env', 'mine');
      await test.write('b.env', 'mine');
      const plan = await ops.plan({ kind: 'checkout', target, detach: true });
      expect(plan.notices[0]).toEqual({
        level: 'danger',
        headline: 'Switching would overwrite 2 ignored files.',
        text: 'Switching would overwrite 2 ignored files. a.env and b.env. Move these files to a safe place before switching.',
      });
    });

    it('summarizes ignored paths and separates tracked edits without offering to stash ignored files', async () => {
      const paths = ['a.env', 'b.env', 'c.env', 'd.env', 'z.env'];
      const target = await test.commit('shared', {
        files: { ...Object.fromEntries(paths.map((path) => [path, 'shared\n'])), 'notes.txt': 'branch\n' },
      });
      await test.commit('local', {
        files: {
          ...Object.fromEntries(paths.map((path) => [path, null])),
          '.gitignore': '*.env\n',
          'notes.txt': 'base\n',
        },
      });
      for (const path of paths) await test.write(path, 'private\n');
      await test.write('notes.txt', 'draft\n');
      const plan = await ops.plan({ kind: 'checkout', target, detach: true, carry: true });
      expect(plan.blocked).toBe(true);
      expect(plan.notices[0]).toMatchObject({
        level: 'danger',
        headline: 'Switching would overwrite 5 ignored files.',
        text: 'Switching would overwrite 5 ignored files. a.env, b.env and 3 more files. Move these files to a safe place before switching. Review your edits to notes.txt once the ignored files are safe.',
        paths,
      });
      expect(plan.carryOver).toBeUndefined();
      expect(plan.commands.map((command) => command.args[0])).toEqual(['switch']);
      expect((await ops.execute(plan.id)).status).toBe('refused');
      for (const path of paths) expect(await read(path)).toBe('private\n');
      expect(await read('notes.txt')).toBe('draft\n');
    });

    it.each([
      ['config/template', 'config', 'config'],
      ['config', 'config/local.env', 'config/'],
      ['config', 'config/deep/local.env', '*.env'],
    ])('protects the ignored path %s would replace at %s', async (tracked, local, ignore) => {
      const at = await targetWith(tracked, ignore);
      await test.write(local, 'personal\n');
      const plan = await ops.plan({ kind: 'checkout', target: at, detach: true });
      expect(plan.blocked).toBe(true);
      expect(plan.notices.some((n) => n.text.includes('config'))).toBe(true);
      expect((await ops.execute(plan.id)).status).toBe('refused');
      expect(await read(local)).toBe('personal\n');
    });

    it.skipIf(process.platform === 'win32')(
      'protects a dangling ignored link in a parent folder',
      async () => {
        const at = await targetWith('config/template', 'config');
        await symlink('absent', join(test.path, 'config'));
        const plan = await ops.plan({ kind: 'createBranch', name: 'legacy', at, checkout: true });
        expect(plan.blocked).toBe(true);
        expect((await ops.execute(plan.id)).status).toBe('refused');
        expect(await readlink(join(test.path, 'config'))).toBe('absent');
      },
    );

    it('names the specific file under an ignored parent', async () => {
      const file = 'config/dev/settings';
      const at = await targetWith(file, 'config/');
      await test.write(file, 'personal\n');
      const plan = await ops.plan({ kind: 'checkout', target: at, detach: true });
      expect(plan.blocked).toBe(true);
      expect(plan.notices.some((notice) => notice.text.includes(file))).toBe(true);
      expect(await read(file)).toBe('personal\n');
    });

    it('does not block an ignored sibling of an incoming file', async () => {
      const at = await targetWith('config/template', 'config/');
      await test.write('config/local', 'personal\n');
      expect((await run({ kind: 'createBranch', name: 'legacy', at, checkout: true })).status).toBe('done');
      expect(await read('config/local')).toBe('personal\n');
      expect(await read('config/template')).toBe('shared\n');
    });

    it('keeps an ignored file that appears after reviewing a new branch', async () => {
      const at = await targetWith('.env', '.env');
      const plan = await ops.plan({ kind: 'createBranch', name: 'legacy', at, checkout: true });
      expect(plan.blocked).toBeFalsy();
      const before = await readRefState(repo);
      await test.write('.env', 'personal\n');
      expect(await ops.execute(plan.id)).toMatchObject({
        status: 'refused',
        errorKind: 'stale',
        message: expect.stringContaining('.env'),
      });
      expect(await readRefState(repo)).toEqual(before);
      expect(await read('.env')).toBe('personal\n');
    });
  });

  it('taking a side checks the file is conflicted and keeps an edited version as .orig', async () => {
    await stopOnConflict();
    await expect(ops.resolveConflict('a.txt', 'theirs')).rejects.toThrow(/not conflicted/);
    await expect(ops.resolveConflict('shared.txt', 'force' as 'ours')).rejects.toThrow(/Unknown side/);
    // Untouched since git stopped: nothing to keep.
    expect(await ops.resolveConflict('shared.txt', 'theirs')).toEqual({ backup: undefined });
    expect(await read('shared.txt')).toBe('side\n');
    await writeFile(join(test.path, 'shared.txt'), 'my careful resolution\n');
    expect(await ops.resolveConflict('shared.txt', 'markers')).toEqual({ backup: 'shared.txt.orig' });
    expect(await read('shared.txt.orig')).toBe('my careful resolution\n');
    expect(await read('shared.txt')).toContain('<<<<<<<');
  });

  it('plans amending a root commit that was already pushed', async () => {
    const root = await TestRepo.create();
    try {
      await root.commit('only');
      await root.git('remote', 'add', 'origin', root.path);
      await root.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
      await root.git('config', 'branch.main.remote', 'origin');
      await root.git('config', 'branch.main.merge', 'refs/heads/main');
      const rootRepo = (await Repository.open(root.runner, root.path))!;
      const rootData = new RepoData(rootRepo);
      const rootOps = new RepoOperations(rootRepo, rootData);
      const plan = await rootOps.plan({ kind: 'commit', message: 'reworded', amend: true });
      expect(plan.blocked).toBeFalsy();
      expect(plan.notices.map((n) => n.text).join('\n')).toMatch(/already on origin\/main/);
      rootOps.dispose();
      rootData.dispose();
    } finally {
      await root.dispose();
    }
  });

  it('deletes with -d only what git agrees is merged (into the upstream, when there is one)', async () => {
    await test.branch('topic', 'HEAD~1');
    // Merged into HEAD, but its upstream lacks it: git would refuse -d.
    await test.git('remote', 'add', 'origin', test.path);
    await test.git('update-ref', 'refs/remotes/origin/topic', commits[0]!);
    await test.git('config', 'branch.topic.remote', 'origin');
    await test.git('config', 'branch.topic.merge', 'refs/heads/topic');
    const plan = await ops.plan({ kind: 'deleteBranch', name: 'topic' });
    expect(plan.commands[0]!.args).toEqual(['branch', '-D', '--end-of-options', 'topic']);
    expect((await ops.execute(plan.id)).status).toBe('done');
  });

  describe('a stopped operation is only ever finished as itself', () => {
    it('a rebase aborted outside Lanefold is forgotten; a later rebase is not journaled as it', async () => {
      await stopAtEdit();
      await test.git('rebase', '--abort');
      // A week of other work, then a rebase in a terminal.
      await test.git('branch', 'later');
      await test.tag('v1');
      await test.checkoutNew('upstream', commits[0]);
      await test.commit('upstream work', { files: { 'up.txt': 'up\n' } });
      await test.checkout('main');
      await test.git('rebase', '-q', 'upstream');
      await ops.opState();
      expect(ops.undoInfo.undo).toBeUndefined();
    });

    it('a history edit continued in a terminal is still one undoable step', async () => {
      await stopAtEdit();
      await test.write('extra.txt', 'amended in\n');
      await test.git('add', 'extra.txt');
      await test.git('-c', 'core.editor=true', 'rebase', '--continue');
      await ops.opState();
      expect(ops.undoInfo.undo).toBe('Edit history of main');
      expect((await ops.undo()).status).toBe('done');
      expect(await test.rev('main')).toBe(commits[3]);
    });

    it('when it finishes through Lanefold, Undo restores the branch only, not refs made meanwhile', async () => {
      await stopAtEdit();
      await test.tag('made-while-stopped');
      const continued = await run({ kind: 'continue' });
      expect(continued.status).toBe('done');
      expect((await ops.undo()).status).toBe('done');
      expect(await test.rev('main')).toBe(commits[3]);
      expect(await test.git('tag', '--list', 'made-while-stopped')).toBe('made-while-stopped');
    });

    it('Continue on a different merge started in a terminal does not finish the old record', async () => {
      await stopOnConflict();
      await test.git('merge', '--abort');
      await test.checkoutNew('other', commits[0]);
      await test.commit('other edit', { files: { 'shared.txt': 'other\n' } });
      await test.checkout('main');
      await test.git('merge', 'other').catch(() => undefined);
      await writeFile(join(test.path, 'shared.txt'), 'resolved\n');
      await test.git('add', 'shared.txt');
      const mainBefore = await test.rev('main');
      const result = await run({ kind: 'continue' });
      expect(result.status).toBe('done');
      // Not "Merge side into main" with that merge's starting point: it was aborted.
      expect(result.entry?.title).toBe('Conclude the merge');
      expect((await ops.undo()).status).toBe('done');
      expect(await test.rev('main')).toBe(mainBefore);
    });
  });
});
