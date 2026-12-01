import { afterEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { OperationPlan } from '../../src/shared/operations';
import { pickAll } from '../../src/shared/rewrite';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/** How a rebase replays its commits: a side preferred on conflicts, their dates, a sign-off. */
describe('replay options of a rebase (real git)', () => {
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

  const texts = (plan: OperationPlan) => plan.notices.map((notice) => notice.text).join('\n');
  const args = (plan: OperationPlan) => plan.commands.at(-1)!.args;

  /** topic and main both changed the line of x.txt; topic has a second commit of its own. */
  async function conflicting() {
    test = await TestRepo.create();
    await test.commit('base', { files: { 'x.txt': 'base\n' } });
    await test.checkoutNew('topic');
    await test.commit('t1', { files: { 'x.txt': 'topic\n' } });
    await test.commit('t2', { files: { 'y.txt': 'y\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'x.txt': 'main\n' } });
    await test.checkout('topic');
    await open();
  }

  it('stops on the conflict when no side is preferred', async () => {
    await conflicting();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(planned.conflicts).toEqual({ predicted: true, files: ['x.txt'] });
    expect(args(planned)).not.toContain('-X');
    expect((await ops.execute(planned.id)).status).toBe('conflicts');
  });

  it('keeps the branch’s lines when the branch is preferred, and says nothing stops', async () => {
    await conflicting();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', prefer: 'branch' });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    const list = args(planned);
    expect(list.slice(list.indexOf('-X'), list.indexOf('-X') + 2)).toEqual(['-X', 'theirs']);
    expect(planned.conflicts?.predicted).toBeFalsy();
    expect(texts(planned)).toMatch(/topic’s are kept and the other side’s are dropped, without stopping/);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.git('show', 'HEAD:x.txt')).toBe('topic');
    expect(await test.log('HEAD')).toEqual(['t2', 't1', 'm1', 'base']);
  });

  it('keeps the target’s lines when the target is preferred', async () => {
    await conflicting();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', prefer: 'target' });
    const list = args(planned);
    expect(list.slice(list.indexOf('-X'), list.indexOf('-X') + 2)).toEqual(['-X', 'ours']);
    expect(planned.conflicts?.predicted).toBeFalsy();
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.git('show', 'HEAD:x.txt')).toBe('main');
  });

  it('predicts an arranged rebase with the preference, step by step', async () => {
    await conflicting();
    const range = (await ops.rewriteRange(null, 'main'))!;
    const entries = pickAll(range.commits);
    expect((await ops.simulate(null, entries, undefined, 'main')).steps.map((step) => step.status)).toEqual([
      'conflict',
      'unknown',
    ]);
    expect(
      (await ops.simulate(null, entries, undefined, 'main', 'branch')).steps.map((step) => step.status),
    ).toEqual(['clean', 'clean']);
    const result = await run({ kind: 'rewrite', base: null, onto: 'main', entries, prefer: 'branch' });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.git('show', 'HEAD:x.txt')).toBe('topic');
  });

  /** topic (one, two) off main, which has moved on. */
  async function topic() {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('topic');
    await test.commit('one', { files: { 'one.txt': 'one\n' } });
    const two = await test.commit('two', { files: { 'two.txt': 'two\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'm.txt': 'm1\n' } });
    await test.checkout('topic');
    await open();
    return { two };
  }

  const dates = () => test.git('log', '-2', '--format=%at %ct');

  it('gives each commit its author date as its commit date', async () => {
    await topic();
    const before = (await test.git('log', '-2', '--format=%at')).split('\n');
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', dates: 'author' });
    expect(args(planned)).toContain('--committer-date-is-author-date');
    expect((await ops.execute(planned.id)).status).toBe('done');
    expect((await dates()).split('\n')).toEqual(before.map((at) => `${at} ${at}`));
  });

  it('gives each commit the current time as its author date', async () => {
    await topic();
    const before = (await test.git('log', '-2', '--format=%at')).split('\n').map(Number);
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', dates: 'now' });
    expect(args(planned)).toContain('--reset-author-date');
    expect((await ops.execute(planned.id)).status).toBe('done');
    const after = (await test.git('log', '-2', '--format=%at')).split('\n').map(Number);
    // The fixture's commits are dated in 2024.
    for (const [index, at] of after.entries()) expect(at).toBeGreaterThan(before[index]! + 86_400);
  });

  it('signs off each commit, also on a branch that has its target already', async () => {
    const c = await topic();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', signoff: true });
    expect(args(planned)).toContain('--signoff');
    expect((await ops.execute(planned.id)).status).toBe('done');
    expect(await test.git('log', '-2', '--format=%(trailers:key=Signed-off-by,valueonly)')).toMatch(
      /.+ <\S+>\n+.+ <\S+>/,
    );
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.two);

    // On top of its target, in a straight line: nothing to move, the commits are made again.
    await test.git('rebase', '-q', 'main');
    const head = await test.rev('HEAD');
    const plain = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(plain.blocked).toBe(true);
    const signed = await ops.plan({ kind: 'rebase', onto: 'main', signoff: true });
    expect(signed.blocked, texts(signed)).toBeFalsy();
    expect(signed.changes[0]).toMatchObject({ toNew: '2 rebased commits' });
    const result = await ops.execute(signed.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.rev('HEAD')).not.toBe(head);
    expect(await test.log('HEAD')).toEqual(['two', 'one', 'm1', 'base']);
    expect(await test.git('log', '-1', '--format=%B')).toMatch(/^Signed-off-by: /m);
  });

  it('signs off the commits of an arranged rebase, with their new messages', async () => {
    await topic();
    const range = (await ops.rewriteRange(null, 'main'))!;
    const [one, two] = range.commits;
    const planned = await ops.plan({
      kind: 'rewrite',
      base: null,
      onto: 'main',
      entries: [
        { sha: one!.sha, action: 'reword', message: 'One, reworded' },
        { sha: two!.sha, action: 'pick' },
      ],
      signoff: true,
    });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(args(planned)).toContain('--signoff');
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['two', 'One, reworded', 'm1', 'base']);
    for (const rev of ['HEAD', 'HEAD~1'])
      expect(await test.git('log', '-1', '--format=%B', rev)).toMatch(/^Signed-off-by: /m);
  });

  it('makes every commit of an edit in place again when they are signed off', async () => {
    await topic();
    const base = await test.rev('HEAD~2');
    const range = (await ops.rewriteRange(base))!;
    const entries = pickAll(range.commits);
    // As they are, nothing changes; signed off, both commits do.
    expect((await ops.plan({ kind: 'rewrite', base, entries })).blocked).toBe(true);
    const planned = await ops.plan({ kind: 'rewrite', base, entries, signoff: true });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.rewrite).toMatchObject({ rewritten: 2 });
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.git('log', '-1', '--format=%B', 'HEAD~1')).toMatch(/^Signed-off-by: /m);
  });
});
