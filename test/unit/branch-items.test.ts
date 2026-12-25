import { describe, expect, it } from 'vitest';
import type { RefInfo } from '../../src/shared/models';
import {
  branchItems,
  branchSources,
  byRemote,
  extendedTo,
  findBranches,
  findUnfetched,
  idsBetween,
  isBase,
  justSource,
  limitsWhere,
  linesOf,
  listsRemote,
  mainBranch,
  nameMarks,
  nextSort,
  NO_FILTER,
  placeOnRemote,
  sameKind,
  standingsOf,
  stopsAt,
  toggleOnly,
  toggleSource,
  unfetchedItems,
  type BranchFacts,
  type BranchFilter,
  type BranchItem,
  type Sort,
  type Where,
} from '../../src/webview/views/branches/branchItems';
import { pieces, type Span } from '../../src/shared/searchMatch';
import { AGE_PARTS, isOfAge, type Age } from '../../src/webview/views/branches/ages';
import { authorsText, whereText } from '../../src/webview/views/branches/branchText';

const DAY = 86_400;
const NOW = 2_000 * DAY;

const local = (short: string, more: Partial<RefInfo> = {}): RefInfo => ({
  name: `refs/heads/${short}`,
  short,
  kind: 'branch',
  target: short,
  date: NOW,
  ...more,
});
const remote = (short: string, more: Partial<RefInfo> = {}): RefInfo => ({
  name: `refs/remotes/${short}`,
  short,
  kind: 'remote',
  remote: short.slice(0, short.indexOf('/')),
  target: short,
  date: NOW,
  ...more,
});
const facts = (more: Partial<BranchFacts> = {}): BranchFacts => ({
  standing: () => undefined,
  now: NOW,
  ...more,
});
const find = (
  refs: RefInfo[],
  filter: Partial<BranchFilter> = {},
  sort?: Sort,
  more?: Partial<BranchFacts>,
) => findBranches(branchItems(refs, ['origin', 'fork']), { ...NO_FILTER, ...filter }, sort, facts(more));
const names = (found: { items: readonly { name: string }[] }) => found.items.map((item) => item.name);

describe('the branches listed', () => {
  it('joins a local branch with the one of its name it tracks', () => {
    const items = branchItems(
      [
        local('main', { upstream: 'origin/main', behind: 3, ahead: 0 }),
        local('topic', { upstream: 'origin/topic', behind: 1, ahead: 2 }),
        local('mine', { upstream: 'origin/theirs' }),
        local('old', { upstream: 'origin/old', gone: true }),
        remote('origin/HEAD'),
        remote('origin/main'),
        remote('origin/topic'),
        remote('origin/theirs'),
        remote('fork/main'),
        { ...local('v1'), name: 'refs/tags/v1', kind: 'tag' },
      ],
      ['origin', 'fork'],
    );
    expect(items.map(({ id, name, remote: on, tip }) => [id, name, on, tip])).toEqual([
      // Behind only: the latest commit is the remote's.
      ['refs/heads/main', 'main', 'origin', 'origin/main'],
      ['refs/heads/topic', 'topic', 'origin', 'topic'],
      ['refs/heads/mine', 'mine', undefined, 'mine'],
      ['refs/heads/old', 'old', undefined, 'old'],
      ['refs/remotes/origin/theirs', 'theirs', 'origin', 'origin/theirs'],
      ['refs/remotes/fork/main', 'main', 'fork', 'fork/main'],
    ]);
  });

  it('knows a remote whose name holds a slash', () => {
    const [item] = branchItems([remote('team/ci/fix')], ['team', 'team/ci']);
    expect(item).toMatchObject({ name: 'fix', remote: 'team/ci' });
  });

  it('compares with the main branch as the remote has it', () => {
    const refs = [local('main', { upstream: 'origin/main' }), remote('origin/main')];
    const head = { detached: false, unborn: false };
    expect(mainBranch({ refs, head, trunk: 'main' })?.short).toBe('origin/main');
    expect(mainBranch({ refs: [local('main')], head, trunk: 'main' })?.short).toBe('main');
    expect(mainBranch({ refs: [remote('origin/main')], head, trunk: 'origin/main' })?.short).toBe(
      'origin/main',
    );
    expect(mainBranch({ refs, head })).toBeUndefined();
    const [item] = branchItems(refs, ['origin']);
    expect(isBase(item!, 'origin/main')).toBe(true);
    expect(isBase(item!, 'refs/heads/main')).toBe(true);
    expect(isBase(item!, 'topic')).toBe(false);
  });
});

