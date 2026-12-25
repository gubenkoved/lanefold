import { cpSync } from 'node:fs';
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { JOURNALED } from '../../src/core/ops/undoReach';
import { readFileDiff } from '../../src/core/repo/lineStaging';
import { readWorktrees } from '../../src/core/repo/worktrees';
import { isFinal, type Operation, type OperationKind } from '../../src/shared/operations';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/**
 * What the review says of Undo, held against what Undo does. Each kind of operation runs in a
 * repository with a remote; all there is to change is read before it, after it and after Undo.
 */
describe('what the review says Undo does (real git)', () => {
  let remote: TestRepo;
  let t: TestRepo;
  let h: OpsHarness;
  let c: { base: string; one: string; two: string; feature: string; side: string };
  /** The two repositories, built once: each test gets a copy. */
  let made: { remote: TestRepo; t: TestRepo };

  beforeAll(async () => {
    const [bare, repo] = await Promise.all([TestRepo.create({ bare: true }), TestRepo.create()]);
    made = { remote: bare, t: repo };
    const base = await repo.commit('base', {
      files: { 'a.txt': 'a\n', 'b.txt': 'b\n', '.gitignore': '*.log\n' },
    });
    await repo.checkoutNew('feature');
    const feature = await repo.commit('feature', { files: { 'f.txt': 'f\n' } });
    await repo.checkoutNew('side', 'main');
    const side = await repo.commit('side', { files: { 'a.txt': 'side\n' } });
    await repo.checkout('main');
    await repo.git('tag', 'v1');
    await repo.addRemote('origin', bare);
    await repo.git('push', '-q', '-u', 'origin', 'main', 'feature', 'v1');
    const one = await repo.commit('one', { files: { 'one.txt': '1\n' } });
    const two = await repo.commit('two', { files: { 'two.txt': '2\n' } });
    c = { base, one, two, feature, side };
  });
  afterAll(async () => {
    await made.t.dispose();
    await made.remote.dispose();
  });

  beforeEach(async () => {
    [remote, t] = await Promise.all([
      TestRepo.create({ bare: true }),
      TestRepo.create({
        runnerOptions: {
          env: {
            GIT_CONFIG_COUNT: '1',
            GIT_CONFIG_KEY_0: 'protocol.file.allow',
            GIT_CONFIG_VALUE_0: 'always',
          },
        },
      }),
    ]);
    cpSync(made.remote.path, remote.path, { recursive: true });
    cpSync(made.t.path, t.path, { recursive: true });
    await t.at('2024-02-01').git('remote', 'set-url', 'origin', remote.path);
    h = await openOps(t, { rebaseScript: REBASE_SCRIPT });
  });
  afterEach(async () => {
    await h.dispose();
    await remote.dispose();
  });

  const read = (path: string) => readFile(join(t.path, path), 'utf8').catch(() => '(none)');
  const contents = async (list: string) => {
    const files = [...new Set(list.split('\0').filter((path) => path && !path.endsWith('/')))].sort();
    return Object.fromEntries(await Promise.all(files.map(async (path) => [path, await read(path)])));
  };
  /** The values under their names, all read at the same time. */
  async function all<T extends Record<string, unknown>>(facts: {
    [K in keyof T]: Promise<T[K]>;
  }): Promise<T> {
    const values = await Promise.all(Object.values(facts));
    return Object.fromEntries(Object.keys(facts).map((name, i) => [name, values[i]])) as T;
  }
  const lines = (text: string) => text.split('\n');
  /**
   * `here`: what is Undo's to put back, which is branches, tags, HEAD, the index, the files and the
   * stash list. `elsewhere`: what is not, which is the remote, the settings, other folders, and what
   * git is in the middle of. `tracking`: what a pull learns of the remote, which stays.
   */
  async function everything() {
    const refs = t.git('for-each-ref', '--format=%(refname) %(objectname)').then(lines);
    const named = (...under: string[]) =>
      refs.then((all) => all.filter((ref) => under.some((prefix) => ref.startsWith(`refs/${prefix}/`))));
    const untracked = ['ls-files', '-z', '--others', '--exclude-standard'];
    return {
      here: await all({
        head: t.git('rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'),
        refs: named('heads', 'tags'),
        index: t.git('ls-files', '--stage'),
        files: t.git(...untracked, '--cached').then(contents),
        stashes: t.git('stash', 'list', '--format=%H %gs'),
      }),
      elsewhere: await all({
        remote: remote.git('for-each-ref'),
        settings: read('.git/config').then((text) => lines(text).filter(Boolean).sort()),
        ignored: t.git(...untracked, '--ignored').then(contents),
        worktrees: readdir(join(t.path, '.git/worktrees')).catch(() => []),
        submodule: readdir(join(t.path, 'lib')).catch(() => []),
        doing: h.ops.opState().then(({ kind }) => kind),
        bisect: named('bisect'),
      }),
      tracking: await named('remotes'),
    };
  }
  type Everything = Awaited<ReturnType<typeof everything>>;

  /** Where Undo should go back to, when that is not right before the operation. */
  let start: Everything | undefined;
  beforeEach(() => (start = undefined));

  const edit = () => t.write('a.txt', 'mine\n');
  /** Stops a merge or a rebase in a conflict over a.txt, started by Lanefold or by hand. */
  async function stop(kind: 'merge' | 'rebase', by: 'lanefold' | 'hand' = 'lanefold') {
    await t.commit('three', { files: { 'a.txt': 'three\n' } });
    start = await everything();
    if (by === 'hand')
      await t.runner.run({
        cwd: t.path,
        args: [kind, 'side'],
        env: { GIT_EDITOR: 'true' },
        okExitCodes: [0, 1],
      });
    else
      await h.attempt(
        kind === 'merge'
          ? { kind, source: 'side', strategy: 'auto' }
          : { kind, onto: 'side', updateRefs: false },
      );
    expect((await h.ops.opState()).kind).toBe(kind);
  }
  const resolve = async () => {
    await t.write('a.txt', 'resolved\n');
    await t.git('add', 'a.txt');
  };
  const stash = async () => {
    await edit();
    await t.git('stash', 'push', '-q', '-m', 'mine');
    return t.rev('refs/stash');
  };
  const submodule = async () => {
    await t.git('submodule', 'add', '-q', '--', remote.path, 'lib');
    await t.git('commit', '-q', '-m', 'Add lib');
  };
  const pushedMeanwhile = async () => {
    await t.git('push', '-q', 'origin', `${c.feature}:refs/heads/new`, `${c.feature}:refs/tags/new`);
    await t.git('update-ref', '-d', 'refs/remotes/origin/new');
  };

  /** One plain case of each kind: the list has to be whole, or this file does not compile. */
  const CASES: Record<OperationKind, () => Operation | Promise<Operation>> = {
    checkout: async () => {
      await edit();
      return { kind: 'checkout', target: 'side', leave: true };
    },
    createBranch: () => ({ kind: 'createBranch', name: 'new', at: 'side', checkout: true }),
    deleteBranch: () => ({ kind: 'deleteBranch', name: 'side', force: true }),
    deleteBranches: () => ({ kind: 'deleteBranches', names: ['side', 'feature'] }),
    renameBranch: () => ({ kind: 'renameBranch', from: 'feature', to: 'renamed' }),
    moveBranch: () => ({ kind: 'moveBranch', name: 'side', to: c.one }),
    createTag: () => ({ kind: 'createTag', name: 'v2', at: 'main', message: 'Two' }),
    deleteTag: () => ({ kind: 'deleteTag', name: 'v1' }),
    deleteTags: () => ({ kind: 'deleteTags', names: ['v1'] }),
    moveTag: () => ({ kind: 'moveTag', name: 'v1', to: c.two }),
    reset: async () => {
      await edit();
      return { kind: 'reset', to: c.one, mode: 'hard' };
    },
    cherryPick: () => ({ kind: 'cherryPick', commits: [c.feature] }),
    revert: () => ({ kind: 'revert', commits: [c.one] }),
    merge: () => ({ kind: 'merge', source: 'feature', strategy: 'auto' }),
    rebase: () => ({ kind: 'rebase', onto: 'feature' }),
    rewrite: () => ({
      kind: 'rewrite',
      base: c.base,
      entries: [
        { sha: c.one, action: 'pick' },
        { sha: c.two, action: 'drop' },
      ],
    }),
    amendInto: async () => {
      await t.write('one.txt', 'better\n');
      await t.git('add', 'one.txt');
      return { kind: 'amendInto', commit: c.one };
    },
    commit: async () => {
      await edit();
      await t.git('add', 'a.txt');
      return { kind: 'commit', message: 'Mine' };
    },
    discard: async () => {
      await edit();
      await t.write('new.txt', 'new\n');
      return { kind: 'discard', paths: ['a.txt', 'new.txt'] };
    },
    discardLines: async () => {
      await edit();
      const { fingerprint } = await readFileDiff(h.repo, 'a.txt', 'unstaged');
      return { kind: 'discardLines', path: 'a.txt', fingerprint, selection: { hunks: [0] } };
    },
    restoreFiles: () => ({ kind: 'restoreFiles', source: 'side', paths: ['a.txt'] }),
    stopTracking: () => ({ kind: 'stopTracking', paths: ['b.txt'], ignore: true }),
    clean: async () => {
      await t.write('new/file.txt', 'new\n');
      return { kind: 'clean' };
    },
    applyFileChanges: () => ({ kind: 'applyFileChanges', commit: c.feature, paths: ['f.txt'] }),
    applyPatch: async () => {
      const file = join(dirname(t.path), 'feature.patch');
      await writeFile(file, await t.gitRaw('format-patch', '-1', '--stdout', c.feature));
      return { kind: 'applyPatch', file, commit: true };
    },
    stashPush: async () => {
      await edit();
      return { kind: 'stashPush', message: 'mine' };
    },
    stashApply: async () => ({ kind: 'stashApply', stash: await stash(), pop: true, index: true }),
    stashDrop: async () => ({ kind: 'stashDrop', stash: await stash() }),
    stashBranch: async () => ({ kind: 'stashBranch', stash: await stash(), name: 'unstashed' }),
    stashStore: async () => {
      const commit = await stash();
      await t.git('stash', 'drop', '-q');
      return { kind: 'stashStore', commit };
    },
    pull: async () => {
      await t.git('push', '-q', '-f', 'origin', 'feature:main');
      return { kind: 'pull', mode: 'rebase' };
    },
    runGit: () => ({ kind: 'runGit', args: ['checkout', '-b', 'mine', '--track', 'origin/feature'] }),
    continue: async () => {
      await stop('merge');
      await resolve();
      return { kind: 'continue' };
    },
    skip: async () => {
      await stop('rebase');
      return { kind: 'skip' };
    },
    abort: async () => {
      await stop('merge');
      start = await everything();
      return { kind: 'abort' };
    },
    startSplit: async () => {
      // Git got to the commit outside Lanefold: it is still whole.
      const four = await t.commit('four', { files: { 'x.txt': 'x\n', 'y.txt': 'y\n' } });
      start = await everything();
      await h.run({
        kind: 'rewrite',
        base: c.one,
        entries: [
          { sha: c.two, action: 'split' },
          { sha: four, action: 'split' },
        ],
      });
      await t.git('add', '-A');
      await t.git('commit', '-q', '-C', c.two);
      await t.git('rebase', '--continue');
      return { kind: 'startSplit' };
    },
    fetch: async () => {
      await pushedMeanwhile();
      return { kind: 'fetch', remote: 'origin', tags: true };
    },
    push: () => ({ kind: 'push' }),
    pushTag: async () => {
      await t.git('tag', 'v2');
      return { kind: 'pushTag', name: 'v2' };
    },
    deleteRemoteTag: () => ({ kind: 'deleteRemoteTag', name: 'v1' }),
    deleteRemoteBranch: () => ({ kind: 'deleteRemoteBranch', name: 'origin/feature' }),
    deleteRemoteBranches: () => ({ kind: 'deleteRemoteBranches', names: ['origin/feature'] }),
    bisectStart: () => ({ kind: 'bisectStart', bad: 'main', good: [c.base] }),
    bisectMark: async () => {
      await h.run({ kind: 'bisectStart', bad: 'main', good: [c.base] });
      return { kind: 'bisectMark', verdict: 'bad' };
    },
    bisectRun: async () => {
      await h.run({ kind: 'bisectStart', bad: 'main', good: [c.base] });
      return { kind: 'bisectRun', command: 'test ! -f one.txt' };
    },
    addWorktree: () => ({
      kind: 'addWorktree',
      path: join(dirname(t.path), 'tree'),
      newBranch: 'tree',
      at: 'main',
    }),
    removeWorktree: async () => {
      const path = join(dirname(t.path), 'tree');
      await t.git('worktree', 'add', '-q', path, 'side');
      return { kind: 'removeWorktree', path: (await readWorktrees(h.repo)).at(-1)!.path };
    },
    updateSubmodules: async () => {
      await submodule();
      await t.git('submodule', 'deinit', '-q', '-f', 'lib');
      return { kind: 'updateSubmodules', init: true };
    },
    addSubmodule: () => ({ kind: 'addSubmodule', url: remote.path, path: 'lib' }),
    syncSubmodules: async () => {
      await submodule();
      await t.git('config', 'submodule.lib.url', 'elsewhere');
      return { kind: 'syncSubmodules' };
    },
    deinitSubmodules: async () => {
      await submodule();
      return { kind: 'deinitSubmodules', paths: ['lib'] };
    },
    setIdentity: () => ({ kind: 'setIdentity', name: 'Me', email: 'me@example.com', global: false }),
    setUpstream: () => ({ kind: 'setUpstream', branch: 'side', upstream: 'origin/feature' }),
    addRemote: () => ({ kind: 'addRemote', name: 'other', url: remote.path }),
    renameRemote: () => ({ kind: 'renameRemote', from: 'origin', to: 'upstream' }),
    removeRemote: () => ({ kind: 'removeRemote', name: 'origin' }),
    setRemoteUrl: () => ({ kind: 'setRemoteUrl', name: 'origin', url: '/nowhere' }),
    chooseFetched: () => ({ kind: 'chooseFetched', remote: 'origin', mode: 'only', patterns: ['main'] }),
  };

  /** Runs it, and tells what was before, what after, what after Undo, and what the plan said. */
  async function runAndUndo(operation: Operation) {
    const before = start ?? (await everything());
    const plan = await h.ops.plan(operation);
    expect(plan.blocked, plan.notices.map(({ text }) => text).join('\n')).toBeFalsy();
    const result = await h.ops.execute(plan.id);
    // (A commit taken apart waits to be committed in parts: on to the end of the history edit.)
    const splits = operation.kind === 'startSplit';
    expect(result.status, result.message).toBe(splits ? 'stopped' : 'done');
    if (splits) await h.run({ kind: 'continue' });
    const after = await everything();
    expect(after).not.toEqual(before);
    const undone = await h.ops.undo();
    return { plan, before, after, undone, left: await everything() };
  }

  it.each(Object.keys(CASES) as OperationKind[])('%s', async (kind) => {
    const { plan, before, after, undone, left } = await runAndUndo(await CASES[kind]());
    if (plan.undo.takes === 'none') {
      expect(undone.status).toBe('refused');
      expect(left).toEqual(after);
    } else {
      expect(undone.status, undone.message).toBe('done');
      expect(left.here).toEqual(before.here);
      if (plan.undo.takes === 'all') expect(left.elsewhere).toEqual(before.elsewhere);
      else expect(left.elsewhere).not.toEqual(before.elsewhere);
    }
    expect(plan.undo.takes === 'none').toBe(!JOURNALED[kind] || kind === 'abort');
    // Nothing else in the review speaks of it. (A reset has a dialog of its own, which does.)
    if (kind !== 'reset') expect(plan.notices.map(({ text }) => text).join('\n')).not.toMatch(/\bUndo\b/);
  });

  it.each<[string, () => Operation | Promise<Operation>, string]>([
    [
      'a branch deleted here and on the remote',
      () => ({ kind: 'deleteBranch', name: 'feature', force: true, remote: true }),
      'Undo brings feature back here, not on origin',
    ],
    [
      'a branch renamed here and on the remote',
      () => ({ kind: 'renameBranch', from: 'feature', to: 'renamed', remote: true }),
      'Undo renames it back here, not on origin',
    ],
    [
      'untracked and ignored files deleted',
      async () => {
        await t.write('new.txt', 'new\n');
        await t.write('out.log', 'log\n');
        return { kind: 'clean', what: 'all' };
      },
      'Undo brings back the untracked files, not the ignored ones',
    ],
  ])('says what stays of %s, in red', async (_, make, text) => {
    const { plan, before, undone, left } = await runAndUndo(await make());
    expect(plan.undo).toEqual({ takes: 'part', text });
    expect(isFinal(plan)).toBe(true);
    expect(undone.status, undone.message).toBe('done');
    expect(left.here).toEqual(before.here);
    expect(left.elsewhere).not.toEqual(before.elsewhere);
  });

  it('knows that ignored files alone do not come back', async () => {
    await t.write('out.log', 'log\n');
    for (const what of ['ignored', 'all'] as const) {
      const plan = await h.ops.plan({ kind: 'clean', what });
      expect(plan.undo).toEqual({ takes: 'none' });
      expect(isFinal(plan)).toBe(true);
    }
    const { undone } = await runAndUndo({ kind: 'clean', what: 'ignored' });
    expect(undone.status).toBe('refused');
    expect(await read('out.log')).toBe('(none)');
  });

  it('of a commit that is pushed right after takes back the commit, and says so', async () => {
    await edit();
    await t.git('add', 'a.txt');
    const plan = await h.ops.plan({
      kind: 'commit',
      message: 'Mine',
      pushFrom: { branch: 'main', head: c.two },
    });
    expect(plan.undo).toEqual({ takes: 'all', text: 'Undo takes back the commit, not the push' });
  });

  it('of going on from a stop is told by who started it', async () => {
    await stop('merge');
    await resolve();
    expect((await h.ops.plan({ kind: 'continue' })).undo).toEqual({
      takes: 'all',
      text: 'Undo takes back the whole merge, once it is done',
    });
    await h.run({ kind: 'abort' });
    await t.git('reset', '-q', '--hard', c.two);

    await stop('merge', 'hand');
    await resolve();
    const { plan, undone, left } = await runAndUndo({ kind: 'continue' });
    expect(plan.undo).toEqual({ takes: 'all', text: 'Undo takes back what this commits' });
    expect(undone.status, undone.message).toBe('done');
    expect(left.here).toEqual(start!.here);
    await t.git('reset', '-q', '--hard', c.two);

    await stop('rebase', 'hand');
    await resolve();
    const rebased = await runAndUndo({ kind: 'continue' });
    expect(rebased.plan.undo).toEqual({ takes: 'none' });
    expect(rebased.undone.status).toBe('refused');
  });

  it('does not bring back what was changed since git stopped, when that is skipped', async () => {
    await stop('rebase');
    await resolve();
    const { plan, undone, left } = await runAndUndo({ kind: 'skip' });
    expect(plan.undo).toEqual({
      takes: 'part',
      text: 'Undo does not bring back the changes made since git stopped',
    });
    expect(isFinal(plan)).toBe(true);
    expect(undone.status, undone.message).toBe('done');
    expect({ ...left.here, stashes: '' }).toEqual(start!.here);
    expect(left.here.stashes).not.toBe('');
  });

  it('is red only for what is final', async () => {
    await t.git('push', '-q', '-f', 'origin', 'feature:main');
    await t.git('fetch', '-q');
    const final = async (operation: Operation) => isFinal(await h.ops.plan(operation));
    expect(await final({ kind: 'pull', mode: 'rebase' })).toBe(false);
    expect(await final({ kind: 'deleteBranch', name: 'side', force: true })).toBe(false);
    expect(await final({ kind: 'rebase', onto: 'feature' })).toBe(false);
    // They cannot be taken back, but take nothing away.
    expect(await final({ kind: 'fetch' })).toBe(false);
    expect(await final({ kind: 'push', branch: 'side' })).toBe(false);
    expect(await final({ kind: 'push', force: true })).toBe(true);
    expect(await final({ kind: 'deleteRemoteBranch', name: 'origin/feature' })).toBe(true);
    await rm(join(t.path, 'a.txt'));
    expect(await final({ kind: 'discard', paths: ['a.txt'] })).toBe(false);
  });
});
