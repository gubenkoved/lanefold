import { afterEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { OperationPlan } from '../../src/shared/operations';
import { pickAll } from '../../src/shared/rewrite';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/** A rebase goes past merge commits as git does: their commits are replayed in a straight line. */
describe('rebasing across merge commits (real git)', () => {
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

  const warnings = (plan: OperationPlan) =>
    plan.notices.filter((notice) => notice.level === 'warning').map((notice) => notice.text);
  const merges = (range: string) => test.git('rev-list', '--count', '--merges', range);
  const arranged = async (onto: string) => {
    const range = (await ops.rewriteRange(null, onto))!;
    return { range, entries: pickAll(range.commits) };
  };

  /** main: base, m1, m2. long, from m1: l1, a merge of side (s1, from base), l2, l3. */
  async function sideMerged() {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('side');
    const s1 = await test.commit('s1', { files: { 'side.txt': 's1\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'main.txt': 'm1\n' } });
    await test.checkoutNew('long');
    const l1 = await test.commit('l1', { files: { 'long.txt': 'l1\n' } });
    const merge = await test.merge('side', { noFF: true });
    const l2 = await test.commit('l2', { files: { 'long.txt': 'l2\n' } });
    const l3 = await test.commit('l3', { files: { 'long.txt': 'l3\n' } });
    await test.checkout('main');
    await test.commit('m2', { files: { 'main.txt': 'm2\n' } });
    await test.checkout('long');
    return { s1, l1, merge, l2, l3 };
  }

  /** feature, from base: f1, a merge of main (which got m1), f2. It holds main. */
  async function targetMerged() {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('feature');
    const f1 = await test.commit('f1', { files: { 'feature.txt': 'f1\n' } });
    await test.checkout('main');
    const m1 = await test.commit('m1', { files: { 'main.txt': 'm1\n' } });
    await test.checkout('feature');
    await test.merge('main');
    const f2 = await test.commit('f2', { files: { 'feature.txt': 'f2\n' } });
    return { f1, m1, f2 };
  }

  it('lists the commits a merge brought in where git replays them, without the merge', async () => {
    await sideMerged();
    await open();
    const range = (await ops.rewriteRange(null, 'main'))!;
    expect(range.onto?.rev).toBe('main');
    expect(range.merges).toBe(1);
    expect(range.commits.map((commit) => `${commit.subject}${commit.side ? ' (merged in)' : ''}`)).toEqual([
      'l1',
      's1 (merged in)',
      'l2',
      'l3',
    ]);
  });

  it('replays them in a straight line with the commits arranged, and Undo brings the merge back', async () => {
    const c = await sideMerged();
    await open();
    const { entries } = await arranged('main');
    const planned = await ops.plan({ kind: 'rewrite', base: null, onto: 'main', entries });
    expect(planned.blocked).toBeFalsy();
    // Nothing gets lost: a word on what becomes of the merge, and no warning.
    expect(warnings(planned)).toEqual([]);
    expect(planned.notices.map((notice) => notice.text).join('\n')).toMatch(
      /The merge is flattened: .* It changed no file itself\./,
    );
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done', title: 'Rebase long onto main' });
    expect(await test.log('HEAD')).toEqual(['l3', 'l2', 's1', 'l1', 'm2', 'm1', 'base']);
    expect(await merges('main..HEAD')).toBe('0');
    expect(Object.keys(result.rewritten ?? {})).toHaveLength(4);
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.l3);
    expect(await merges('main..HEAD')).toBe('1');
  });

  it('arranges them like any other commit', async () => {
    const c = await sideMerged();
    await open();
    const result = await run({
      kind: 'rewrite',
      base: null,
      onto: 'main',
      entries: [
        { sha: c.l1, action: 'pick' },
        { sha: c.l2, action: 'fixup' },
        { sha: c.s1, action: 'drop' },
        { sha: c.l3, action: 'pick' },
      ],
    });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['l3', 'l1', 'm2', 'm1', 'base']);
  });

  it('says what a plain rebase does with the merges, and does it', async () => {
    await sideMerged();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.blocked).toBeFalsy();
    // Nothing gets lost: a word on what becomes of the merge, and no warning.
    expect(warnings(planned)).toEqual([]);
    expect(planned.notices.map((notice) => notice.text).join('\n')).toMatch(
      /The merge is flattened: .* It changed no file itself\./,
    );
    expect(planned.changes[0]).toMatchObject({ toNew: '4 rebased commits' });
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['l3', 'l2', 's1', 'l1', 'm2', 'm1', 'base']);
  });

  it('leaves the warning out when git is set to keep merges', async () => {
    await sideMerged();
    await test.git('config', 'rebase.rebaseMerges', 'true');
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.blocked).toBeFalsy();
    expect(warnings(planned).join('\n')).not.toMatch(/merge commit/);
  });

  it('rebases a branch that merged its target: a plain rebase lays it out in a straight line', async () => {
    const c = await targetMerged();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.blocked, planned.notices.map((notice) => notice.text).join('\n')).toBeFalsy();
    expect(warnings(planned)).toEqual([]);
    expect(planned.notices.map((notice) => notice.text).join('\n')).toMatch(/The merge is flattened: /);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['f2', 'f1', 'm1', 'base']);
    expect(await merges('HEAD')).toBe('0');
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.f2);
  });

  it('rebases a branch that merged its target with the commits arranged', async () => {
    const c = await targetMerged();
    await open();
    const { range, entries } = await arranged('main');
    // A rebase, not an edit in place: the commits are replayed onto the target the branch holds.
    expect(range.onto).toEqual({ rev: 'main', sha: c.m1 });
    expect(range.base).toBe(c.m1);
    expect(range.commits.map((commit) => commit.subject)).toEqual(['f1', 'f2']);
    const result = await run({ kind: 'rewrite', base: null, onto: 'main', entries });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['f2', 'f1', 'm1', 'base']);
    expect(await merges('HEAD')).toBe('0');
  });

  it('still has nothing to rebase when the commits after the target are a straight line', async () => {
    await targetMerged();
    await test.checkoutNew('ahead', 'main');
    await test.commit('a1', { files: { 'ahead.txt': 'a1\n' } });
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.blocked).toBe(true);
    expect(planned.notices[0]!.text).toMatch(/already contains/);
    expect((await ops.rewriteRange(null, 'main'))!.onto).toBeUndefined();
  });

  it('has nothing to rebase either when git keeps the merges of a branch that holds its target', async () => {
    await targetMerged();
    await test.git('config', 'rebase.rebaseMerges', 'true');
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.blocked).toBe(true);
    expect(planned.notices[0]!.text).toMatch(/already contains/);
  });

  it('keeps the commits before the first merge as they are', async () => {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('side');
    const s1 = await test.commit('s1', { files: { 'side.txt': 's1\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'main.txt': 'm1\n' } });
    // From main's tip: the branch holds its target.
    await test.checkoutNew('topic');
    const k1 = await test.commit('k1', { files: { 'topic.txt': 'k1\n' } });
    await test.merge('side', { noFF: true });
    const k2 = await test.commit('k2', { files: { 'topic.txt': 'k2\n' } });
    await open();
    const { range, entries } = await arranged('main');
    expect(range.commits.map((commit) => commit.subject)).toEqual(['k1', 's1', 'k2']);
    const planned = await ops.plan({ kind: 'rewrite', base: null, onto: 'main', entries });
    expect(planned.blocked).toBeFalsy();
    // k1 is replayed onto its own parent: only what follows the merge changes.
    expect(planned.rewrite).toMatchObject({ before: 3, after: 3, rewritten: 2 });
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['k2', 's1', 'k1', 'm1', 'base']);
    expect(await test.rev('HEAD~2')).toBe(k1);
    expect(result.rewritten).toMatchObject({ [k1]: k1 });
    expect(result.rewritten?.[s1]).not.toBe(s1);
    expect(result.rewritten?.[k2]).not.toBe(k2);
  });

  it('predicts the conflict a merge had resolved, at the commit that brings it back', async () => {
    test = await TestRepo.create();
    await test.commit('base', { files: { 'x.txt': 'base\n' } });
    await test.checkoutNew('feature');
    const f1 = await test.commit('f1', { files: { 'x.txt': 'feature\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'x.txt': 'main\n' } });
    await test.checkout('feature');
    // The merge stops on x.txt, and is finished with both sides' words.
    await test.git('merge', '-q', 'main').catch(() => undefined);
    await test.write('x.txt', 'both\n');
    await test.git('add', 'x.txt');
    await test.git('commit', '-q', '--no-edit');
    const f2 = await test.commit('f2', { files: { 'y.txt': 'f2\n' } });
    await open();
    const { entries } = await arranged('main');
    expect((await ops.simulate(null, entries, undefined, 'main')).steps).toEqual([
      { sha: f1, status: 'conflict', files: ['x.txt'] },
      { sha: f2, status: 'unknown' },
    ]);
    // Merging the two tips would say "clean": the plain rebase is predicted commit by commit too.
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.conflicts).toEqual({ predicted: true, files: ['x.txt'] });
  });

  it('says that a branch at a merge commit stays where it is', async () => {
    const c = await sideMerged();
    await test.branch('at-merge', c.merge);
    await open();
    const { entries } = await arranged('main');
    const planned = await ops.plan({ kind: 'rewrite', base: null, onto: 'main', entries });
    expect(planned.rewrite?.strandedRefs).toContain('at-merge');
  });

  it('lists what git lists when the branch and its target have two merge bases', async () => {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('a');
    const a1 = await test.commit('a1', { files: { 'a.txt': 'a1\n' } });
    await test.checkoutNew('b', 'main');
    const b1 = await test.commit('b1', { files: { 'b.txt': 'b1\n' } });
    // Each merges the other's first commit: a1 and b1 are both merge bases.
    await test.checkout('a');
    await test.merge(b1);
    await test.checkout('b');
    const b = await test.merge(a1);
    await test.checkout('a');
    await test.commit('a2', { files: { 'a.txt': 'a2\n' } });
    await open();
    const { range, entries } = await arranged('b');
    expect(range.commits.map((commit) => commit.subject)).toEqual(['a2']);
    const result = await run({ kind: 'rewrite', base: null, onto: 'b', entries });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD', '%s')).toEqual(expect.arrayContaining(['a2']));
    expect(await test.rev('HEAD~1')).toBe(b);
  });

  it('reaches past a merge when editing in place, and says it is flattened', async () => {
    const c = await sideMerged();
    const files = await test.git('rev-parse', 'HEAD^{tree}');
    await open();
    const range = (await ops.rewriteRange(c.l1))!;
    expect(range.onto).toBeUndefined();
    const planned = await ops.plan({ kind: 'rewrite', base: c.l1, entries: pickAll(range.commits) });
    expect(planned.blocked).toBeFalsy();
    expect(planned.notices.map((notice) => notice.text).join('\n')).toMatch(/The merge is flattened: /);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done', title: 'Edit history of long' });
    expect(await test.log('HEAD')).toEqual(['l3', 'l2', 's1', 'l1', 'm1', 'base']);
    expect(await test.git('rev-parse', 'HEAD^{tree}')).toBe(files);
    // What came before the merge stays as it was.
    expect(await test.rev('HEAD~3')).toBe(c.l1);
  });
});
