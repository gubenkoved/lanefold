import { chmod, lstat, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { Operation, OperationResult } from '../../src/shared/operations';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

const lines = (...text: string[]) => `${text.join('\n')}\n`;
const LONG = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

/** A name that git could take for a pattern (Windows has no names with a star). */
const GLOB = process.platform === 'win32' ? '[a].txt' : '[a]*.txt';

describe('settling and reopening conflicts (real git)', () => {
  let test: TestRepo;
  let harness: OpsHarness;
  let ops: RepoOperations;
  let run: (operation: Operation) => Promise<OperationResult>;

  beforeEach(async () => {
    test = await TestRepo.create();
    harness = await openOps(test);
    ({ ops, run } = harness);
  });
  afterEach(() => test.dispose());

  const read = (path: string) => readFile(join(test.path, path), 'utf8');
  const files = async () => (await ops.opState()).files ?? [];
  const settled = async () => Object.fromEntries((await files()).map((file) => [file.path, file.settled]));

  /** All that a stop left: the index with the sides of the conflicts, and every file. */
  async function everything(): Promise<Record<string, string>> {
    const index = await test.git('ls-files', '--stage');
    const listed = (await test.git('ls-files', '--cached', '--others', '-z')).split('\0').filter(Boolean);
    const disk: Record<string, string> = { index };
    for (const path of new Set(listed)) {
      const stat = await lstat(join(test.path, path)).catch(() => undefined);
      disk[path] = stat
        ? `${stat.mode.toString(8)} ${await readFile(join(test.path, path), 'latin1')}`
        : 'none';
    }
    return disk;
  }

  /** Two branches with every kind of conflict between them; `main` is checked out. */
  async function everyKind(): Promise<string[]> {
    await test.commit('base', {
      files: {
        '.gitattributes': '*.long conflict-marker-size=14\n',
        'both changed.txt': lines(...LONG),
        'ünï/ça va.long': 'base\n',
        'deleted here.txt': 'base\n',
        'deleted there.txt': 'base\n',
        'image.bin': 'a\0base',
        'old name.txt': lines(...LONG),
        'renamed twice.txt': lines(...LONG, 'x'),
        [GLOB]: 'base\n',
        'script.sh': 'base\n',
      },
    });
    await test.checkoutNew('feature/long-name');
    await test.git('mv', 'old name.txt', 'new name.txt');
    await test.git('mv', 'renamed twice.txt', 'theirs name.txt');
    await test.commit('theirs', {
      files: {
        'both changed.txt': lines('theirs', ...LONG.slice(1, 8), 'theirs'),
        'ünï/ça va.long': 'theirs\n',
        'deleted here.txt': 'theirs\n',
        'deleted there.txt': null,
        'image.bin': 'a\0theirs',
        'new name.txt': lines(...LONG.slice(0, 8), 'theirs'),
        'both added.txt': 'theirs\n',
        [GLOB]: 'theirs\n',
        'script.sh': 'theirs\n',
      },
    });
    await test.checkout('main');
    await chmod(join(test.path, 'script.sh'), 0o755);
    await test.git('mv', 'renamed twice.txt', 'ours name.txt');
    await test.commit('ours', {
      files: {
        'both changed.txt': lines('ours', ...LONG.slice(1, 8), 'ours'),
        'ünï/ça va.long': 'ours\n',
        'deleted here.txt': null,
        'deleted there.txt': 'ours\n',
        'image.bin': 'a\0ours',
        'old name.txt': lines(...LONG.slice(0, 8), 'ours'),
        'both added.txt': 'ours\n',
        [GLOB]: 'ours\n',
        'script.sh': 'ours\n',
      },
    });
    return [
      GLOB,
      'both added.txt',
      'both changed.txt',
      'deleted here.txt',
      'deleted there.txt',
      'image.bin',
      'new name.txt',
      'ours name.txt',
      'renamed twice.txt',
      'script.sh',
      'theirs name.txt',
      'ünï/ça va.long',
    ];
  }

  it('says what is open in every kind of conflict', async () => {
    const paths = await everyKind();
    await run({ kind: 'merge', source: 'feature/long-name', strategy: 'auto' });
    const listed = await files();
    expect(listed.map((file) => file.path)).toEqual(paths);
    expect(Object.fromEntries(listed.map(({ path, ...rest }) => [path, rest]))).toEqual({
      [GLOB]: { marked: 1 },
      'both added.txt': { marked: 1, added: true },
      'both changed.txt': { marked: 2 },
      'deleted here.txt': { marked: 0, missing: 'ours' },
      'deleted there.txt': { marked: 0, missing: 'theirs' },
      'image.bin': { marked: 0, binary: true },
      'new name.txt': { marked: 1 },
      'ours name.txt': { marked: 0, missing: 'theirs', added: true },
      'renamed twice.txt': { marked: 0, missing: 'both' },
      'script.sh': { marked: 1 },
      'theirs name.txt': { marked: 0, missing: 'ours', added: true },
      'ünï/ça va.long': { marked: 1 },
    });
  });

  for (const side of ['ours', 'theirs'] as const)
    for (const [how, start] of [
      ['Lanefold', () => run({ kind: 'merge', source: 'feature/long-name', strategy: 'auto' })],
      ['a terminal', () => expect(test.git('merge', 'feature/long-name')).rejects.toThrow()],
    ] as const)
      it(`takes ${side} for all of a merge started in ${how}, and brings every conflict back`, async () => {
        const paths = await everyKind();
        await start();
        const before = await everything();

        expect(await ops.takeSide(paths, side, 'ask')).toEqual({ taken: paths, copies: [], open: [] });
        const state = await ops.opState();
        expect(state.conflicts).toEqual([]);
        const missing = (path: string) => state.files!.find((file) => file.path === path)!.missing;
        for (const file of state.files!)
          expect([file.path, file.settled]).toEqual([
            file.path,
            file.path === 'renamed twice.txt' ? 'removed' : side,
          ]);
        const rev = side === 'ours' ? 'HEAD' : 'MERGE_HEAD';
        for (const path of ['both changed.txt', 'both added.txt', 'image.bin', GLOB, 'ünï/ça va.long'])
          expect(await read(path)).toBe(await test.gitRaw('show', `${rev}:${path}`));
        expect(existsSync(join(test.path, 'deleted here.txt'))).toBe(side === 'theirs');
        expect(existsSync(join(test.path, 'deleted there.txt'))).toBe(side === 'ours');
        expect(missing('deleted here.txt')).toBe('ours');
        // What is staged is on disk: nothing is left over beside it.
        expect(await test.git('diff', '--name-only')).toBe('');
        expect(await test.git('ls-files', '--others')).toBe('');

        // One by one, then the rest: all is as it was.
        expect(await ops.reopenConflicts(['both changed.txt'])).toEqual({ copies: [] });
        expect((await ops.opState()).conflicts).toEqual(['both changed.txt']);
        await ops.reopenConflicts(paths.slice().reverse());
        const after = await everything();
        // Which name a rename had on the other side is in the markers only git wrote.
        if (how === 'a terminal')
          for (const all of [before, after])
            all['new name.txt'] = all['new name.txt']!.replace(/^([<>]{7} [^:\n]*):.*$/gm, '$1');
        expect(after).toEqual(before);
      });

  it('leaves settled files alone when it takes one side for all', async () => {
    const paths = await everyKind();
    await run({ kind: 'merge', source: 'feature/long-name', strategy: 'auto' });
    await ops.takeSide(['both changed.txt', 'deleted there.txt'], 'theirs');
    await writeFile(join(test.path, 'script.sh'), 'by hand\n');
    await test.git('add', 'script.sh');
    const { taken } = await ops.takeSide(paths, 'ours', 'ask');
    expect(taken).toEqual(
      paths.filter((path) => !['both changed.txt', 'deleted there.txt', 'script.sh'].includes(path)),
    );
    expect(await settled()).toMatchObject({
      'both changed.txt': 'theirs',
      'deleted there.txt': 'theirs',
      'script.sh': 'edited',
      'both added.txt': 'ours',
    });
    expect(await read('script.sh')).toBe('by hand\n');
  });

  for (const how of ['Lanefold', 'a terminal'])
    it(`asks before work done by hand goes, in a merge started in ${how}`, async () => {
      const paths = await everyKind();
      if (how === 'Lanefold') await run({ kind: 'merge', source: 'feature/long-name', strategy: 'auto' });
      else await expect(test.git('merge', 'feature/long-name')).rejects.toThrow();
      const half = (await read('both changed.txt')).replace(/<{7}[\s\S]*?>{7}.*\n/, 'both\n');
      await writeFile(join(test.path, 'both changed.txt'), half);
      const before = await everything();
      expect(await ops.takeSide(paths, 'theirs', 'ask')).toEqual({
        edited: ['both changed.txt'],
        taken: [],
        copies: [],
        open: [],
      });
      expect(await everything()).toEqual(before);
      // The others only…
      expect((await ops.takeSide(paths, 'theirs', 'leave')).taken).toEqual(
        paths.filter((path) => path !== 'both changed.txt'),
      );
      expect(await read('both changed.txt')).toBe(half);
      // …or this one too, and what was there is kept beside it.
      expect(await ops.takeSide(paths, 'theirs')).toEqual({
        taken: ['both changed.txt'],
        copies: ['both changed.txt.orig'],
        open: [],
      });
      expect(await read('both changed.txt.orig')).toBe(half);
    });

  it('shows what was settled by hand, or in the merge editor, and what is not staged', async () => {
    await everyKind();
    await run({ kind: 'merge', source: 'feature/long-name', strategy: 'auto' });
    const marked = await read('both changed.txt');
    // `Complete Merge` in VS Code's merge editor saves the file and stages it.
    await writeFile(join(test.path, 'script.sh'), 'merged\n');
    await test.git('add', 'script.sh', 'both changed.txt');
    const file = async (path: string) => (await files()).find((entry) => entry.path === path);
    expect(await file('script.sh')).toEqual({ path: 'script.sh', settled: 'edited', marked: 0 });
    expect(await file('both changed.txt')).toMatchObject({ settled: 'edited', marked: 2 });
    // The markers are staged still, whatever is on disk by now.
    await writeFile(join(test.path, 'both changed.txt'), 'solved\n');
    expect(await file('both changed.txt')).toMatchObject({
      settled: 'edited',
      marked: 2,
      changedSince: true,
    });
    expect(await ops.reopenConflicts(['both changed.txt', 'script.sh'])).toEqual({
      copies: ['both changed.txt.orig', 'script.sh.orig'],
    });
    expect(await read('both changed.txt')).toBe(marked);
  });

  it('brings a link back as a link', async () => {
    await test.commit('base');
    const link = async (branch: string, target: string) => {
      if (branch !== 'main') await test.checkoutNew(branch);
      await symlink(target, join(test.path, 'link'));
      await test.git('add', 'link');
      await test.commit(`link to ${target}`);
    };
    await link('side', 'theirs');
    await test.checkout('main');
    await link('main', 'ours');
    await run({ kind: 'merge', source: 'side', strategy: 'auto' });
    const before = await test.git('ls-files', '--stage');
    await ops.takeSide(['link'], 'theirs');
    expect(await settled()).toEqual({ link: 'theirs' });
    await ops.reopenConflicts(['link']);
    expect(await test.git('ls-files', '--stage')).toBe(before);
    // Where git makes no links, as on Windows, it writes the target into a plain file.
    const plain = (await test.git('config', '--default', 'true', 'core.symlinks')).trim() === 'false';
    const file = join(test.path, 'link');
    expect((await lstat(file)).isSymbolicLink()).toBe(!plain);
    expect(plain ? await readFile(file, 'utf8') : await readlink(file)).toBe('ours');
  });

  /** `main` and `side` each change the same files, in as many commits as there are names. */
  async function twoSides(...names: string[]): Promise<void> {
    await test.commit('base', { files: Object.fromEntries(names.map((name) => [name, 'base\n'])) });
    await test.checkoutNew('side');
    for (const name of names) await test.commit(`side ${name}`, { files: { [name]: 'side\n' } });
    await test.checkout('main');
    await test.commit('main', { files: Object.fromEntries(names.map((name) => [name, 'main\n'])) });
  }

  it('names the right side in a rebase, and starts each step with its own files', async () => {
    await twoSides('one.txt', 'two.txt');
    await test.checkout('side');
    await run({ kind: 'rebase', branch: 'side', onto: 'main' } as Operation);
    expect((await ops.opState()).conflicts).toEqual(['one.txt']);
    const first = await everything();
    // "Ours" is what is replayed onto.
    await ops.takeSide(['one.txt'], 'ours');
    expect(await read('one.txt')).toBe('main\n');
    await ops.reopenConflicts(['one.txt']);
    expect(await everything()).toEqual(first);
    await ops.takeSide(['one.txt'], 'theirs');
    expect(await read('one.txt')).toBe('side\n');
    expect(await settled()).toEqual({ 'one.txt': 'theirs' });

    // Continued elsewhere, so that Lanefold's record of the stop is of the step before.
    await test.git('-c', 'core.editor=true', 'rebase', '--continue').catch(() => undefined);
    expect(await settled()).toEqual({ 'two.txt': undefined });
    const second = await everything();
    await ops.takeSide(['two.txt'], 'theirs');
    await ops.reopenConflicts(['two.txt']);
    expect(await everything()).toEqual(second);

    // Committed by hand, the file is no conflict of this stop any more.
    await ops.takeSide(['two.txt'], 'theirs');
    await test.git('commit', '-q', '-m', 'by hand');
    expect(await files()).toEqual([]);
    await run({ kind: 'abort' });
    expect(await files()).toEqual([]);
  });

  it('goes on with a commit folded in once its conflict is settled', async () => {
    const [one, two, three] = [
      await test.commit('one', { files: { 'a.txt': 'one\n' } }),
      await test.commit('two', { files: { 'a.txt': 'two\n' } }),
      await test.commit('three', { files: { 'a.txt': 'three\n' } }),
    ];
    const edit = await openOps(test, { rebaseScript: REBASE_SCRIPT });
    const result = await edit.run({
      kind: 'rewrite',
      base: null,
      entries: [
        { action: 'pick', sha: one },
        { action: 'drop', sha: two },
        { action: 'fixup', sha: three },
      ],
    });
    expect(result.status).toBe('conflicts');
    const before = await everything();
    await edit.ops.takeSide(['a.txt'], 'theirs');
    const state = await edit.ops.opState();
    expect(state).toMatchObject({ kind: 'rebase', historyEdit: true, editStop: false });
    expect(state.cancelsOut).toBeUndefined();
    expect(state.files).toEqual([{ path: 'a.txt', settled: 'theirs', marked: 0 }]);
    await edit.ops.reopenConflicts(['a.txt']);
    expect(await everything()).toEqual(before);
    await edit.ops.takeSide(['a.txt'], 'theirs');
    expect((await edit.run({ kind: 'continue' })).status).toBe('done');
    expect(await test.git('log', '--format=%s')).toBe('one');
    expect(await read('a.txt')).toBe('three\n');
  });

  it('forgets the settled files once a merge is over', async () => {
    await twoSides('one.txt');
    await run({ kind: 'merge', source: 'side', strategy: 'auto' });
    await ops.takeSide(['one.txt'], 'ours');
    expect(await settled()).toEqual({ 'one.txt': 'ours' });
    expect((await run({ kind: 'continue' })).status).toBe('done');
    expect(await ops.opState()).toEqual({ conflicts: [] });
    // Git itself still remembers it.
    expect(await test.git('ls-files', '--resolve-undo')).not.toBe('');
    await test.write('one.txt', 'later work\n');
    await test.git('add', '.');
    expect(await ops.opState()).toEqual({ conflicts: [] });
  });

  it('counts the settled files of a stop, which may leave nothing changed', async () => {
    await twoSides('one.txt', 'two.txt');
    expect(await ops.settledFiles()).toBe(0);
    await run({ kind: 'merge', source: 'side', strategy: 'auto' });
    expect(await ops.settledFiles()).toBe(0);
    await ops.takeSide(['one.txt', 'two.txt'], 'ours');
    expect(await test.git('status', '--porcelain')).toBe('');
    expect(await ops.settledFiles()).toBe(2);
    // In a merge started elsewhere, before Lanefold looked, as well.
    const { ops: fresh } = await openOps(test);
    expect(await fresh.settledFiles()).toBe(2);
    await run({ kind: 'abort' });
    expect(await ops.settledFiles()).toBe(0);
  });

  for (const how of ['--no-rebase', '--rebase'])
    it(`settles and reopens the conflict of a pull with ${how}`, async () => {
      await twoSides('one.txt');
      const other = await mkdtemp(join(tmpdir(), 'lanefold-pulled-'));
      onTestFinished(() => rm(other, { recursive: true, force: true }));
      await test.git('clone', '--quiet', '--bare', '.', other);
      await expect(test.git('pull', how, other, 'side')).rejects.toThrow();
      const before = await everything();
      // Rebased, the branch pulled is the current side, and "theirs" the commit of one's own.
      await ops.takeSide(['one.txt'], 'theirs');
      expect(await read('one.txt')).toBe(how === '--rebase' ? 'main\n' : 'side\n');
      expect(await settled()).toEqual({ 'one.txt': 'theirs' });
      await ops.reopenConflicts(['one.txt']);
      expect(await everything()).toEqual(before);
    });

  for (const [kind, names] of [
    ['cherry-pick', 'one.txt'],
    ['revert', 'one.txt'],
  ] as const)
    for (const how of ['Lanefold', 'a terminal'])
      it(`settles and reopens the conflict of a ${kind} started in ${how}`, async () => {
        await twoSides(names);
        const rev = await test.git('rev-parse', kind === 'revert' ? 'HEAD' : 'side');
        if (kind === 'revert') await test.commit('newer', { files: { [names]: 'newer\n' } });
        if (how === 'Lanefold')
          await run(
            (kind === 'revert'
              ? { kind: 'revert', commits: [rev] }
              : { kind: 'cherryPick', commits: [rev] }) as Operation,
          );
        else await expect(test.git(kind, rev)).rejects.toThrow();
        const before = await everything();
        await ops.takeSide([names], 'theirs');
        expect(await read(names)).toBe(kind === 'revert' ? 'base\n' : 'side\n');
        expect(await settled()).toEqual({ [names]: 'theirs' });
        await ops.reopenConflicts([names]);
        expect(await everything()).toEqual(before);
      });

  for (const how of ['Lanefold', 'a terminal'])
    it(`settles and reopens the conflicts of a stash applied in ${how}, until they are done with`, async () => {
      await test.commit('base', { files: { 'one.txt': 'base\n', 'two.txt': 'base\n' } });
      await test.write('one.txt', 'stashed\n');
      await test.write('two.txt', 'stashed\n');
      await test.git('stash', '-q');
      const stash = await test.git('rev-parse', 'stash@{0}');
      await test.commit('main', { files: { 'one.txt': 'main\n', 'two.txt': 'main\n' } });
      if (how === 'Lanefold') expect((await run({ kind: 'stashApply', stash })).status).toBe('conflicts');
      else await expect(test.git('stash', 'apply')).rejects.toThrow();
      const state = await ops.opState();
      expect(state).toMatchObject({ branch: 'main', conflicts: ['one.txt', 'two.txt'] });
      expect(state.kind).toBeUndefined();
      expect(state.applied).toBe(how === 'Lanefold' ? 'stash' : undefined);
      const before = await everything();
      await ops.takeSide(['one.txt', 'two.txt'], 'theirs', 'ask');
      expect(await settled()).toEqual({ 'one.txt': 'theirs', 'two.txt': 'theirs' });
      expect(await read('one.txt')).toBe('stashed\n');
      await ops.reopenConflicts(['one.txt', 'two.txt']);
      if (how === 'Lanefold') expect(await everything()).toEqual(before);
      else expect((await everything()).index).toBe(before.index);

      await ops.takeSide(['one.txt', 'two.txt'], 'ours');
      expect(await settled()).toEqual({ 'one.txt': 'ours', 'two.txt': 'ours' });
      await ops.forgetConflicts();
      expect(await ops.opState()).toEqual({ conflicts: [] });
    });

  it('knows a stash from the one applied before it on the same commit', async () => {
    await test.commit('base', { files: { 'one.txt': 'base\n' } });
    for (const text of ['first', 'second']) {
      await test.write('one.txt', `${text}\n`);
      await test.git('stash', '-q');
    }
    await test.commit('main', { files: { 'one.txt': 'main\n' } });
    await run({ kind: 'stashApply', stash: await test.git('rev-parse', 'stash@{0}') });
    expect(await read('one.txt')).toContain('second');
    await test.git('reset', '-q', '--hard');
    expect(await ops.opState()).toEqual({ conflicts: [] });
    await expect(test.git('stash', 'apply', 'stash@{1}')).rejects.toThrow();
    await ops.takeSide(['one.txt'], 'theirs');
    await ops.reopenConflicts(['one.txt']);
    expect(await read('one.txt')).toContain('first');
    expect(await read('one.txt')).not.toContain('second');
  });

  it('stays quick with hundreds of conflicts', async () => {
    const names = Array.from({ length: 400 }, (_, i) => `src/part ${i % 20}/file-${i}.txt`);
    const all = (text: string) => Object.fromEntries(names.map((name) => [name, `${text}\n`]));
    for (const [branch, text] of [
      ['main', 'base'],
      ['side', 'side'],
      ['main', 'main'],
    ] as const) {
      if (text === 'side') await test.checkoutNew(branch);
      else if (text === 'main') await test.checkout(branch);
      for (const [name, content] of Object.entries(all(text))) await test.write(name, content);
      await test.git('add', '-A');
      await test.git('commit', '-q', '-m', text);
    }
    await expect(test.git('merge', 'side')).rejects.toThrow();
    const time = async <T>(what: string, work: () => Promise<T>): Promise<T> => {
      const start = performance.now();
      const result = await work();
      if (process.env.LANEFOLD_TIMES) console.log(what, Math.round(performance.now() - start), 'ms');
      return result;
    };
    expect((await time('read', files)).length).toBe(400);
    await time('read again', files);
    expect((await time('take all', () => ops.takeSide(names, 'theirs', 'ask'))).taken).toHaveLength(400);
    expect((await time('read settled', files)).every((file) => file.settled === 'theirs')).toBe(true);
    await time('reopen all', () => ops.reopenConflicts(names));
    expect((await ops.opState()).conflicts).toHaveLength(400);
  });
});
