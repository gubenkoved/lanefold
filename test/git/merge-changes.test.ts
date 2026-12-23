import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { OperationPlan } from '../../src/shared/operations';
import { initialArrangement, pickAll, type RewriteEntry, type RewriteRange } from '../../src/shared/rewrite';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { ANY_FILE_NAME, BOB, TestRepo } from '../fixtures/repoBuilder';

/**
 * What a merge commit changed itself is in no other commit. Laid out in a straight line, it has
 * to be told, kept as a commit of its own, and left out only when asked.
 */
describe('what merges changed themselves (real git)', () => {
  let test: TestRepo;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'] | undefined;

  const open = async () => {
    ({ ops, run, dispose } = await openOps(test, { rebaseScript: REBASE_SCRIPT }));
  };

  afterEach(async () => {
    await dispose?.();
    dispose = undefined;
  });

  const tree = (rev = 'HEAD') => test.git('rev-parse', `${rev}^{tree}`);
  const merges = (range = 'HEAD') => test.git('rev-list', '--count', '--merges', range);
  const texts = (plan: OperationPlan, level: string) =>
    plan.notices.filter((notice) => notice.level === level).map((notice) => notice.text);
  const listOf = (range: RewriteRange) =>
    range.commits.map((commit) => `${commit.subject}${commit.fromMerge ? ' (own)' : ''}`);
  const mark = (range: RewriteRange, action: RewriteEntry['action']): RewriteEntry[] =>
    range.commits.map((commit) => ({ sha: commit.sha, action: commit.fromMerge ? action : 'pick' }));

  /** Merges `ref`, then lets `change` alter the files before the merge is committed. */
  async function mergeWith(
    ref: string | string[],
    change: () => Promise<unknown>,
    args: string[] = [],
    message = `Merge branch '${String(ref)}'`,
  ): Promise<string> {
    await test.git('merge', '-q', '--no-ff', '--no-commit', ...args, ...[ref].flat()).catch(() => undefined);
    await change();
    await test.git('add', '-A');
    await test.git('commit', '-q', '--no-verify', '-m', message);
    return test.rev('HEAD');
  }

  /** main: base, m1, a merge of side (s1, s2) that also changed config.txt, m2. */
  async function evil() {
    test = await TestRepo.create();
    const base = await test.commit('base', { files: { 'config.txt': 'one\n', 'keep.txt': 'k\n' } });
    await test.checkoutNew('side');
    const s1 = await test.commit('s1', { files: { 'side.txt': 's1\n' } });
    const s2 = await test.commit('s2', { files: { 'side.txt': 's2\n' } });
    await test.checkout('main');
    const m1 = await test.commit('m1', { files: { 'main.txt': 'm1\n' } });
    const merge = await mergeWith('side', () => test.write('config.txt', 'changed while merging\n'));
    const m2 = await test.commit('m2', { files: { 'late.txt': 'm2\n' } });
    return { base, s1, s2, m1, merge, m2 };
  }

  it('lists it as a commit of its own where the merge was, the same one each time', async () => {
    const c = await evil();
    await open();
    const range = (await ops.rewriteRange(c.base))!;
    expect(range.merges).toBe(1);
    expect(range.mergesUnchecked).toBeUndefined();
    expect(range.mergesResolved).toBeUndefined();
    expect(listOf(range)).toEqual(['m1', 's1', 's2', 'Changes from merging side (own)', 'm2']);
    const own = range.commits[3]!;
    expect(own.fromMerge).toEqual({
      merge: c.merge,
      files: ['config.txt'],
      fileCount: 1,
      lines: { added: 1, removed: 1 },
    });
    expect(await test.git('diff', '--name-status', own.parents[0]!, own.sha)).toBe('M\tconfig.txt');
    expect(await test.git('log', '-1', '--format=%an <%ae> %ad|%s', own.sha)).toBe(
      await test.git('log', '-1', '--format=%an <%ae> %ad|Changes from merging side', c.merge),
    );
    // Another session finds the same commit.
    await ops.plan({ kind: 'rewrite', base: c.base, entries: pickAll(range.commits) });
    ({ ops, run } = await openOps(test, { rebaseScript: REBASE_SCRIPT }));
    expect((await ops.rewriteRange(c.base))!.commits[3]!.sha).toBe(own.sha);
  });

  it('keeps it: every file stays the same, in a straight line, and Undo brings the merge back', async () => {
    const c = await evil();
    await open();
    const before = await tree();
    const range = (await ops.rewriteRange(c.base))!;
    const entries = pickAll(range.commits);
    const simulation = await ops.simulate(c.base, entries);
    expect(simulation.steps.map((step) => step.status)).toEqual(Array(5).fill('clean'));
    expect(simulation.differing).toEqual({ files: [], fileCount: 0 });
    const plan = await ops.plan({ kind: 'rewrite', base: c.base, entries });
    expect(plan.blocked).toBeFalsy();
    expect(texts(plan, 'warning')).toEqual([]);
    expect(texts(plan, 'info').join('\n')).toContain(
      'The merge is flattened: its commits follow one another in a straight line. What the merge itself changed in config.txt is kept as a commit of its own.',
    );
    expect(plan.rewrite).toMatchObject({ before: 4, after: 5, merges: 1 });
    const result = await ops.execute(plan.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(result.message).toMatch(/^4 commits and 1 merge became 5\. .*Every file is the same as before\.$/);
    expect(await test.log()).toEqual(['m2', 'Changes from merging side', 's2', 's1', 'm1', 'base']);
    expect(await tree()).toBe(before);
    expect(await merges()).toBe('0');
    expect(result.rewritten?.[c.merge]).toBe(await test.rev('HEAD~1'));
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.m2);
  });

  it('leaves it out when dropped, saying which file and that nothing else has it', async () => {
    const c = await evil();
    await open();
    const range = (await ops.rewriteRange(c.base))!;
    const entries = mark(range, 'drop');
    expect((await ops.simulate(c.base, entries)).differing).toEqual({ files: ['config.txt'], fileCount: 1 });
    const plan = await ops.plan({ kind: 'rewrite', base: c.base, entries });
    const left = plan.notices.find((notice) => notice.mergeChanges);
    expect(left).toMatchObject({ level: 'warning', mergeChanges: [range.commits[3]!.sha] });
    expect(left!.text).toBe(
      'Left out: “Changes from merging side” (config.txt). No other commit has that change.',
    );
    const result = await ops.execute(plan.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(result.message).toMatch(/config\.txt is not as before\.$/);
    expect(await test.git('show', 'HEAD:config.txt')).toBe('one');
    expect(await test.git('diff', '--name-only', c.m2, 'HEAD')).toBe('config.txt');
  });

  it('folds it into the commit below, and gives it another message', async () => {
    const c = await evil();
    await open();
    const before = await tree();
    const range = (await ops.rewriteRange(c.base))!;
    const plan = await ops.plan({ kind: 'rewrite', base: c.base, entries: mark(range, 'fixup') });
    expect(texts(plan, 'info').join('\n')).toContain(
      'What the merge itself changed in config.txt goes into “s2”.',
    );
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await test.log()).toEqual(['m2', 's2', 's1', 'm1', 'base']);
    expect(await tree()).toBe(before);
    expect(await test.git('show', '--name-only', '--format=', 'HEAD~1')).toBe('config.txt\nside.txt');

    await ops.undo();
    const reworded = range.commits.map((commit) =>
      commit.fromMerge
        ? { sha: commit.sha, action: 'reword' as const, message: 'Set the config for side' }
        : { sha: commit.sha, action: 'pick' as const },
    );
    expect((await run({ kind: 'rewrite', base: c.base, entries: reworded })).status).toBe('done');
    expect(await test.log()).toEqual(['m2', 'Set the config for side', 's2', 's1', 'm1', 'base']);
    expect(await tree()).toBe(before);
  });

  it('moves with the rest when rebased onto another commit', async () => {
    const c = await evil();
    await test.checkoutNew('other', c.base);
    await test.commit('o1', { files: { 'other.txt': 'o1\n' } });
    await test.checkout('main');
    await open();
    const range = (await ops.rewriteRange(null, 'other'))!;
    expect(listOf(range)).toEqual(['m1', 's1', 's2', 'Changes from merging side (own)', 'm2']);
    const entries = pickAll(range.commits);
    // The files change with the target: nothing to compare with.
    expect((await ops.simulate(null, entries, undefined, 'other')).differing).toBeUndefined();
    const result = await run({ kind: 'rewrite', base: null, onto: 'other', entries });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(result.message).not.toMatch(/as before/);
    expect(await test.git('diff', '--name-only', c.m2, 'HEAD')).toBe('other.txt');
    expect(await merges()).toBe('0');
  });

  it('edits from the very first commit, past a merge', async () => {
    const c = await evil();
    await open();
    const before = await tree();
    const range = (await ops.rewriteRange(null))!;
    expect(listOf(range)).toEqual(['base', 'm1', 's1', 's2', 'Changes from merging side (own)', 'm2']);
    const entries = range.commits.map((commit) =>
      commit.sha === c.base
        ? { sha: commit.sha, action: 'reword' as const, message: 'The base' }
        : { sha: commit.sha, action: 'pick' as const },
    );
    expect((await ops.simulate(null, entries)).differing).toEqual({ files: [], fileCount: 0 });
    const result = await run({ kind: 'rewrite', base: null, entries });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log()).toEqual(['m2', 'Changes from merging side', 's2', 's1', 'm1', 'The base']);
    expect(await tree()).toBe(before);
  });

  it('says nothing of the kind for a merge git makes the same way', async () => {
    test = await TestRepo.create();
    const base = await test.commit('base');
    await test.checkoutNew('side');
    await test.commit('s1');
    await test.checkout('main');
    await test.commit('m1');
    await test.merge('side');
    await open();
    const range = (await ops.rewriteRange(base))!;
    expect(listOf(range)).toEqual(['m1', 's1']);
    expect(range).not.toHaveProperty('mergesUnchecked');
    const plan = await ops.plan({ kind: 'rewrite', base, entries: pickAll(range.commits) });
    expect(texts(plan, 'warning')).toEqual([]);
    expect(texts(plan, 'info').join('\n')).toContain('It changed no file itself.');
  });

  it('flattens a merge whose commits all stay as they are', async () => {
    test = await TestRepo.create();
    const base = await test.commit('base');
    await test.checkoutNew('side');
    const s1 = await test.commit('s1');
    await test.checkout('main');
    const merge = await test.merge('side', { noFF: true });
    await open();
    const range = (await ops.rewriteRange(base))!;
    const plan = await ops.plan({ kind: 'rewrite', base, entries: pickAll(range.commits) });
    expect(plan.blocked, plan.notices.map((notice) => notice.text).join('\n')).toBeFalsy();
    const result = await ops.execute(plan.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.rev('HEAD')).toBe(s1);
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(merge);
  });

  it('keeps a merge that brought no commits but changed a file', async () => {
    test = await TestRepo.create();
    const base = await test.commit('base');
    await test.checkoutNew('side');
    await test.commit('s1');
    await test.checkout('main');
    await mergeWith('side', () => test.write('extra.txt', 'x\n'));
    const before = await tree();
    await open();
    // side holds every commit main has: only the merge is main's own.
    const range = (await ops.rewriteRange(null, 'side'))!;
    expect(listOf(range)).toEqual(['Changes from merging side (own)']);
    const result = await run({ kind: 'rewrite', base: null, onto: 'side', entries: pickAll(range.commits) });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log()).toEqual(['Changes from merging side', 's1', 'base']);
    expect(await tree()).toBe(before);
    expect(base).not.toBe('');
  });

  it('separates a conflict somebody resolved from what else the merge changed', async () => {
    test = await TestRepo.create();
    const base = await test.commit('base', { files: { 'x.txt': 'base\n', 'config.txt': 'one\n' } });
    await test.checkoutNew('side');
    const s1 = await test.commit('s1', { files: { 'x.txt': 'side\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'x.txt': 'main\n' } });
    await mergeWith('side', async () => {
      await test.write('x.txt', 'both\n');
      await test.write('config.txt', 'two\n');
    });
    const before = await tree();
    await open();
    const range = (await ops.rewriteRange(base))!;
    expect(range.mergesResolved).toBe(1);
    const own = range.commits.at(-1)!;
    expect(own.fromMerge?.files).toEqual(['config.txt']);
    expect(await test.git('diff', '--name-only', own.parents[0]!, own.sha)).toBe('config.txt');
    const entries = pickAll(range.commits);
    expect((await ops.simulate(base, entries)).steps.map((step) => step.status)).toEqual([
      'clean',
      'conflict',
      'unknown',
    ]);
    const plan = await ops.plan({ kind: 'rewrite', base, entries });
    expect(plan.notices.find((notice) => notice.untilPredicted)?.text).toMatch(/They can come back/);
    // Stopped, resolved as before, and continued: nothing is lost.
    const stopped = await ops.execute(plan.id);
    expect(stopped).toMatchObject({ status: 'conflicts', conflicts: ['x.txt'] });
    await test.write('x.txt', 'both\n');
    await test.git('add', 'x.txt');
    const result = await run({ kind: 'continue' });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(result.message).toMatch(/Every file is the same as before\.$/);
    expect(await tree()).toBe(before);
    expect(await test.log()).toEqual(['Changes from merging side', 's1', 'm1', 'base']);
    expect(result.rewritten?.[s1]).toBe(await test.rev('HEAD~1'));
    expect((await ops.undo()).status).toBe('done');
    expect(await merges()).toBe('1');
  });

  it('says so when a conflict is resolved another way this time', async () => {
    test = await TestRepo.create();
    const base = await test.commit('base', { files: { 'x.txt': 'base\n' } });
    await test.checkoutNew('side');
    await test.commit('s1', { files: { 'x.txt': 'side\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'x.txt': 'main\n' } });
    await mergeWith('side', () => test.write('x.txt', 'both\n'));
    await open();
    const range = (await ops.rewriteRange(base))!;
    // The resolution is no change of its own: git stops where it is needed again.
    expect(listOf(range)).toEqual(['m1', 's1']);
    expect((await run({ kind: 'rewrite', base, entries: pickAll(range.commits) })).status).toBe('conflicts');
    await test.write('x.txt', 'something else\n');
    await test.git('add', 'x.txt');
    const result = await run({ kind: 'continue' });
    expect(result.message).toMatch(/x\.txt is not as before\.$/);
  });

  it('keeps what a merge threw away (-s ours)', async () => {
    test = await TestRepo.create();
    const base = await test.commit('base');
    await test.checkoutNew('old');
    await test.commit('o1', { files: { 'old.txt': 'o1\n' } });
    await test.checkout('main');
    await test.commit('m1');
    await test.git('merge', '-q', '-s', 'ours', '-m', "Merge branch 'old'", 'old');
    const before = await tree();
    await open();
    const range = (await ops.rewriteRange(base))!;
    expect(range.commits.at(-1)!.fromMerge?.files).toEqual(['old.txt']);
    const result = await run({ kind: 'rewrite', base, entries: pickAll(range.commits) });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await tree()).toBe(before);
  });

  it('looks into a merge of more than two branches', async () => {
    test = await TestRepo.create();
    const base = await test.commit('base');
    for (const name of ['a', 'b', 'c']) {
      await test.checkoutNew(name, base);
      await test.commit(`${name}1`, { files: { [`${name}.txt`]: `${name}\n` } });
    }
    await test.checkout('main');
    await test.commit('m1');
    await mergeWith(
      ['a', 'b', 'c'],
      () => test.write('b.txt', 'b, changed\n'),
      [],
      "Merge branches 'a', 'b' and 'c'",
    );
    const before = await tree();
    await open();
    const range = (await ops.rewriteRange(base))!;
    const own = range.commits.at(-1)!;
    expect(own.subject).toBe('Changes from merging a, b and c');
    expect(own.fromMerge?.files).toEqual(['b.txt']);
    const result = await run({ kind: 'rewrite', base, entries: pickAll(range.commits) });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await tree()).toBe(before);
  });

  it('keeps files added, removed, renamed and made executable, whatever their names', async () => {
    test = await TestRepo.create();
    const odd = ANY_FILE_NAME ? 'a "quoted"\tname\n.txt' : 'a name.txt';
    const base = await test.commit('base', {
      files: { 'gone.txt': 'gone\n', 'old name.txt': 'content that is long enough\n', 'run.sh': 'echo\n' },
    });
    await test.checkoutNew('side');
    await test.commit('s1');
    await test.checkout('main');
    await test.commit('m1');
    await mergeWith('side', async () => {
      await test.remove('gone.txt');
      await test.git('mv', 'old name.txt', 'ünïcode näme.txt');
      await test.git('update-index', '--chmod=+x', 'run.sh');
      await test.git('config', 'core.fileMode', 'false');
      await test.write(odd, 'odd\n');
      await test.write('bin.dat', '\u0000\u0001binary\u0000');
    });
    const before = await tree();
    await open();
    const range = (await ops.rewriteRange(base))!;
    expect([...range.commits.at(-1)!.fromMerge!.files].sort()).toEqual(
      ['bin.dat', 'gone.txt', odd, 'old name.txt', 'run.sh', 'ünïcode näme.txt'].sort(),
    );
    const result = await run({ kind: 'rewrite', base, entries: pickAll(range.commits) });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await tree()).toBe(before);
  });

  it('looks into merges on a branch that was merged in, and keeps each author', async () => {
    test = await TestRepo.create();
    const base = await test.commit('base');
    await test.checkoutNew('side');
    await test.commit('s1');
    await test.checkout('main');
    const m1 = await test.commit('m1');
    await test.checkout('side');
    await test.git('config', 'user.name', BOB.name);
    await mergeWith('main', () => test.write('inner.txt', 'inner\n'), [], "Merge branch 'main' into side");
    await test.commit('s2');
    await test.checkout('main');
    await test.commit('m2');
    await mergeWith(
      'side',
      () => test.write('outer.txt', 'outer\n'),
      [],
      'Merge pull request #7 from x/side',
    );
    await test.commit('m3');
    const before = await tree();
    await open();
    const range = (await ops.rewriteRange(base))!;
    expect(range.merges).toBe(2);
    expect(listOf(range).filter((subject) => subject.endsWith('(own)'))).toEqual([
      'Changes from merging main (own)',
      'Changes from merging pull request #7 (own)',
    ]);
    expect(range.commits.find((commit) => commit.fromMerge?.files[0] === 'inner.txt')?.side).toBe(true);
    const result = await run({ kind: 'rewrite', base, entries: pickAll(range.commits) });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await tree()).toBe(before);
    expect(await merges()).toBe('0');
    expect(m1).not.toBe('');
  });

  it('drops the commits the target has and keeps the merge’s change when starting a rebase', async () => {
    const c = await evil();
    await test.checkoutNew('other', c.base);
    await test.git('cherry-pick', c.s1);
    await test.checkout('main');
    await open();
    const range = (await ops.rewriteRange(null, 'other'))!;
    expect(range.alreadyThere).toEqual([c.s1]);
    const result = await run({
      kind: 'rewrite',
      base: null,
      onto: 'other',
      entries: initialArrangement(range),
    });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await tree()).toBe(await tree(c.m2));
  });

  it('warns in general where it cannot look, and lets the rebase go on', async () => {
    const c = await evil();
    // A commit whose files are gone from the repository.
    await open();
    const { lookIntoMerges } = await import('../../src/core/rebase/mergeChanges');
    const { Repository } = await import('../../src/core/repo/repository');
    const repo = (await Repository.open(test.runner, test.path))!;
    const broken = {
      sha: c.merge,
      parents: [c.m1, '1'.repeat(40)],
      tree: await tree(c.merge),
      subject: 'Merge',
      author: { name: 'A', email: 'a@example.com', date: '1 +0000' },
    };
    expect(await lookIntoMerges(repo, [broken])).toEqual({ unchecked: 'failed' });
    expect(await lookIntoMerges(repo, [broken], 0)).toEqual({ unchecked: 'size' });
  });

  it('refuses entries that miss it: nothing is left out unasked', async () => {
    const c = await evil();
    await open();
    const range = (await ops.rewriteRange(c.base))!;
    const entries = pickAll(range.commits.filter((commit) => !commit.fromMerge));
    const plan = await ops.plan({ kind: 'rewrite', base: c.base, entries });
    expect(plan.blocked).toBe(true);
  });

  describe('in a quick rebase', () => {
    /** The branch `evil` makes, with `start` at the commit it is laid out after. */
    async function onStart() {
      const c = await evil();
      await test.branch('start', c.base);
      await open();
      return c;
    }

    it('keeps it unless told not to, and says that every file stays the same', async () => {
      const c = await onStart();
      const before = await tree();
      const plan = await ops.plan({ kind: 'rebase', onto: 'start' });
      expect(plan.blocked).toBeFalsy();
      expect(texts(plan, 'warning')).toEqual([]);
      expect(plan.rebase).toMatchObject({
        merges: 1,
        mergeChanges: [
          { merge: c.merge, subject: 'Changes from merging side', files: ['config.txt'], fileCount: 1 },
        ],
        differing: { files: [], fileCount: 0 },
      });
      expect(plan.summary).toBe('Replay the 4 commits of main after start in a straight line, one by one.');
      expect(plan.changes[0]).toMatchObject({ toNew: '5 rebased commits' });
      const result = await ops.execute(plan.id);
      expect(result, result.message).toMatchObject({ status: 'done', title: 'Rebase main onto start' });
      expect(result.message).toMatch(/Every file is the same as before\.$/);
      expect(await test.log()).toEqual(['m2', 'Changes from merging side', 's2', 's1', 'm1', 'base']);
      expect(await tree()).toBe(before);
      expect((await ops.undo()).status).toBe('done');
      expect(await test.rev('HEAD')).toBe(c.m2);
    });

    it('leaves it out when told to, as git does, and names the file', async () => {
      const c = await onStart();
      const plan = await ops.plan({ kind: 'rebase', onto: 'start', dropMergeChanges: true });
      expect(texts(plan, 'warning')).toEqual([
        'Left out: “Changes from merging side” (config.txt). No other commit has that change.',
      ]);
      expect(plan.rebase).toMatchObject({
        mergeChanges: [{ fileCount: 1 }],
        differing: { files: ['config.txt'], fileCount: 1 },
      });
      expect(plan.commands.map((command) => command.args[0])).toEqual(['rebase']);
      expect(plan.commands[0]!.args).not.toContain('-i');
      const result = await ops.execute(plan.id);
      expect(result, result.message).toMatchObject({ status: 'done' });
      expect(result.message).toMatch(/config\.txt is not as before\.$/);
      expect(await test.log()).toEqual(['m2', 's2', 's1', 'm1', 'base']);
      expect(c.merge).not.toBe('');
    });

    it('gives the commits git’s own rebase gives, plus that one', async () => {
      const c = await onStart();
      await test.checkoutNew('other', c.base);
      await test.git('cherry-pick', c.s1);
      await test.commit('o1', { files: { 'other.txt': 'o1\n' } });
      await test.checkoutNew('by-git', 'main');
      await test.git('rebase', '-q', 'other');
      const byGit = await test.log('by-git');
      await test.checkout('main');
      const result = await run({ kind: 'rebase', onto: 'other' });
      expect(result, result.message).toMatchObject({ status: 'done' });
      expect((await test.log()).filter((subject) => !subject.startsWith('Changes from'))).toEqual(byGit);
      expect(await test.git('diff', '--name-only', 'by-git', 'main')).toBe('config.txt');
      expect(await test.git('diff', '--name-only', c.m2, 'main')).toBe('other.txt');
    });

    it('goes with a start, a command after each commit, a sign-off and branches moved along', async () => {
      const c = await evil();
      await test.branch('at-s2', c.s2);
      await test.checkoutNew('other', c.base);
      await test.commit('o1', { files: { 'other.txt': 'o1\n' } });
      await test.checkout('main');
      await open();
      const result = await run({
        kind: 'rebase',
        onto: 'other',
        start: { kind: 'after', rev: c.m1 },
        exec: 'echo ran >> .git/ran',
        signoff: true,
        updateRefs: true,
      });
      expect(result, result.message).toMatchObject({ status: 'done' });
      expect(await test.log()).toEqual(['m2', 'Changes from merging side', 's2', 's1', 'o1', 'base']);
      expect(await test.git('show', 'HEAD:config.txt')).toBe('changed while merging');
      expect(await test.git('log', '-1', '--format=%B', 'HEAD~1')).toMatch(/Signed-off-by/);
      expect(await test.rev('at-s2')).toBe(await test.rev('HEAD~2'));
      expect((await readFile(join(test.path, '.git/ran'), 'utf8')).trim().split('\n')).toHaveLength(4);
      expect((await ops.undo()).status).toBe('done');
      expect(await test.rev('at-s2')).toBe(c.s2);
    });

    it('carries uncommitted changes, and is called a rebase where it stops', async () => {
      test = await TestRepo.create();
      const base = await test.commit('base', { files: { 'x.txt': 'base\n', 'config.txt': 'one\n' } });
      await test.checkoutNew('side');
      await test.commit('s1', { files: { 'x.txt': 'side\n' } });
      await test.checkout('main');
      await test.commit('m1', { files: { 'x.txt': 'main\n' } });
      const merge = await mergeWith('side', async () => {
        await test.write('x.txt', 'both\n');
        await test.write('config.txt', 'two\n');
      });
      await test.branch('start', base);
      await test.commit('m2', { files: { 'late.txt': 'm2\n' } });
      const before = await tree();
      await test.write('late.txt', 'not committed\n');
      await open();
      const plan = await ops.plan({ kind: 'rebase', onto: 'start' });
      expect(plan.conflicts).toEqual({ predicted: true, files: ['x.txt'] });
      expect((await ops.execute(plan.id)).status).toBe('conflicts');
      expect(await ops.opState()).toMatchObject({ kind: 'rebase', historyEdit: false });
      // Given up: the merge is back, and so are the changes.
      expect((await run({ kind: 'abort' })).status).toBe('done');
      expect(await test.rev('HEAD~1')).toBe(merge);
      expect(await test.git('diff', '--name-only')).toBe('late.txt');

      expect((await run({ kind: 'rebase', onto: 'start' })).status).toBe('conflicts');
      await test.write('x.txt', 'both\n');
      await test.git('add', 'x.txt');
      const result = await run({ kind: 'continue' });
      expect(result, result.message).toMatchObject({ status: 'done', title: 'Rebase main onto start' });
      expect(result.message).toMatch(/Every file is the same as before/);
      expect(await tree()).toBe(before);
      expect(await test.git('diff', '--name-only')).toBe('late.txt');
    });

    it('warns that git loses it when the merges are kept', async () => {
      const c = await evil();
      await test.checkoutNew('other', c.base);
      await test.commit('o1', { files: { 'other.txt': 'o1\n' } });
      await test.checkout('main');
      await open();
      const plan = await ops.plan({ kind: 'rebase', onto: 'other', merges: 'keep' });
      expect(texts(plan, 'warning').join('\n')).toMatch(
        /Git makes the merges again, without what one of them changed itself \(config\.txt\)/,
      );
      expect(plan.rebase?.mergeChanges).toBeUndefined();
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await test.git('show', 'HEAD:config.txt')).toBe('one');
    });

    it('is git’s own rebase, untouched, when no merge changed anything itself', async () => {
      test = await TestRepo.create();
      const base = await test.commit('base');
      await test.checkoutNew('side');
      await test.commit('s1');
      await test.checkout('main');
      await test.commit('m1');
      await test.merge('side');
      await test.branch('start', base);
      await open();
      const plan = await ops.plan({ kind: 'rebase', onto: 'start' });
      expect(plan.rebase?.mergeChanges).toBeUndefined();
      expect(plan.commands).toHaveLength(1);
      expect(plan.commands[0]!.args).not.toContain('-i');
      const result = await ops.execute(plan.id);
      expect(result.message).toMatch(/Every file is the same as before\.$/);
    });
  });
});
