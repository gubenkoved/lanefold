import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

describe('merge policy in the review (real git)', () => {
  let test: TestRepo;
  let h: OpsHarness;
  let base: string;
  let feature: string;
  const merge = { kind: 'merge', source: 'feature', strategy: 'auto' } as const;

  beforeEach(async () => {
    test = await TestRepo.create();
    base = await test.commit('base');
    await test.checkoutNew('feature');
    feature = await test.commit('incoming');
    await test.checkout('main');
    h = await openOps(test);
  });
  afterEach(() => h.dispose());

  it('refuses a short merge command if a tag takes its name after review', async () => {
    const plan = await h.ops.plan({ ...merge, source: 'refs/heads/feature' });
    expect(plan.title).toBe('Merge feature into main');
    expect(plan.commands[0]!.args).toContain('feature');
    await test.git('tag', 'feature', base);
    expect(await h.ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
    expect(await test.rev('HEAD')).toBe(base);
  });

  it.each([
    ['refs/heads/feature', 'branch feature'],
    ['refs/tags/feature', 'tag feature'],
  ])('reviews and uses the selected %s when a tag shares a branch name', async (source, label) => {
    const tagged = await test.commit('tagged work');
    await test.git('tag', 'feature');
    await test.git('reset', '--hard', base);
    const target = source.startsWith('refs/heads/') ? feature : tagged;
    const review = await h.ops.plan({ ...merge, source });
    expect(review.title).toBe(`Merge ${label} into main`);
    expect(review.commands[0]!.args).toContain(source);
    expect((await h.ops.execute(review.id)).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(target);
    expect((await h.ops.undo()).status).toBe('done');
    const rebase = await h.ops.plan({ kind: 'rebase', onto: source });
    expect(rebase.title).toBe(`Rebase main onto ${label}`);
    expect(rebase.commands[0]!.args).toContain(source);
    expect((await h.ops.execute(rebase.id)).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(target);
  });

  it.each([
    [undefined, undefined, true],
    ['true', undefined, true],
    ['only', undefined, true],
    ['false', undefined, false],
    ['OFF', undefined, false],
    ['', undefined, false],
    ['false', '--ff', true],
    ['false', '--ff-only', true],
    ['true', '--no-edit "--no-ff"', false],
    ['only', '--ff-only --no-ff', false],
  ] as const)('merge.ff=%s and branch options %s predict the real tip', async (ff, branch, forward) => {
    if (ff !== undefined) await test.git('config', 'merge.ff', ff);
    if (branch) await test.git('config', 'branch.main.mergeOptions', branch);
    const plan = await h.ops.plan(merge);
    expect(plan.merge?.fastForward).toBe(true);
    expect(plan.changes).toEqual([
      { ref: 'refs/heads/main', from: base, ...(forward ? { to: feature } : { toNew: 'a merge commit' }) },
    ]);
    // The way chosen in advance is the one git takes, and what sets it is named.
    expect(plan.merge?.own).toBe(forward ? 'ff-only' : 'no-ff');
    if (!forward) {
      expect(plan.merge?.setting).toBe(branch ? 'branch.main.mergeOptions' : 'merge.ff');
      expect(plan.merge?.noSquash).toBe(true);
    }
    expect(plan.commands[0]!.args).toEqual(['merge', '--no-edit', 'feature']);
    expect((await h.ops.execute(plan.id)).status).toBe('done');
    if (forward) expect(await test.rev('HEAD')).toBe(feature);
    else expect(await test.git('show', '-s', '--format=%P', 'HEAD')).toBe(base + ' ' + feature);
    expect((await h.ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(base);
  });

  it.each(['merge.ff', 'branch.main.mergeOptions'])(
    'blocks divergence under %s but accepts an explicit merge commit',
    async (key) => {
      const head = await test.commit('local');
      await test.git('config', key, key === 'merge.ff' ? 'only' : '--ff-only');
      const plan = await h.ops.plan(merge);
      expect(plan.blocked).toBe(true);
      expect(plan.changes).toEqual([]);
      expect(plan.notices.find((n) => n.level === 'danger')?.text).toContain(key);
      // Git takes no way by itself, and no squash either.
      expect(plan.merge).toMatchObject({ own: 'none', setting: key, noSquash: true, fastForward: false });
      const squash = await h.ops.plan({ ...merge, strategy: 'squash' });
      expect(squash.blocked).toBe(true);
      expect((await h.ops.execute(plan.id)).status).toBe('refused');
      expect(await test.rev('HEAD')).toBe(head);
      expect((await h.run({ ...merge, strategy: 'no-ff' })).status).toBe('done');
      expect(await test.git('show', '-s', '--format=%P', 'HEAD')).toBe(head + ' ' + feature);
    },
  );

  it('uses the last branch setting with exact branch case, and honors an explicit fast-forward', async () => {
    await test.git('config', 'branch.main.mergeOptions', '--ff');
    await test.git('config', '--add', 'branch.main.mergeOptions', '--no-ff');
    await test.git('config', 'branch.Main.mergeOptions', '--ff');
    expect((await h.ops.plan(merge)).changes[0]?.toNew).toBe('a merge commit');
    const explicit = await h.ops.plan({ ...merge, strategy: 'ff-only' });
    expect(explicit.changes[0]?.to).toBe(feature);
    expect((await h.ops.execute(explicit.id)).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(feature);
  });

  it('warns without promising a ref change or blocking a custom branch strategy', async () => {
    await test.git('config', 'branch.main.mergeOptions', '-s ours');
    const plan = await h.ops.plan(merge);
    expect(plan.blocked).toBeFalsy();
    expect(plan.changes).toEqual([]);
    expect(plan.notices.find((n) => n.level === 'warning')?.text).toContain('branch.main.mergeOptions');
    expect(plan.merge).toMatchObject({ own: 'unknown', setting: 'branch.main.mergeOptions' });
    expect((await h.ops.execute(plan.id)).status).toBe('done');
    expect(await test.git('show', '-s', '--format=%P', 'HEAD')).toBe(base + ' ' + feature);
    expect(await test.git('rev-parse', 'HEAD^{tree}')).toBe(await test.git('rev-parse', 'main~1^{tree}'));
  });

  it.each(['merge.ff', 'branch.main.mergeOptions'])('expires a review after %s changes', async (key) => {
    const plan = await h.ops.plan(merge);
    await test.git('config', key, key === 'merge.ff' ? 'false' : '--no-ff');
    expect(await h.ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
    expect(await test.rev('HEAD')).toBe(base);
    expect(await test.git('status', '--porcelain')).toBe('');
  });

  it('respects a branch override of a fast-forward-only policy on diverged branches', async () => {
    const head = await test.commit('local');
    await test.git('config', 'merge.ff', 'only');
    await test.git('config', 'branch.main.mergeOptions', '--ff');
    const plan = await h.ops.plan(merge);
    expect(plan.changes[0]?.toNew).toBe('a merge commit');
    expect((await h.ops.execute(plan.id)).status).toBe('done');
    expect(await test.git('show', '-s', '--format=%P', 'HEAD')).toBe(head + ' ' + feature);
  });

  it('does not apply the former branch options on detached HEAD', async () => {
    await test.git('config', 'branch.main.mergeOptions', '--no-ff');
    await test.git('checkout', '-q', '--detach');
    const plan = await h.ops.plan(merge);
    expect(plan.changes).toEqual([{ ref: 'HEAD', from: base, to: feature }]);
    expect((await h.ops.execute(plan.id)).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(feature);
  });

  it('does not promise a fast-forward when an annotated tag has left the tags namespace', async () => {
    await test.git('tag', '-a', 'release', '-m', 'Release', 'feature');
    await test.git('update-ref', 'refs/remotes/origin/release', await test.git('rev-parse', 'release'));
    await test.git('tag', '-d', 'release');
    const plan = await h.ops.plan({ ...merge, source: 'origin/release' });
    expect(plan.changes).toEqual([]);
    // Nobody can tell what git does by itself, whichever way is chosen meanwhile.
    for (const strategy of ['auto', 'no-ff', 'ff-only', 'squash'] as const) {
      const { merge: preview } = await h.ops.plan({ ...merge, source: 'origin/release', strategy });
      expect(preview).toMatchObject({ own: 'unknown', fastForward: true });
      expect(preview?.setting).toBeUndefined();
    }
    expect(plan.notices.find((n) => n.level === 'warning')?.text).toContain('annotated tag');
    expect((await h.ops.execute(plan.id)).status).toBe('done');
    expect(await test.git('show', '-s', '--format=%P', 'HEAD')).toBe(base + ' ' + feature);
  });

  it('leaves out a message typed for a merge commit where git moves forward instead', async () => {
    const typed = { ...merge, message: 'Bring the feature in' };
    const plan = await h.ops.plan(typed);
    expect(plan.commands[0]!.args).toEqual(['merge', '--no-edit', 'feature']);
    const recorded = await h.ops.plan({ ...typed, strategy: 'no-ff' });
    expect(recorded.commands[0]!.args).toEqual(['merge', '--no-ff', '-m', 'Bring the feature in', 'feature']);
  });

  it('flags a configured --no-ff that Git refuses to combine with --squash', async () => {
    await test.git('config', 'merge.ff', 'false');
    const plan = await h.ops.plan({ ...merge, strategy: 'squash' });
    expect(plan.blocked).toBe(true);
    expect(plan.changes).toEqual([]);
    expect(plan.notices.find((n) => n.level === 'danger')?.text).toContain('merge.ff');
    expect((await h.ops.execute(plan.id)).status).toBe('refused');
    expect(await test.rev('HEAD')).toBe(base);
  });

  it('does not expose opaque branch options in the review', async () => {
    await test.git('config', 'branch.main.mergeOptions', '-m "private message --no-ff"');
    const plan = await h.ops.plan(merge);
    expect(plan.blocked).toBeFalsy();
    expect(plan.changes).toEqual([]);
    expect(JSON.stringify(plan)).not.toContain('private message');
  });
});