describe('finding branches', () => {
  const at = (days: number) => ({ date: NOW - days * DAY });

  it('puts the best match first, the latest first among equals', () => {
    const refs = [
      remote('origin/WX-1-to-master', at(1)),
      remote('origin/fix/master-key', at(9)),
      remote('origin/master', at(5)),
      remote('origin/master-old', at(900)),
      remote('origin/webmaster', at(0)),
      remote('origin/WX-2-to-master', at(0)),
      remote('origin/develop', at(0)),
    ];
    expect(names(find(refs, { text: 'Master' }))).toEqual([
      'master',
      'master-old',
      'fix/master-key',
      'WX-2-to-master',
      'WX-1-to-master',
      'webmaster',
    ]);
    // Without a search, the latest first.
    expect(names(find(refs))[0]).toBe('develop');
    // Every word, in any order; the remote may be typed too.
    expect(names(find(refs, { text: 'master origin/wx-1' }))).toEqual(['WX-1-to-master']);
    // What only the remote's name finds comes after the rest, however recent.
    const others = [
      remote('origin/plan', at(0)),
      remote('origin/editor', at(9)),
      remote('origin/orbit', at(20)),
    ];
    expect(names(find(others, { text: 'or' }))).toEqual(['orbit', 'editor', 'plan']);
  });

  it('lists those of the sources checked, and those in one place only', () => {
    const refs = [
      local('both', { upstream: 'origin/both' }),
      remote('origin/both'),
      remote('fork/both'),
      local('kept', { upstream: 'origin/other' }),
      remote('origin/other'),
      local('private'),
      local('pushed'),
      remote('fork/pushed'),
      local('left', { upstream: 'origin/left', gone: true }),
      remote('origin/theirs'),
      remote('fork/theirs'),
    ];
    const at = (where: Partial<BranchFilter>) =>
      find(refs, where)
        .items.map((item) => (item.local ? item.name : `${item.remote}/${item.name}`))
        .sort();
    expect(at({ unchecked: ['on:origin', 'on:fork'] })).toEqual([
      'both',
      'kept',
      'left',
      'private',
      'pushed',
    ]);
    // A branch in two places is listed while either is checked, one for each of the other remotes.
    expect(at({ unchecked: ['local', 'on:fork'] })).toEqual(['both', 'origin/other', 'origin/theirs']);
    expect(at({ unchecked: ['local', 'on:origin'] })).toEqual(['fork/both', 'fork/pushed', 'fork/theirs']);
    // On no remote: under its name, or under the one it tracks.
    expect(at({ only: 'local' })).toEqual(['left', 'private']);
    expect(at({ only: 'remote' })).toEqual(['fork/theirs', 'origin/theirs']);
    expect(at({ only: 'remote', unchecked: ['on:origin'] })).toEqual(['fork/theirs']);
    expect(branchSources(branchItems(refs, ['origin', 'fork']), ['origin', 'fork', 'new'])).toEqual([
      { source: 'local', remote: undefined, count: 5 },
      { source: 'on:origin', remote: 'origin', count: 3 },
      { source: 'on:fork', remote: 'fork', count: 3 },
      { source: 'on:new', remote: 'new', count: 0 },
    ]);
  });

  it('checks sources one by one, and says which', () => {
    const sources = branchSources([], ['origin', 'fork', 'mirror']);
    const ids = sources.map(({ source }) => source);
    const all: Where = { unchecked: [] };
    const say = (where: Where) => whereText(where, sources);
    expect(say(all)).toBe('All sources');
    expect(limitsWhere(all, ids)).toBe(false);
    const three = toggleSource(all, 'on:mirror', ids);
    expect(say(three)).toBe('3 of 4 sources');
    expect(say(toggleSource(three, 'on:mirror', ids))).toBe('All sources');
    expect(listsRemote(three, 'mirror')).toBe(false);
    const two = toggleSource(justSource('local', ids), 'on:origin', ids);
    expect(say(two)).toBe('Local, origin');
    expect(limitsWhere(two, ids)).toBe(true);
    expect(say(toggleOnly(two, 'remote', ids))).toBe('origin, remote only');
    expect(say(toggleOnly(all, 'remote', ids))).toBe('Remote only');
    expect(say(toggleOnly(toggleOnly(all, 'local', ids), 'local', ids))).toBe('All sources');
    // What is asked for is never what no source checked can have.
    expect(toggleOnly(justSource('on:fork', ids), 'local', ids)).toEqual({
      unchecked: ['on:origin', 'on:mirror'],
      only: 'local',
    });
    expect(toggleSource(toggleOnly(two, 'local', ids), 'local', ids)).toEqual({
      unchecked: ['on:fork', 'on:mirror', 'local'],
      only: undefined,
    });
  });

  it('counts what each filter could choose of what the others leave', () => {
    const ages = (dates: readonly number[]) => AGE_PARTS.map((age) => dates.filter(isOfAge(age, NOW)).length);
    const refs = [
      remote('origin/main', at(0)),
      remote('origin/a', at(2)),
      remote('origin/b', at(100)),
      remote('origin/c', at(500)),
      remote('origin/d', at(1999)),
    ];
    const standing = standingsOf({
      base: 'x',
      counts: { 'origin/a': [0, 1], 'origin/b': [2, 9], 'origin/c': [0, 5], 'origin/d': [1, 0] },
    });
    const more = { standing, base: 'origin/main' };
    const all = find(refs, {}, undefined, more);
    expect(ages(all.dates)).toEqual([2, 1, 1, 1]);
    // The one compared with is neither.
    expect(all.merged).toEqual({ any: 5, merged: 2, own: 2 });
    const merged = find(refs, { merged: 'merged' }, undefined, more);
    expect(names(merged)).toEqual(['a', 'c']);
    expect(ages(merged.dates)).toEqual([1, 0, 1, 0]);
    expect(merged.merged).toEqual({ any: 5, merged: 2, own: 2 });
    const both = find(refs, { merged: 'own', age: AGE_PARTS[1] }, undefined, more);
    expect(names(both)).toEqual(['b']);
    expect(both.merged).toEqual({ any: 1, merged: 0, own: 1 });
  });

  it('finds what several authors made last, or everyone but them', () => {
    const refs = ['a', 'b', 'c', 'd', 'e'].map((name, days) => remote(`origin/${name}`, at(days * 20)));
    const more = {
      tips: {
        authors: ['Ada', 'Bob', 'Cy'].map((name) => ({ name, email: `${name}@x` })),
        // (Not known yet of e.)
        commits: { 'origin/a': [0, ''], 'origin/b': [1, ''], 'origin/c': [2, ''], 'origin/d': [0, ''] },
      } as const,
    };
    const by = (authors: string[], exceptAuthors?: boolean, age?: Age) =>
      find(refs, { authors, exceptAuthors, age }, undefined, more);
    expect(names(by(['Ada']))).toEqual(['a', 'd']);
    expect(names(by(['Ada', 'Cy']))).toEqual(['a', 'c', 'd']);
    expect(names(by(['Ada', 'Cy'], true))).toEqual(['b', 'e']);
    expect(names(by([], true))).toEqual(['a', 'b', 'c', 'd', 'e']);
    // How many each has does not depend on who is chosen, but on what else is asked for.
    expect([...by(['Bob']).authors]).toEqual([
      ['Ada', 2],
      ['Bob', 1],
      ['Cy', 1],
    ]);
    expect([...by(['Bob'], false, AGE_PARTS[0]).authors]).toEqual([
      ['Ada', 1],
      ['Bob', 1],
    ]);
    const say = (authors: string[], exceptAuthors?: boolean) => authorsText({ authors, exceptAuthors });
    expect(say([])).toBe('Any author');
    expect(say(['Ada', 'Cy'])).toBe('Ada, Cy');
    expect(say(['Ada'], true)).toBe('Not Ada');
    expect(say(['Ada', 'Bob', 'Cy'])).toBe('3 authors');
    expect(say(['Ada', 'Bob', 'Cy'], true)).toBe('All but 3 authors');
  });

  it('sorts by the remote: what is left to push, then to pull, and last what is only here', () => {
    const on = (short: string, more: Partial<RefInfo> = {}) =>
      local(short, {
        upstream: `origin/${short}`,
        upstreamTarget: { remote: 'origin', branch: short },
        ...more,
      });
    const refs = [
      local('alone'),
      // It pulls from a branch here.
      local('stacked', { upstream: 'alone' }),
      on('gone', { gone: true }),
      on('pull', { behind: 4 }),
      remote('origin/pull'),
      on('push', { ahead: 2 }),
      remote('origin/push'),
      remote('fork/there'),
    ];
    const { items } = find(refs, {}, { key: 'remote' });
    expect(items.map((item) => [item.name, placeOnRemote(item)])).toEqual([
      ['push', 'origin'],
      ['pull', 'origin'],
      ['there', 'fork'],
      ['gone', 'origin/gone'],
      ['alone', undefined],
      ['stacked', undefined],
    ]);
  });

  it('sorts by a column, the other way round, and back', () => {
    expect(nextSort(undefined, 'name')).toEqual({ key: 'name' });
    expect(nextSort({ key: 'name' }, 'name')).toEqual({ key: 'name', reverse: true });
    expect(nextSort({ key: 'name', reverse: true }, 'name')).toBeUndefined();
    expect(nextSort({ key: 'name', reverse: true }, 'date')).toEqual({ key: 'date' });
    const refs = [remote('origin/r1.10', at(1)), remote('origin/r1.9', at(3)), remote('origin/B', at(2))];
    const more = {
      tips: {
        authors: [
          { name: 'Zoe', email: 'z@x' },
          { name: 'Al', email: 'a@x' },
        ],
        commits: { 'origin/r1.10': [0, ''], 'origin/r1.9': [1, ''], 'origin/B': [0, ''] },
      } as const,
      standing: standingsOf({
        base: 'x',
        counts: { 'origin/r1.10': [0, 4], 'origin/r1.9': [7, 1], 'origin/B': [7, 0] },
      }),
    };
    const by = (key: Sort['key'], reverse?: boolean) => names(find(refs, {}, { key, reverse }, more));
    expect(by('name')).toEqual(['B', 'r1.9', 'r1.10']);
    expect(by('name', true)).toEqual(['r1.10', 'r1.9', 'B']);
    expect(by('date', true)).toEqual(['r1.9', 'B', 'r1.10']);
    expect(by('author')).toEqual(['r1.9', 'r1.10', 'B']);
    expect(by('standing')).toEqual(['B', 'r1.9', 'r1.10']);
    expect(names(find(refs, { authors: ['Al'] }, undefined, more))).toEqual(['r1.9']);
  });

  it('says what is merged where git cannot count for all', () => {
    const standing = standingsOf({ base: 'x', counts: {}, merged: ['a'] }, { b: [3, 4] });
    expect(standing('a')).toEqual({ merged: true });
    expect(standing('b')).toEqual({ merged: false, own: 3, behind: 4 });
    expect(standing('c')).toEqual({ merged: false });
    expect(standingsOf(undefined)('a')).toBeUndefined();
    expect(standingsOf({ base: 'x', counts: {} })('a')).toBeUndefined();
  });

  it('marks what was searched for, in the remote’s name where the branch’s own does not have it', () => {
    const [mine, theirs] = branchItems([local('WX-1-Fix-login'), remote('origin/abc-ab')], ['origin']);
    const marked = (item: BranchItem, ...words: string[]) => {
      const marks = nameMarks(item, words);
      const show = (text: string, spans: readonly Span[] = []) =>
        pieces(text, spans)
          .map((piece) => (piece.mark ? `[${piece.text}]` : piece.text))
          .join('');
      const name = show(item.name, marks?.name);
      return marks?.byRemote ? `${show(item.remote!, marks.remote)}/${name}` : name;
    };
    expect(marked(mine!, 'login', 'wx')).toBe('[WX]-1-Fix-[login]');
    expect(marked(mine!)).toBe('WX-1-Fix-login');
    expect(marked(theirs!, 'ab', 'bc')).toBe('[abc]-[ab]');
    expect(marked(theirs!, 'orig', 'abc')).toBe('[orig]in/[abc]-ab');
    expect(marked(theirs!, 'gin/ab')).toBe('ori[gin]/[ab]c-ab');
  });

  it('chooses from one to another', () => {
    const items = branchItems([local('a'), local('b'), local('c')], []);
    const id = (name: string) => `refs/heads/${name}`;
    expect(idsBetween(items, id('c'), id('b'))).toEqual([id('b'), id('c')]);
    expect(idsBetween(items, undefined, id('b'))).toEqual([id('b')]);
    expect(idsBetween(items, id('gone'), id('b'))).toEqual([id('b')]);
    expect(idsBetween(items, id('a'), id('gone'))).toEqual([]);
  });
});

