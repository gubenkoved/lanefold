import { describe, expect, it } from 'vitest';
import { badPattern, searchArgs } from '../../src/core/log/revList';
import { parseSearch, type SearchQuery } from '../../src/shared/models';
import { restoreTabs } from '../../src/webview/state/tabs';

const head = { branch: 'main', sha: 'a'.repeat(40), detached: false, unborn: false };
const view = { scope: { type: 'head' } } as const;

/** The arguments of a search but for what every search starts and ends with. */
function args(query: SearchQuery, limit = 50): string[][] {
  return searchArgs(view, head, query, limit)!.map((variant) => {
    expect(variant.slice(0, 4)).toEqual([
      'log',
      '--format=%H',
      `--max-count=${limit}`,
      '--regexp-ignore-case',
    ]);
    expect(variant.slice(-2)).toEqual(['--end-of-options', 'HEAD']);
    return variant.slice(4, -2);
  });
}

describe('the changed: operator', () => {
  it('is parsed like the other operators, quotes and all', () => {
    expect(parseSearch('changed:retry')).toMatchObject({ changed: 'retry', text: undefined });
    expect(parseSearch('changed:"foo bar" fix')).toMatchObject({ changed: 'foo bar', text: 'fix' });
    expect(parseSearch('changed:retry file:src/ @alice after:2024-01-01')).toEqual({
      changed: 'retry',
      paths: ['src/'],
      author: 'alice',
      after: '2024-01-01',
    });
    // A value keeps its own colons and punctuation; the key is not case sensitive.
    expect(parseSearch('Changed:std::move(x)')).toMatchObject({ changed: 'std::move(x)' });
    expect(parseSearch('changed:(get|set)Timeout\\(')).toMatchObject({ changed: '(get|set)Timeout\\(' });
    // The last one counts, and nothing to look for is no search.
    expect(parseSearch('changed:a changed:b')).toMatchObject({ changed: 'b' });
    expect(parseSearch('changed:""')).toMatchObject({ changed: undefined, text: undefined });
    expect(parseSearch('changed:')).toMatchObject({ changed: undefined, text: 'changed:' });
    // It is an operator of its own: "unchanged:" and a word are text.
    expect(parseSearch('unchanged:x changed')).toMatchObject({
      changed: undefined,
      text: 'unchanged:x changed',
    });
  });
});

describe('searchArgs', () => {
  it('takes the words as they are, letter case aside', () => {
    expect(args({ message: 'fix (a|b)', author: 'a.b' })).toEqual([
      ['--fixed-strings', '--author=a.b', '--grep=fix (a|b)'],
    ]);
    // Plain text is in the message or names the author: two searches.
    expect(args({ text: 'login' })).toEqual([
      ['--fixed-strings', '--all-match', '--grep=login'],
      ['--fixed-strings', '--author=login'],
    ]);
  });

  it('finds the commits that added or removed a text with the pickaxe', () => {
    expect(args({ changed: 'retry' })).toEqual([['--fixed-strings', '--no-textconv', '-Sretry']]);
    // Whatever the text is, it stays the pickaxe's own: never another option, never split.
    expect(args({ changed: '--all' })).toEqual([['--fixed-strings', '--no-textconv', '-S--all']]);
    expect(args({ changed: 'foo bar -G.' })).toEqual([['--fixed-strings', '--no-textconv', '-Sfoo bar -G.']]);
  });

  it('combines it with the other operators, in both searches of a plain text', () => {
    const query = { changed: 'retry', author: 'alice', after: '2024-01-01', before: 'yesterday' };
    expect(args(query)).toEqual([
      [
        '--fixed-strings',
        '--since=2024-01-01',
        '--until=yesterday',
        '--no-textconv',
        '-Sretry',
        '--author=alice',
      ],
    ]);
    expect(args({ changed: 'retry', text: 'fix', message: 'net' })).toEqual([
      ['--fixed-strings', '--no-textconv', '-Sretry', '--all-match', '--grep=net', '--grep=fix'],
      ['--fixed-strings', '--no-textconv', '-Sretry', '--grep=net', '--author=fix'],
    ]);
    // Its paths, or else the view's.
    const limited = searchArgs({ ...view, paths: ['lib/'] }, head, { changed: 'x', paths: ['src/'] }, 5)!;
    expect(limited[0]!.slice(-4)).toEqual(['--end-of-options', 'HEAD', '--', 'src/']);
    const viewed = searchArgs({ ...view, paths: ['lib/'] }, head, { changed: 'x' }, 5)!;
    expect(viewed[0]!.slice(-4)).toEqual(['--end-of-options', 'HEAD', '--', 'lib/']);
  });

  it('reads everything as extended regular expressions with the switch on', () => {
    expect(args({ regex: true, message: '^fix(es)?:', author: 'a(lice|nna)' })).toEqual([
      ['--extended-regexp', '--author=a(lice|nna)', '--grep=^fix(es)?:'],
    ]);
    expect(args({ regex: true, text: 'log(in|out)' })).toEqual([
      ['--extended-regexp', '--all-match', '--grep=log(in|out)'],
      ['--extended-regexp', '--author=log(in|out)'],
    ]);
    // What changed: lines of the diff that match, not the number of occurrences.
    expect(args({ regex: true, changed: 'retry(Count|Delay) =' })).toEqual([
      ['--extended-regexp', '--no-textconv', '-Gretry(Count|Delay) ='],
    ]);
  });

  it('keeps the result cap, and has nothing to run without a commit to start from', () => {
    expect(searchArgs(view, head, { changed: 'x' }, 5000)![0]).toContain('--max-count=5000');
    const unborn = { branch: 'main', detached: false, unborn: true };
    expect(searchArgs(view, unborn, { changed: 'x' }, 10)).toBeUndefined();
  });
});

