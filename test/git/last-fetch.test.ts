import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LastFetch, type LastFetchStore } from '../../src/core/repo/lastFetch';
import { RepoData } from '../../src/core/repo/repoData';
import { parseSearch, type ViewConfig } from '../../src/shared/models';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

const ALL: ViewConfig = { scope: { type: 'all' } };

describe('what the last fetch brought (real git)', () => {
  let remote: TestRepo;
  let theirs: TestRepo;
  let local: TestRepo;
  let h: OpsHarness;

  /** Commits of someone else's, pushed to a branch of the remote (a new one starts where they are). */
  async function push(branch: string, ...messages: string[]): Promise<string[]> {
    const shas = await theirs.commits(...messages);
    await theirs.git('push', '-q', '--force', 'origin', `HEAD:refs/heads/${branch}`);
    return shas;
  }

  /** What a search finds, in a view of every branch. */
  async function find(words: string, view = ALL, data = h.data): Promise<string[]> {
    const { shas } = await data.search(view, await data.head(), parseSearch(words));
    return [...shas].sort();
  }

  beforeEach(async () => {
    remote = await TestRepo.create({ bare: true });
    local = await TestRepo.create();
    await local.commits('one', 'two');
    await local.addRemote('origin', remote);
    await local.git('push', '-q', '-u', 'origin', 'main');
    theirs = await TestRepo.create();
    await theirs.addRemote('origin', remote);
    await theirs.git('fetch', '-q', 'origin');
    await theirs.git('reset', '-q', '--hard', 'origin/main');
    h = await openOps(local);
  });

  afterEach(async () => {
    await h.dispose();
    await theirs.dispose();
    await remote.dispose();
  });

  it('is the commits of a fetch, whatever branch they came on, and none of those that were here', async () => {
    expect(h.data.lastFetch.count).toBe(0);
    expect(await find('fetched:last')).toEqual([]);
    const main = await push('main', 'three', 'four');
    const topic = await push('topic', 'five');
    // Made here meanwhile: not from the remote.
    await local.commit('mine');
    const result = await h.run({ kind: 'fetch' });
    expect(result).toMatchObject({
      status: 'done',
      message: 'Fetched origin: 1 new branch, 1 updated (3 new commits).',
      fetched: 3,
    });
    expect(h.data.lastFetch.count).toBe(3);
    expect(await find('fetched:last')).toEqual([...main, ...topic].sort());
  });

  it('goes with other words, and finds what the view shows', async () => {
    const [three] = await push('main', 'three', 'four');
    await push('topic', 'three more');
    await h.run({ kind: 'fetch' });
    expect(await find('fetched:last three')).toHaveLength(2);
    expect(await find('fetched:last three', { scope: { type: 'refs', refs: ['origin/main'] } })).toEqual([
      three,
    ]);
    expect(await find('fetched:last', { scope: { type: 'head' } })).toEqual([]);
    expect(await find('fetched:last', { ...ALL, hidden: ['refs/remotes/origin/topic'] })).toHaveLength(2);
    // "two" was here before.
    expect(await find('fetched:last two')).toEqual([]);
    // Only what was fetched counts towards the limit, not what is new here besides.
    await local.commits('mine', 'mine too');
    const search = (limit: number) =>
      h.data.head().then((head) => h.data.search(ALL, head, { fetched: true }, limit));
    expect(await search(4)).toMatchObject({ shas: { length: 3 }, truncated: false });
    expect(await search(2)).toMatchObject({ shas: { length: 2 }, truncated: true });
  });

  it('stays when a fetch brings nothing, or only moves a branch back or takes one away', async () => {
    const [three] = await push('main', 'three');
    await push('topic', 'four');
    await h.run({ kind: 'fetch' });
    expect(await h.run({ kind: 'fetch' })).toMatchObject({ status: 'done', fetched: undefined });
    expect(h.data.lastFetch.count).toBe(2);
    await theirs.git('push', '-q', '--force', 'origin', `${three}:refs/heads/topic`);
    expect(await h.run({ kind: 'fetch' })).toMatchObject({ fetched: undefined });
    await theirs.git('push', '-q', '--delete', 'origin', 'topic');
    expect(await h.run({ kind: 'fetch', prune: true })).toMatchObject({ fetched: undefined });
    expect(h.data.lastFetch.count).toBe(2);
    // The commit of the branch that is gone is in no view any more: found is what is left.
    expect(await find('fetched:last')).toEqual([three]);
  });

  it('leaves out what git has cleaned up since, without an error', async () => {
    const [three] = await push('main', 'three');
    await theirs.git('checkout', '-q', '--orphan', 'apart');
    const [gone] = await push('apart', 'elsewhere');
    await h.run({ kind: 'fetch' });
    expect(await find('fetched:last')).toEqual([three, gone].sort());
    await local.git('update-ref', '-d', 'refs/remotes/origin/apart');
    await local.git('-c', 'gc.reflogExpire=now', 'reflog', 'expire', '--expire=now', '--all');
    await local.git('prune', '--expire=now');
    await expect(local.git('cat-file', '-e', gone!)).rejects.toThrow();
    expect(await find('fetched:last')).toEqual([three]);
  });

  it('is filled by a pull too, whether it replays commits or stops on a conflict', async () => {
    await local.commit('mine', { files: { 'mine.txt': 'mine' } });
    const first = await push('main', 'three', 'four');
    expect(await h.run({ kind: 'pull', mode: 'rebase' })).toMatchObject({ status: 'done', fetched: 2 });
    expect(await find('fetched:last')).toEqual([...first].sort());

    await local.commit('here', { files: { 'both.txt': 'here' } });
    await theirs.commit('there', { files: { 'both.txt': 'there' } });
    await theirs.git('push', '-q', 'origin', 'HEAD:main');
    expect((await h.run({ kind: 'pull', mode: 'merge' })).status).toBe('conflicts');
    expect(await find('fetched:last')).toEqual([await theirs.rev('HEAD')]);
  });

  it('is filled by a fetch that one of the remotes failed, and by a command typed', async () => {
    await local.git('remote', 'add', 'away', `${remote.path}-nowhere`);
    const [three] = await push('main', 'three');
    expect((await h.run({ kind: 'fetch' })).status).toBe('failed');
    expect(await find('fetched:last')).toEqual([three]);
    const [four] = await push('main', 'four');
    expect(await h.run({ kind: 'runGit', args: ['fetch', 'origin'] })).toMatchObject({ fetched: 1 });
    expect(await find('fetched:last')).toEqual([four]);
  });

  it('is kept between sessions, unless what is stored is not what it wrote', async () => {
    let stored: unknown;
    const store: LastFetchStore = { load: () => stored, save: (value) => (stored = value) };
    const data = new RepoData(h.repo, undefined, new LastFetch(store));
    const before = new Map([['refs/heads/main', await local.rev('main')]]);
    const shas = await push('main', 'three', 'four');
    await local.git('fetch', '-q', 'origin');
    expect(await data.lastFetch.note(h.repo, before)).toBe(2);
    // Where they begin and end, no list of them.
    expect(stored).toEqual({ v: 1, count: 2, tips: [shas[1]], known: [await local.rev('main')] });
    stored = JSON.parse(JSON.stringify(stored));
    const later = new RepoData(h.repo, undefined, new LastFetch(store));
    expect(later.lastFetch.count).toBe(2);
    expect(await find('fetched:last', ALL, later)).toEqual([...shas].sort());
    for (const other of [undefined, 'x', { v: 2 }, { v: 1, count: 1, tips: ['--all'], known: [] }]) {
      stored = other;
      expect(new LastFetch(store).count).toBe(0);
    }
    data.dispose();
    later.dispose();
  });
});
