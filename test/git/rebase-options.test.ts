import { afterEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { OperationPlan } from '../../src/shared/operations';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/** What a plain rebase can be told: to move other branches along, and to keep merge commits. */
describe('options of a plain rebase (real git)', () => {
  let test: TestRepo;
  let ops: RepoOperations;
  let dispose: OpsHarness['dispose'] | undefined;

  const open = async () => {
    ({ ops, dispose } = await openOps(test, { rebaseScript: REBASE_SCRIPT }));
  };

  afterEach(async () => {
    await dispose?.();
    dispose = undefined;
  });

  const texts = (plan: OperationPlan) => plan.notices.map((notice) => notice.text).join('\n');
  const args = (plan: OperationPlan) => plan.commands.at(-1)!.args;

  /** feat2 (b1) on feat1 (a1), which main (m1) has moved away from. */
  async function stack() {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('feat1');
    const a1 = await test.commit('a1', { files: { 'a.txt': 'a1\n' } });
    await test.checkoutNew('feat2');
    const b1 = await test.commit('b1', { files: { 'b.txt': 'b1\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'm.txt': 'm1\n' } });
    await test.checkout('feat2');
    return { a1, b1 };
  }

  it('leaves a branch in between on the old commits, and says so', async () => {
    const c = await stack();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.rebase).toMatchObject({ movable: ['feat1'], options: { updateRefs: false } });
    expect(args(planned)).toContain('--no-update-refs');
    expect(texts(planned)).toMatch(
      /feat1 points at commits being rebased and will keep pointing at the old ones/,
    );
    expect(planned.changes.map((change) => change.ref)).toEqual(['refs/heads/feat2']);
    expect((await ops.execute(planned.id)).status).toBe('done');
    expect(await test.rev('feat1')).toBe(c.a1);
  });

  it('moves it along when asked, and Undo puts both branches back', async () => {
    const c = await stack();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', updateRefs: true });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.rebase).toMatchObject({ movable: ['feat1'], options: { updateRefs: true } });
    expect(args(planned)).toContain('--update-refs');
    expect(texts(planned)).toMatch(/feat1 moves along with its commit\. Undo puts it back too\./);
    expect(planned.changes.map((change) => change.ref)).toEqual(['refs/heads/feat2', 'refs/heads/feat1']);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('feat2')).toEqual(['b1', 'a1', 'm1', 'base']);
    expect(await test.log('feat1')).toEqual(['a1', 'm1', 'base']);
    expect(await test.rev('feat1')).toBe(await test.rev('feat2~1'));
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('feat1')).toBe(c.a1);
    expect(await test.rev('feat2')).toBe(c.b1);
  });

  it('does as git is set to when nothing is asked, and as asked whatever git is set to', async () => {
    await stack();
    await test.git('config', 'rebase.updateRefs', 'true');
    await open();
    const set = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(set.rebase?.options.updateRefs).toBe(true);
    expect(args(set)).toContain('--update-refs');
    const asked = await ops.plan({ kind: 'rebase', onto: 'main', updateRefs: false });
    expect(asked.rebase?.options.updateRefs).toBe(false);
    expect(args(asked)).toContain('--no-update-refs');
  });

  it('does not move a branch at a commit the rebase leaves out', async () => {
    await stack();
    await open();
    const planned = await ops.plan({
      kind: 'rebase',
      onto: 'main',
      start: { kind: 'after', rev: 'feat1' },
      updateRefs: true,
    });
    expect(planned.rebase?.movable).toEqual([]);
    expect(planned.changes.map((change) => change.ref)).toEqual(['refs/heads/feat2']);
  });

  /** long, from m1: l1, a merge of side (s1), l2; main has m2 since. */
  async function sideMerged() {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('side');
    await test.commit('s1', { files: { 'side.txt': 's1\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'main.txt': 'm1\n' } });
    await test.checkoutNew('long');
    await test.commit('l1', { files: { 'long.txt': 'l1\n' } });
    await test.merge('side', { noFF: true });
    const l2 = await test.commit('l2', { files: { 'l2.txt': 'l2\n' } });
    await test.checkout('main');
    await test.commit('m2', { files: { 'main.txt': 'm2\n' } });
    await test.checkout('long');
    return { l2 };
  }

  const merges = (range: string) => test.git('rev-list', '--count', '--merges', range);

  it('keeps the merge commits when asked', async () => {
    const c = await sideMerged();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', merges: 'keep' });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.rebase).toMatchObject({ merges: 1, options: { keepMerges: true } });
    expect(args(planned)).toContain('--rebase-merges');
    expect(texts(planned)).not.toMatch(/merge commit is among/);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await merges('main..HEAD')).toBe('1');
    expect(await test.log('HEAD', '%s')).toEqual(expect.arrayContaining(['l2', 'l1', 's1', 'm2']));
    expect(await test.git('merge-base', '--is-ancestor', 'main', 'HEAD').then(() => true)).toBe(true);
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.l2);
  });

  it('lays them out in a straight line when asked, whatever git is set to', async () => {
    await sideMerged();
    await test.git('config', 'rebase.rebaseMerges', 'true');
    await open();
    const set = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(set.rebase?.options.keepMerges).toBe(true);
    expect(args(set)).toContain('--rebase-merges');
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', merges: 'flatten' });
    expect(planned.rebase?.options.keepMerges).toBe(false);
    expect(args(planned)).toContain('--no-rebase-merges');
    expect(texts(planned)).toMatch(
      /The merge is flattened: its commits follow one another in a straight line/,
    );
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await merges('main..HEAD')).toBe('0');
  });

  it('names no flag for merges when there is none to replay', async () => {
    await stack();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', merges: 'keep' });
    expect(args(planned).join(' ')).not.toMatch(/rebase-merges/);
    expect(planned.rebase?.merges).toBe(0);
  });

  it('has nothing to rebase when a branch that merged its target keeps its merges, until it does not', async () => {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('feature');
    await test.commit('f1', { files: { 'feature.txt': 'f1\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'main.txt': 'm1\n' } });
    await test.checkout('feature');
    await test.merge('main');
    await open();
    const kept = await ops.plan({ kind: 'rebase', onto: 'main', merges: 'keep' });
    expect(kept.blocked).toBe(true);
    expect(texts(kept)).toMatch(/already contains main: with its merges kept, there is nothing to rebase/);
    // The choice is still there to change.
    expect(kept.impossible).toBeFalsy();
    expect(kept.rebase).toMatchObject({ merges: 1, options: { keepMerges: true } });
    const flat = await ops.plan({ kind: 'rebase', onto: 'main', merges: 'flatten' });
    expect(flat.blocked, texts(flat)).toBeFalsy();
  });
});
