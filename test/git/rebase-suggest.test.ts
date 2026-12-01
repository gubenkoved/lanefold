import { afterEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { OperationPlan } from '../../src/shared/operations';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/** Where a rebase starts when nothing says where, and what it offers to start after. */
describe('suggesting where a rebase starts (real git)', () => {
  let test: TestRepo;
  let remote: TestRepo | undefined;
  let ops: RepoOperations;
  let dispose: OpsHarness['dispose'] | undefined;

  const open = async () => {
    ({ ops, dispose } = await openOps(test, { rebaseScript: REBASE_SCRIPT }));
  };

  afterEach(async () => {
    await dispose?.();
    await remote?.dispose();
    dispose = undefined;
    remote = undefined;
  });

  const texts = (plan: OperationPlan) => plan.notices.map((notice) => notice.text).join('\n');

  /** feat2 was built on feat1 (a1, a2), which landed in main as one squashed commit. */
  async function squashMerged() {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('feat1');
    await test.commit('a1', { files: { 'a.txt': 'a1\n' } });
    const a2 = await test.commit('a2', { files: { 'a.txt': 'a1\na2\n' } });
    await test.checkoutNew('feat2');
    await test.commit('b1', { files: { 'b.txt': 'b1\n' } });
    const b2 = await test.commit('b2', { files: { 'b.txt': 'b1\nb2\n' } });
    await test.checkout('main');
    await test.commit('feat1 (squashed)', { files: { 'a.txt': 'a1\na2\n' } });
    await test.commit('m2', { files: { 'm.txt': 'm2\n' } });
    await test.checkout('feat2');
    return { a2, b2 };
  }

  it('starts after a branch whose changes the target already has, and says why', async () => {
    const c = await squashMerged();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.rebase).toMatchObject({
      start: { sha: c.a2, rev: 'feat1' },
      leftOut: 2,
      auto: 'feat1’s changes are in main already.',
      starts: [
        { sha: c.a2, rev: 'feat1', kind: 'branch', replayed: 2, why: 'feat1’s changes are in main already.' },
      ],
    });
    expect(planned.commands.at(-1)!.args.slice(-3)).toEqual(['--onto', 'main', 'feat1']);
    expect(texts(planned)).toMatch(
      /feat1’s changes are in main already\. The rebase starts after feat1: 2 older commits of feat2 are left out\./,
    );
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['b2', 'b1', 'm2', 'feat1 (squashed)', 'base']);
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.b2);
  });

  it('opens the editor on the branch’s own commits then, and on all of them when asked', async () => {
    const c = await squashMerged();
    await open();
    const picked = (await ops.rewriteRange(null, 'main'))!;
    expect(picked.commits.map((commit) => commit.subject)).toEqual(['b1', 'b2']);
    expect(picked.rebase).toMatchObject({
      start: { sha: c.a2, rev: 'feat1' },
      leftOut: 2,
      auto: 'feat1’s changes are in main already.',
    });
    const all = (await ops.rewriteRange(null, 'main', { kind: 'all' }))!;
    expect(all.commits.map((commit) => commit.subject)).toEqual(['a1', 'a2', 'b1', 'b2']);
    expect(all.rebase?.auto).toBeUndefined();
    // Every commit, asked for: the plain rebase does not pick either.
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', start: { kind: 'all' } });
    expect(planned.rebase).toMatchObject({ start: undefined, leftOut: 0, auto: undefined });
    expect(planned.commands.at(-1)!.args).not.toContain('--onto');
  });

  it('only offers a branch whose changes the target lacks', async () => {
    await squashMerged();
    // main lost part of what feat1 did: merging feat1 would change something again.
    await test.checkout('main');
    await test.commit('undo a2', { files: { 'a.txt': 'a1\n' } });
    await test.checkout('feat2');
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.rebase).toMatchObject({ start: undefined, auto: undefined });
    expect(planned.rebase!.starts).toMatchObject([{ rev: 'feat1', kind: 'branch', replayed: 2 }]);
    expect(planned.rebase!.starts[0]!.why).toBeUndefined();
    expect(planned.commands.at(-1)!.args.at(-1)).toBe('main');
  });

  /**
   * topic tracks origin/main and was started from it; then origin/main was rewritten: "u2" was
   * amended there and "u3" added. The old "u2" is in topic's history, and not its own.
   */
  async function rewrittenUpstream() {
    remote = await TestRepo.create({ bare: true });
    test = await TestRepo.create();
    await test.addRemote('origin', remote);
    await test.commit('base');
    await test.commit('u1', { files: { 'u.txt': 'u1\n' } });
    const u2 = await test.commit('u2', { files: { 'u.txt': 'u1\nu2\n' } });
    await test.git('push', '-q', 'origin', 'main');
    await test.git('checkout', '-q', '-b', 'topic', '--track', 'origin/main');
    await test.commit('t1', { files: { 't.txt': 't1\n' } });
    const t2 = await test.commit('t2', { files: { 't.txt': 't1\nt2\n' } });
    await test.checkout('main');
    await test.write('u.txt', 'u1\nu2, amended\n');
    await test.git('commit', '-q', '-a', '--amend', '-m', 'u2 (amended)');
    await test.commit('u3', { files: { 'u3.txt': 'u3\n' } });
    await test.git('push', '-q', '-f', 'origin', 'main');
    await test.checkout('topic');
    return { u2, t2 };
  }

  it('starts at the fork point of the tracked upstream, as git does on its own', async () => {
    const c = await rewrittenUpstream();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'origin/main' });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.rebase).toMatchObject({ start: { sha: c.u2 }, leftOut: 1 });
    expect(planned.rebase!.auto).toMatch(
      /^origin\/main was rewritten since topic left it: 1 commit it had then is not topic’s own\.$/,
    );
    expect(planned.rebase!.starts).toMatchObject([{ sha: c.u2, kind: 'fork-point', replayed: 2 }]);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['t2', 't1', 'u3', 'u2 (amended)', 'u1', 'base']);
  });

  it('only offers the fork point of a target that is not the upstream', async () => {
    const c = await rewrittenUpstream();
    await open();
    // main was rewritten the same way, here: but topic does not track it.
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.rebase).toMatchObject({ start: undefined, auto: undefined });
    expect(planned.rebase!.starts).toMatchObject([{ sha: c.u2, kind: 'fork-point', replayed: 2 }]);
    expect(planned.rebase!.starts[0]!.why).toMatch(/^main was rewritten since topic left it/);
    expect(planned.commands.at(-1)!.args.at(-1)).toBe('main');
    // Asked for, it is where the rebase starts.
    const chosen = await ops.plan({ kind: 'rebase', onto: 'main', start: { kind: 'after', rev: c.u2 } });
    expect(chosen.blocked, texts(chosen)).toBeFalsy();
    expect(chosen.rebase).toMatchObject({ start: { sha: c.u2 }, leftOut: 1 });
    expect(chosen.changes[0]).toMatchObject({ toNew: '2 rebased commits' });
  });

  it('offers where a branch was before it was rewritten, from its reflog', async () => {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('feat1');
    await test.commit('a1', { files: { 'a.txt': 'a1\n' } });
    const a2 = await test.commit('a2', { files: { 'a.txt': 'a1\na2\n' } });
    await test.checkoutNew('feat2');
    await test.commit('b1', { files: { 'b.txt': 'b1\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'm.txt': 'm1\n' } });
    // feat1 is amended and rebased: feat2 still sits on its old commits.
    await test.checkout('feat1');
    await test.write('a.txt', 'a1\na2, amended\n');
    await test.git('commit', '-q', '-a', '--amend', '-m', 'a2 (amended)');
    await test.git('rebase', '-q', 'main');
    await test.checkout('feat2');
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'feat1' });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    // Not picked (nothing proves it), offered: feat1 itself was there, which is its fork point.
    expect(planned.rebase).toMatchObject({ start: undefined, auto: undefined });
    expect(planned.rebase!.starts).toMatchObject([{ sha: a2, kind: 'fork-point', replayed: 1 }]);
    // Onto main, it is where feat1 was.
    const onto = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(onto.rebase!.starts).toMatchObject([
      { sha: a2, kind: 'was', ref: 'feat1', replayed: 1, why: 'feat1 was there before it was rewritten.' },
    ]);
  });

  it('has nothing to offer without reflogs or branches in between', async () => {
    await rewrittenUpstream();
    await test.git('reflog', 'expire', '--expire=now', '--all');
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'origin/main' });
    expect(planned.rebase).toMatchObject({ start: undefined, auto: undefined, starts: [] });
    expect(planned.rebase!.total).toBe(3);
  });

  it('says so when the upstream of a branch in between is gone', async () => {
    remote = await TestRepo.create({ bare: true });
    test = await TestRepo.create();
    await test.addRemote('origin', remote);
    await test.commit('base');
    await test.checkoutNew('feat1');
    await test.commit('a1', { files: { 'a.txt': 'a1\n' } });
    await test.git('push', '-q', '-u', 'origin', 'feat1');
    await test.checkoutNew('feat2');
    await test.commit('b1', { files: { 'b.txt': 'b1\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'm.txt': 'm1\n' } });
    await test.git('push', '-q', 'origin', '--delete', 'feat1');
    await test.checkout('feat2');
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    // A hint, not a reason to start there unasked.
    expect(planned.rebase).toMatchObject({ start: undefined, auto: undefined });
    expect(planned.rebase!.starts).toMatchObject([
      { rev: 'feat1', kind: 'branch', replayed: 1, why: 'feat1 was deleted on its remote.' },
    ]);
  });
});
