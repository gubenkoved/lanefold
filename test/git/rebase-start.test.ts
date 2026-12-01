import { afterEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { OperationPlan } from '../../src/shared/operations';
import { pickAll } from '../../src/shared/rewrite';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/**
 * feat2 was built on feat1 (a1, a2), which has landed in main since as one squashed commit: of
 * the four commits main lacks, only b1 and b2 are feat2's own.
 */
describe('starting a rebase after a chosen commit (real git)', () => {
  let test: TestRepo;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'] | undefined;
  let c: Record<'root' | 'base' | 'a1' | 'a2' | 'b1' | 'b2' | 'main', string>;

  const open = async () => {
    ({ ops, run, dispose } = await openOps(test, { rebaseScript: REBASE_SCRIPT }));
  };

  async function stacked() {
    test = await TestRepo.create();
    const root = await test.commit('root');
    const base = await test.commit('base');
    await test.checkoutNew('feat1');
    const a1 = await test.commit('a1', { files: { 'a.txt': 'a1\n' } });
    const a2 = await test.commit('a2', { files: { 'a.txt': 'a1\na2\n' } });
    await test.checkoutNew('feat2');
    const b1 = await test.commit('b1', { files: { 'b.txt': 'b1\n' } });
    const b2 = await test.commit('b2', { files: { 'b.txt': 'b1\nb2\n' } });
    await test.checkout('main');
    await test.commit('feat1 (squashed)', { files: { 'a.txt': 'a1\na2\n' } });
    const main = await test.commit('m2', { files: { 'm.txt': 'm2\n' } });
    await test.checkout('feat2');
    c = { root, base, a1, a2, b1, b2, main };
  }

  afterEach(async () => {
    await dispose?.();
    dispose = undefined;
  });

  const texts = (plan: OperationPlan) => plan.notices.map((notice) => notice.text).join('\n');
  const afterFeat1 = { kind: 'after', rev: 'feat1' } as const;

  it('names the branches a rebase could start after, and lists only what follows the start', async () => {
    await stacked();
    await open();
    const all = (await ops.rewriteRange(null, 'main', { kind: 'all' }))!;
    expect(all.commits.map((commit) => commit.subject)).toEqual(['a1', 'a2', 'b1', 'b2']);
    expect(all.rebase).toMatchObject({
      mergeBase: c.base,
      start: undefined,
      leftOut: 0,
      starts: [{ sha: c.a2, rev: 'feat1', kind: 'branch', replayed: 2 }],
    });
    const later = (await ops.rewriteRange(null, 'main', afterFeat1))!;
    expect(later.onto).toEqual({ rev: 'main', sha: c.main });
    expect(later.base).toBe(c.a2);
    expect(later.commits.map((commit) => commit.subject)).toEqual(['b1', 'b2']);
    expect(later.rebase).toMatchObject({ mergeBase: c.base, start: { sha: c.a2, rev: 'feat1' }, leftOut: 2 });
  });

  it('replays only the branch’s own commits, arranged: git rebase -i --onto', async () => {
    await stacked();
    await open();
    const range = (await ops.rewriteRange(null, 'main', afterFeat1))!;
    // The editor sends the range's base back: that is where the rebase starts.
    const operation = {
      kind: 'rewrite',
      base: range.base,
      onto: 'main',
      entries: pickAll(range.commits),
    } as const;
    const planned = await ops.plan(operation);
    expect(planned.blocked, texts(planned)).toBeFalsy();
    const args = planned.commands.at(-1)!.args;
    expect(args.slice(-3)).toEqual(['--onto', 'main', 'feat1']);
    expect(texts(planned)).toMatch(/starts after feat1: 2 older commits of feat2 are left out\.$/m);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done', title: 'Rebase feat2 onto main' });
    expect(await test.log('HEAD')).toEqual(['b2', 'b1', 'm2', 'feat1 (squashed)', 'base', 'root']);
    expect(Object.keys(result.rewritten ?? {}).sort()).toEqual([c.b1, c.b2].sort());
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.b2);
  });

  it('starts where the branch and its target part when the base sent back is that commit', async () => {
    await stacked();
    await open();
    const range = (await ops.rewriteRange(null, 'main', { kind: 'all' }))!;
    const planned = await ops.plan({
      kind: 'rewrite',
      base: range.base,
      onto: 'main',
      entries: pickAll(range.commits),
    });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    const args = planned.commands.at(-1)!.args;
    expect(args).not.toContain('--onto');
    expect(args.at(-1)).toBe('main');
  });

  it('replays only the branch’s own commits as they are: git rebase --onto', async () => {
    await stacked();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', start: afterFeat1 });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.commands.at(-1)!.args.slice(-3)).toEqual(['--onto', 'main', 'feat1']);
    expect(planned.changes[0]).toMatchObject({ toNew: '2 rebased commits' });
    expect(planned.rebase).toMatchObject({
      mergeBase: c.base,
      start: { sha: c.a2, rev: 'feat1' },
      leftOut: 2,
      total: 4,
      starts: [{ sha: c.a2, rev: 'feat1', kind: 'branch', replayed: 2 }],
    });
    // Newest first; what the start leaves out is marked, and each commit names its parent.
    expect(planned.rebase!.commits).toEqual([
      { sha: c.b2, subject: 'b2', parent: c.b1 },
      { sha: c.b1, subject: 'b1', parent: c.a2 },
      { sha: c.a2, subject: 'a2', parent: c.a1, out: true },
      { sha: c.a1, subject: 'a1', parent: c.base, out: true },
    ]);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['b2', 'b1', 'm2', 'feat1 (squashed)', 'base', 'root']);
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.b2);
  });

  it('lists every commit, none left out, when all of them are asked for', async () => {
    await stacked();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', start: { kind: 'all' } });
    expect(planned.rebase).toMatchObject({ start: undefined, leftOut: 0, total: 4 });
    expect(planned.rebase!.commits.map((commit) => commit.out)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(planned.commands.at(-1)!.args.at(-1)).toBe('main');
    // Starting after where the two part is the same thing.
    const same = await ops.plan({ kind: 'rebase', onto: 'main', start: { kind: 'after', rev: c.base } });
    expect(same.rebase).toMatchObject({ start: undefined, leftOut: 0 });
    expect(same.commands.at(-1)!.args).not.toContain('--onto');
  });

  it('starts after a branch that has moved on since: what the branch lacks of it stays out', async () => {
    await stacked();
    await test.checkout('feat1');
    await test.commit('a3', { files: { 'a.txt': 'a1\na2\na3\n' } });
    await test.checkout('feat2');
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', start: afterFeat1 });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.changes[0]).toMatchObject({ toNew: '2 rebased commits' });
    // Arranged, the rebase starts after the last commit feat2 has of it.
    const range = (await ops.rewriteRange(null, 'main', afterFeat1))!;
    expect(range.base).toBe(c.a2);
    expect(range.commits.map((commit) => commit.subject)).toEqual(['b1', 'b2']);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['b2', 'b1', 'm2', 'feat1 (squashed)', 'base', 'root']);
  });

  it('refuses a start that leaves nothing to replay, is too old, or is no commit', async () => {
    await stacked();
    await open();
    const plan = (rev: string) => ops.plan({ kind: 'rebase', onto: 'main', start: { kind: 'after', rev } });
    const nothing = await plan('feat2');
    expect(nothing.blocked).toBe(true);
    expect(texts(nothing)).toMatch(
      /feat2 holds every commit of feat2: starting after it leaves nothing to replay/,
    );
    const old = await plan(c.root);
    expect(old.blocked).toBe(true);
    expect(texts(old)).toMatch(/is older than the commits main lacks/);
    const none = await plan('no-such-branch');
    expect(none.blocked).toBe(true);
    expect(texts(none)).toMatch(/no-such-branch is not a commit/);
    // The review still lists the commits, to choose another start from.
    expect(none.rebase?.commits).toHaveLength(4);
    await expect(ops.rewriteRange(null, 'main', { kind: 'after', rev: 'feat2' })).rejects.toThrow(
      /leaves nothing to replay/,
    );
    const arranged = await ops.plan({
      kind: 'rewrite',
      base: c.root,
      onto: 'main',
      entries: [{ sha: c.b2, action: 'pick' }],
    });
    expect(arranged.blocked).toBe(true);
    expect(texts(arranged)).toMatch(/is older than the commits main lacks/);
  });

  it('refuses to run when the branch it starts after moved after planning', async () => {
    await stacked();
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', start: afterFeat1 });
    await test.git('branch', '-f', 'feat1', c.a1);
    expect(await ops.execute(planned.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
    expect(await test.rev('HEAD')).toBe(c.b2);
  });

  it('warns when the commits left out are on no other branch', async () => {
    await stacked();
    await test.git('branch', '-D', 'feat1');
    await open();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', start: { kind: 'after', rev: c.a2 } });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    const warning = planned.notices.find((notice) => /left out/.test(notice.text))!;
    expect(warning.level).toBe('warning');
    expect(warning.text).toMatch(
      /2 older commits of feat2 are left out\. They are on no other branch or tag/,
    );
    expect(planned.orphaned).toBe(2);
  });

  it('moves the commits after the start onto a commit the branch holds, leaving out those between', async () => {
    await stacked();
    await open();
    // feat2 holds base in a straight line: with a start, there is something to move all the same.
    const planned = await ops.plan({ kind: 'rebase', onto: c.base, start: afterFeat1 });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['b2', 'b1', 'base', 'root']);
  });

  it('replays only what is above a merge it starts after', async () => {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('side');
    await test.commit('s1', { files: { 'side.txt': 's1\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'main.txt': 'm1\n' } });
    await test.checkoutNew('long');
    await test.commit('l1', { files: { 'long.txt': 'l1\n' } });
    const merge = await test.merge('side', { noFF: true });
    // In files of their own: without l1, long.txt is not there to change.
    await test.commit('l2', { files: { 'l2.txt': 'l2\n' } });
    await test.commit('l3', { files: { 'l3.txt': 'l3\n' } });
    await test.checkout('main');
    await test.commit('m2', { files: { 'main.txt': 'm2\n' } });
    await test.checkout('long');
    await open();
    const range = (await ops.rewriteRange(null, 'main', { kind: 'after', rev: merge }))!;
    expect(range.merges).toBe(0);
    expect(range.commits.map((commit) => commit.subject)).toEqual(['l2', 'l3']);
    const result = await run({ kind: 'rewrite', base: merge, onto: 'main', entries: pickAll(range.commits) });
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['l3', 'l2', 'm2', 'm1', 'base']);
  });
});