describe('branches a remote has that are not fetched', () => {
  const here = branchItems(
    [local('main', { upstream: 'origin/main' }), remote('origin/main'), remote('fork/bot/a')],
    ['origin', 'fork'],
  );

  it('are those with no copy here, found by name with or without the remote', () => {
    const away = unfetchedItems('origin', ['main', 'bot/a', 'bot/b', 'robot'], here);
    expect(away.map(({ id, unfetched }) => [id, unfetched])).toEqual([
      ['refs/remotes/origin/bot/a', true],
      ['refs/remotes/origin/bot/b', true],
      ['refs/remotes/origin/robot', true],
    ]);
    expect(findUnfetched(away, 'bot').map((item) => item.name)).toEqual(['bot/a', 'bot/b', 'robot']);
    expect(findUnfetched(away, 'origin bot/b').map((item) => item.name)).toEqual(['bot/b']);
  });

  it('come after a line that says so, where the keyboard stops to ask for them', () => {
    const items = unfetchedItems('origin', ['bot/a'], here);
    const lines = (state: 'ask' | 'asking' | 'known' | 'failed') =>
      linesOf(here, [{ remote: 'origin', state, items: state === 'known' ? items : [] }]);
    expect(lines('known').map((line) => line.id)).toEqual([
      'refs/heads/main',
      'refs/remotes/fork/bot/a',
      'unfetched:origin',
      'refs/remotes/origin/bot/a',
    ]);
    expect((['ask', 'asking', 'known', 'failed'] as const).map((state) => stopsAt(lines(state)[2]!))).toEqual(
      [true, false, true, true],
    );
  });

  it('are chosen with others of their kind, past the lines between and no further', () => {
    const away = (name: string, ...names: string[]) => ({
      remote: name,
      state: 'known' as const,
      items: unfetchedItems(name, names, []),
    });
    // 0 main, 1 fork/bot/a; 2 the line of origin, 3 a, 4 b, 5 c; 6 the line of fork, 7 d, 8 e.
    const lines = linesOf(here, [away('origin', 'a', 'b', 'c'), away('fork', 'd', 'e')]);
    const to = (at: number, target: number) => extendedTo(lines, at, target)?.name;
    expect([to(3, 4), to(5, 6), to(3, 8), to(4, 7)]).toEqual(['b', 'd', 'e', 'd']);
    expect([to(4, 3), to(7, 6), to(8, 0), to(5, 1)]).toEqual(['a', 'c', 'a', 'a']);
    // At the edges of its kind, and from a line that is no branch.
    expect([to(3, 2), to(8, 8), to(1, 2), to(2, 3)]).toEqual([undefined, undefined, undefined, undefined]);
    expect([to(0, 5), to(1, 0)]).toEqual(['bot/a', 'main']);
    const items = lines.flatMap((line) => ('item' in line ? [line.item] : []));
    expect(sameKind(items[0]!, items[1]!)).toBe(true);
    expect(sameKind(items[1]!, items[2]!)).toBe(false);
    expect(byRemote(items.slice(1))).toEqual([
      { remote: 'fork', names: ['bot/a', 'd', 'e'] },
      { remote: 'origin', names: ['a', 'b', 'c'] },
    ]);
  });
});
