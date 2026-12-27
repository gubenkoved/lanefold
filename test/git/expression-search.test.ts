import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchExpression } from '../../src/core/log/expressionSearch';
import { RepoData } from '../../src/core/repo/repoData';
import { Repository } from '../../src/core/repo/repository';
import { RepoStats } from '../../src/core/stats/repoStats';
import type { ViewConfig } from '../../src/shared/models';
import { parseExpression } from '../../src/shared/searchExpression';
import { BOB, TestRepo } from '../fixtures/repoBuilder';

describe('Boolean search (real git)', () => {
  let test: TestRepo;
  let data: RepoData;
  let index: RepoStats;

  beforeEach(async () => {
    test = await TestRepo.create();
    const repo = (await Repository.open(test.runner, test.path))!;
    data = new RepoData(repo);
    index = new RepoStats(repo, { tipsMaxAge: Infinity });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    data.dispose();
    await test.dispose();
  });

  const head: ViewConfig = { scope: { type: 'head' } };
  const all: ViewConfig = { scope: { type: 'all' } };
  const search = async (text: string, view = head, regex = false, signal?: AbortSignal) => {
    const result = await searchExpression(
      data,
      () => index,
      view,
      parseExpression(text, regex),
      'UTC',
      regex,
      signal,
    );
    expect(result.truncated).toBe(false);
    return new Set(result.shas);
  };

  it('combines grouped predicates and excludes commits without scanning the universe', async () => {
    const a = await test.commit('Keep this');
    const b = await test.commit('Different subject', { author: BOB });
    await test.commit('Keep neither', { author: BOB });
    await test.commit('Something else');
    const read = vi.spyOn(data, 'search');
    expect(await search('(message:Keep OR author:Bob) AND NOT message:neither')).toEqual(new Set([a, b]));
    expect(read).toHaveBeenCalledTimes(3);
    for (const [, , query, limit] of read.mock.calls) {
      expect(limit).toBe(Infinity);
      expect(query.author || query.message).toBeTruthy();
    }
  });

  it('uses the warm index for grouped date, identity and merge filters without any Git walks', async () => {
    const a = await test.at('2024-01-01').commit('Start');
    const b = await test.at('2024-01-12').commit('Next', { author: BOB });
    const c = await test.at('2024-02-01').commit('End');
    const january = 'authored:2024-01';
    const february = 'committed:2024-02';
    await search(january);
    const git = vi.spyOn(data.repo, 'git');
    const stream = vi.spyOn(data.repo, 'gitStream');
    expect(await search(january + ' AND NOT is:merge')).toEqual(new Set([a, b]));
    expect(await search('(' + january + ' OR ' + february + ') AND NOT contributor:"Bob Builder"')).toEqual(
      new Set([a, c]),
    );
    expect(await search('(authored:2024-01-12 OR authored:2024-02-01) AND NOT is:merge')).toEqual(
      new Set([b, c]),
    );
    expect(await search('NOT (' + january + ' OR ' + february + ')')).toEqual(new Set());
    expect(await search('authored:2024-01-01 AND authored:2024-02')).toEqual(new Set());
    expect(await search('NOT NOT contributor:"Bob Builder"')).toEqual(new Set([b]));
    expect(git).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
  });

  it('resolves repeated searches once without mutating results reused by another group', async () => {
    const [a, b] = await test.commits('Fix red', 'Fix blue', 'Other');
    const read = vi.spyOn(data, 'search');
    expect(await search('(message:Fix AND message:red) OR (message:Fix AND NOT message:red)')).toEqual(
      new Set([a, b]),
    );
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('keeps negative expressions and hash and ref alternatives inside the current view', async () => {
    const a = await test.commit('Base');
    await test.checkoutNew('topic');
    const b = await test.commit('New work');
    await test.checkout('main');
    const c = await test.commit('Latest');
    await test.tag('release', { ref: a, message: 'Released' });
    expect(await search('NOT message:Base AND NOT message:Latest')).toEqual(new Set());
    expect(await search('NOT message:Base AND NOT message:Latest', all)).toEqual(new Set([b]));
    expect(await search('message:Base OR NOT message:Latest', all)).toEqual(new Set([a, b]));
    expect(await search('NOT message:Base OR NOT message:Latest', all)).toEqual(new Set([a, b, c]));
    expect(await search('NOT (message:Base OR NOT message:Latest)', all)).toEqual(new Set([c]));
    expect(await search('topic OR release')).toEqual(new Set([a]));
    expect(await search('topic OR release', all)).toEqual(new Set([a, b]));
    expect(await search('#' + a.slice(0, 8) + ' OR #' + b.slice(0, 8))).toEqual(new Set([a]));
    expect(await search(c.slice(0, 10) + ' OR message:Base')).toEqual(new Set([a, c]));
  });

  it('combines single-valued filters while preserving independent predicates and regex mode', async () => {
    const a = await test.commit('Fix old bug');
    await test.at('2024-01-03').commit('Fix new bug', { author: BOB });
    const read = vi.spyOn(data, 'search');
    expect(await search('authored:2024-01-01 AND author:Alice AND message:^Fix', head, true)).toEqual(
      new Set([a]),
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(await search('#' + a.slice(0, 8) + ' AND message:Fix')).toEqual(new Set([a]));
    expect(read).toHaveBeenCalledTimes(2);
    expect(await search('author:Alice AND author:Bob')).toEqual(new Set());
    expect(await search('message:Fix AND message:old')).toEqual(new Set([a]));
    expect(await search('contributor:"Bob Builder" AND NOT committed:2024')).toEqual(new Set());
    await expect(search('message:absent AND authored:2026-02-30')).rejects.toThrow(
      'February 2026 has 28 days.',
    );
  });

  it('limits complements to first-parent, file, and no-merge graphs', async () => {
    const a = await test.commit('Base', { files: { a: 'initial\n' } });
    await test.checkoutNew('topic');
    const side = await test.commit('Topic work');
    await test.checkout('main');
    const main = await test.commit('Main work');
    const merge = await test.merge('topic', { noFF: true });
    expect(await search('NOT message:Base', { ...head, firstParent: true })).toEqual(new Set([main, merge]));
    expect(await search('NOT message:Base', { ...head, noMerges: true })).toEqual(new Set([main, side]));
    expect(await search('NOT message:other', { ...head, paths: ['a'] })).toEqual(new Set([a]));
    expect(await search('NOT message:other', { ...head, lines: { path: 'a', start: 1, end: 1 } })).toEqual(
      new Set([a]),
    );
    expect(await search('branch:main AND NOT branch:topic', all)).toEqual(new Set([main, merge]));
    expect(await search('branch:topic AND NOT is:merge', all)).toEqual(new Set([a, side]));
  });

  it('stops before starting more clauses after a cancelled search', async () => {
    await test.commit('Start');
    const controller = new AbortController();
    const read = data.search.bind(data);
    const calls = vi.spyOn(data, 'search').mockImplementationOnce(async (...args) => {
      const result = await read(...args);
      controller.abort();
      return result;
    });
    await expect(
      search('message:Start OR message:Next', head, false, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveBeenCalledTimes(1);
  });
});
