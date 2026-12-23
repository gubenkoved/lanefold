import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RepoData } from '../../src/core/repo/repoData';
import { Repository } from '../../src/core/repo/repository';
import { ALICE, BOB, TestRepo } from '../fixtures/repoBuilder';

describe('what the Branches view reads', () => {
  let test: TestRepo;
  let data: RepoData;

  /** main: A, B, C. topic: A, T1, T2 (Bob's). done: at B. Remote: origin/topic at T1. */
  beforeEach(async () => {
    test = await TestRepo.create();
    await test.commit('A');
    await test.checkoutNew('topic');
    await test.commit('T1', { author: BOB });
    await test.git('update-ref', 'refs/remotes/origin/topic', 'HEAD');
    await test.commit('T2', { author: BOB });
    await test.checkout('main');
    await test.commit('B');
    await test.branch('done');
    await test.commit('C');
    data = new RepoData((await Repository.open(test.runner, test.path))!);
  });

  afterEach(async () => {
    data.dispose();
    await test.dispose();
  });

  const at = async <T>(names: string[], byTip: Readonly<Record<string, T>>) =>
    Object.fromEntries(
      await Promise.all(names.map(async (name) => [name, byTip[await test.rev(name)]] as const)),
    );
  const NAMES = ['main', 'done', 'topic', 'origin/topic'];

  it('says who made the latest commit of each branch', async () => {
    const tips = await data.branchTips();
    expect(tips.authors.map((author) => author.name).sort()).toEqual([ALICE.name, BOB.name]);
    const said = await at(NAMES, tips.commits);
    expect(said['topic']![1]).toBe('T2');
    expect(tips.authors[said['topic']![0]]).toEqual(BOB);
    expect(said['origin/topic']![1]).toBe('T1');
    expect(tips.authors[said['main']![0]]).toEqual(ALICE);
    expect(tips.self).toBe(ALICE.email);
  });

  const expected = { main: [0, 0], done: [0, 1], topic: [2, 2], 'origin/topic': [1, 2] };

  it('counts what each branch has of its own and lacks', async () => {
    if (!test.runner.features.forEachRefAheadBehind) return;
    const standings = await data.standings.read('refs/heads/main');
    expect(standings.base).toBe(await test.rev('main'));
    expect(standings.merged).toBeUndefined();
    expect(await at(NAMES, standings.counts)).toEqual(expected);
  });

  it('counts only for the branches that moved since', async () => {
    if (!test.runner.features.forEachRefAheadBehind) return;
    await data.standings.read('main');
    const gone = await test.rev('topic');
    await test.git('update-ref', 'refs/heads/topic', 'main~1');
    await test.git('branch', 'new', 'origin/topic');
    const { counts } = await data.standings.read('main');
    expect(await at([...NAMES, 'new'], counts)).toEqual({ ...expected, topic: [0, 1], new: [1, 2] });
    expect(counts[gone]).toBeUndefined();
  });

  it('counts for a few at a time where git cannot count for all', async () => {
    Object.assign(test.runner.features, { forEachRefAheadBehind: false });
    const standings = await data.standings.read('main');
    expect(standings.counts).toEqual({});
    expect([...standings.merged!].sort()).toEqual([await test.rev('main'), await test.rev('done')].sort());
    const tips = await Promise.all(NAMES.map((name) => test.rev(name)));
    expect(await at(NAMES, await data.standings.count('main', tips))).toEqual(expected);
    // Remembered.
    expect(await at(NAMES, (await data.standings.read('main')).counts)).toEqual(expected);
  });

  it('refuses what is no commit', async () => {
    await expect(data.standings.read('nowhere')).rejects.toThrow('There is no commit named nowhere.');
    await expect(data.standings.read('--all')).rejects.toThrow(/option/);
  });
});