describe('an expression git cannot read', () => {
  it('is told with the expression and git’s reason', () => {
    expect(badPattern("fatal: command line, 'a(': Unmatched ( or \\(\n", { regex: true, text: 'a(' })).toBe(
      '‘a(’ is not a regular expression git can read: Unmatched ( or \\(',
    );
    expect(badPattern("fatal: header, '[': Invalid regular expression\n", { regex: true, author: '[' })).toBe(
      '‘[’ is not a regular expression git can read: Invalid regular expression',
    );
    // The pickaxe does not name its expression: it is the one asked for.
    expect(
      badPattern('fatal: invalid regex: Invalid preceding regular expression\n', {
        regex: true,
        changed: '*x',
      }),
    ).toBe('‘*x’ is not a regular expression git can read: Invalid preceding regular expression');
    // An expression with a quote in it, after other lines.
    expect(
      badPattern("warning: something\nfatal: command line, 'it's (': Unmatched ( or \\(\n", { regex: true }),
    ).toBe("‘it's (’ is not a regular expression git can read: Unmatched ( or \\(");
  });

  it('is not what any other failure is', () => {
    expect(badPattern("fatal: bad revision 'nope'\n", { regex: true, text: 'a' })).toBeUndefined();
    expect(badPattern('', { regex: true, changed: 'a(' })).toBeUndefined();
    expect(badPattern('fatal: invalid regex: Unmatched ( or \\(\n', { regex: true })).toBeUndefined();
  });
});

describe('a tab remembers its regular expression switch', () => {
  const stored = (tab: object) => ({ tabs: [{ id: 'a', title: 'All', ...tab }], activeTabId: 'a' });
  const all = { scope: { type: 'all' } };

  it('keeps it for a log and for the log of several repositories', () => {
    const log = { kind: 'log', view: all, search: '^fix', searchRegex: true };
    expect(restoreTabs(stored(log))?.tabs[0]).toMatchObject({ search: '^fix', searchRegex: true });
    const repos = { kind: 'repos', view: all, searchRegex: true };
    expect(restoreTabs(stored(repos))?.tabs[0]).toMatchObject({ searchRegex: true });
    expect(restoreTabs(stored({ kind: 'log', view: all }))?.tabs[0]!.searchRegex).toBeUndefined();
  });

  it('drops a tab whose switch is not one', () => {
    expect(restoreTabs(stored({ kind: 'log', view: all, searchRegex: 'yes' }))).toBeUndefined();
    expect(restoreTabs(stored({ kind: 'repos', view: all, searchRegex: 1 }))).toBeUndefined();
  });
});
