import { describe, expect, it } from 'vitest';
import { followArgs, FollowParser, viewTip } from '../../src/core/log/follow';
import { revListArgs, searchArgs } from '../../src/core/log/revList';
import { followedPath } from '../../src/shared/models';
import { restoreTabs } from '../../src/webview/state/tabs';

const sha = (n: number) => n.toString(16).padStart(40, '0');

/** What `git log --follow --name-status -z --format=%x01%H` prints for these commits. */
function output(...commits: (readonly string[])[]): string {
  return commits.map(([hash, ...fields]) => `\x01${hash}\0\n${fields.join('\0')}\0`).join('');
}

function parse(path: string, text: string, chunk = text.length): FollowParser {
  const parser = new FollowParser(path);
  const bytes = Buffer.from(text, 'utf8');
  for (let at = 0; at < bytes.length && !parser.stopped; at += chunk)
    parser.push(bytes.subarray(at, at + chunk));
  return parser;
}

describe('the names a file had (git log --follow)', () => {
  it('asks git what each commit did to the one file, merges on request', () => {
    expect(followArgs(['--end-of-options', 'HEAD'], 'src/a b.ts')).toEqual([
      'log',
      '--follow',
      '--name-status',
      '-z',
      '--format=\x01%H',
      '--end-of-options',
      'HEAD',
      '--',
      'src/a b.ts',
    ]);
    // A name that reads as a pattern or as an option is that file, and nothing else.
    const odd = followArgs(['--branches', '--end-of-options', 'HEAD'], '[id].tsx', true);
    expect(odd.slice(0, 3)).toEqual(['log', '--follow', '-m']);
    expect(odd.slice(-2)).toEqual(['--', ':(literal)[id].tsx']);
    expect(followArgs([], '--all').slice(-2)).toEqual(['--', '--all']);
  });

  it('collects the earlier names, the latest first, and knows where the file was added', () => {
    const parser = parse(
      'lib/c d.ts',
      output(
        [sha(6), 'M', 'lib/c d.ts'],
        [sha(5), 'R100', 'b.ts', 'lib/c d.ts'],
        [sha(4), 'M', 'b.ts'],
        [sha(3), 'R087', 'a.ts', 'b.ts'],
        [sha(2), 'M', 'a.ts'],
        [sha(1), 'A', 'a.ts'],
      ),
    );
    expect(parser.names).toEqual(['b.ts', 'a.ts']);
    expect(parser.current).toBe('a.ts');
    expect(parser).toMatchObject({ created: true, seen: true, lastCommit: sha(1), stopped: undefined });
  });

  it('reads the same whatever the size of the chunks git’s output arrives in', () => {
    const text = output(
      [sha(4), 'M', 'ünï/новый.ts'],
      [sha(3), 'R100', 'ünï/старый.ts', 'ünï/новый.ts'],
      [sha(2), 'A', 'ünï/старый.ts'],
    );
    for (const chunk of [1, 2, 3, 7, 64])
      expect(parse('ünï/новый.ts', text, chunk).names).toEqual(['ünï/старый.ts']);
  });

  it('knows that the commit that added the file was not seen', () => {
    // A merge renamed it: the commits before are told only with the merges (see readEarlierNames).
    const parser = parse('b.ts', output([sha(3), 'M', 'b.ts'], [sha(2), 'M', 'b.ts']));
    expect(parser).toMatchObject({ created: false, seen: true, lastCommit: sha(2), names: [] });
    expect(parse('b.ts', '')).toMatchObject({ created: false, seen: false, lastCommit: undefined });
    // Deleted, and added again before: the oldest commit says where its history starts.
    const twice = parse('b.ts', output([sha(3), 'A', 'b.ts'], [sha(2), 'D', 'b.ts'], [sha(1), 'A', 'b.ts']));
    expect(twice).toMatchObject({ created: true, lastCommit: sha(1) });
    expect(parse('b.ts', output([sha(3), 'A', 'b.ts'], [sha(2), 'D', 'b.ts'])).created).toBe(false);
  });

  it('never lists the path itself, nor a name twice', () => {
    const parser = parse(
      'a.ts',
      output(
        [sha(5), 'R100', 'b.ts', 'a.ts'],
        [sha(4), 'R100', 'a.ts', 'b.ts'],
        [sha(3), 'R100', 'b.ts', 'a.ts'],
        [sha(2), 'A', 'b.ts'],
      ),
    );
    expect(parser.names).toEqual(['b.ts']);
    expect(parser.current).toBe('b.ts');
  });

  it('stops at a copy, at a folder, and after many names', () => {
    // A copy: the other file stays what it is, and its history is its own.
    const copy = parse(
      'b.ts',
      output([sha(3), 'M', 'b.ts'], [sha(2), 'C075', 'a.ts', 'b.ts'], [sha(1), 'A', 'a.ts']),
    );
    expect(copy).toMatchObject({ stopped: 'copy', names: [], current: 'b.ts' });

    // A folder: git lists the files in it.
    const folder = parse(
      'src',
      output([sha(2), 'M', 'src/a.ts', 'A', 'src/b.ts'], [sha(1), 'A', 'src/a.ts']),
    );
    expect(folder).toMatchObject({ stopped: 'folder', names: [] });
    // A file whose name another's starts with is not one.
    expect(parse('src', output([sha(1), 'A', 'src.ts'])).stopped).toBeUndefined();

    const renames = Array.from({ length: 40 }, (_, index) => [
      sha(100 - index),
      'R100',
      `n${index + 1}.ts`,
      `n${index}.ts`,
    ]);
    const many = parse('n0.ts', output(...renames));
    expect(many.stopped).toBe('limit');
    expect(many.names).toHaveLength(32);
    expect(many.names[0]).toBe('n1.ts');
  });

  it('follows one path that is not lines, nor plainly a folder, in the commit the view starts from', () => {
    expect(followedPath({ scope: { type: 'head' }, paths: ['src/a.ts'] })).toBe('src/a.ts');
    expect(followedPath({ scope: { type: 'head' }, paths: ['src/'] })).toBeUndefined();
    expect(followedPath({ scope: { type: 'head' }, paths: [''] })).toBeUndefined();
    expect(followedPath({ scope: { type: 'head' }, paths: ['a.ts', 'b.ts'] })).toBeUndefined();
    expect(followedPath({ scope: { type: 'head' } })).toBeUndefined();
    expect(
      followedPath({ scope: { type: 'head' }, lines: { path: 'a.ts', start: 1, end: 2 } }),
    ).toBeUndefined();

    expect(viewTip({ scope: { type: 'all' } })).toBe('HEAD');
    expect(viewTip({ scope: { type: 'refs', refs: ['feature/*', 'v1.0', 'main'] } })).toBe('v1.0');
    expect(viewTip({ scope: { type: 'refs', refs: ['feature/*'] } })).toBe('HEAD');
  });
});

describe('a log limited to a file and its earlier names', () => {
  const head = { branch: 'main', sha: sha(1), detached: false, unborn: false };
  const view = { scope: { type: 'head' }, paths: ['src/[id].ts'] } as const;

  it('adds the names as exact paths, and takes the file’s own path exactly once it is known to be one', () => {
    expect(revListArgs(view, head, 'topo').args).toEqual([
      'rev-list',
      '--parents',
      '--topo-order',
      '--end-of-options',
      'HEAD',
      '--',
      'src/[id].ts',
    ]);
    expect(revListArgs(view, head, 'topo', { names: ['lib/*.ts', 'old name.ts'], exact: true }).args).toEqual(
      [
        'rev-list',
        '--parents',
        '--topo-order',
        '--end-of-options',
        'HEAD',
        '--',
        ':(literal)src/[id].ts',
        ':(literal)lib/*.ts',
        'old name.ts',
      ],
    );
    // With the fast first load of an “all branches” view too.
    const all = revListArgs({ scope: { type: 'all' }, paths: ['b.ts'] }, head, 'date', {
      tips: [sha(1)],
      names: ['a.ts'],
    });
    expect(all.args).toEqual(['rev-list', '--parents', '--date-order', '--stdin', '--', 'b.ts', 'a.ts']);
    // Names without a path to go with are nothing to limit the log to.
    expect(revListArgs({ scope: { type: 'head' } }, head, 'topo', { names: ['a.ts'] }).args).toEqual([
      'rev-list',
      '--parents',
      '--topo-order',
      '--end-of-options',
      'HEAD',
    ]);
  });

  it('searches under the earlier names too, unless the search names its own paths', () => {
    const tail = (args: string[][] | undefined) =>
      args!.map((variant) => variant.slice(variant.indexOf('--')));
    expect(tail(searchArgs(view, head, { message: 'fix' }, 10, ['lib/*.ts']))).toEqual([
      ['--', 'src/[id].ts', ':(literal)lib/*.ts'],
    ]);
    expect(tail(searchArgs(view, head, { message: 'fix', paths: ['docs/'] }, 10, ['lib/*.ts']))).toEqual([
      ['--', 'docs/'],
    ]);
    expect(searchArgs({ scope: { type: 'head' } }, head, { message: 'fix' }, 10, ['a.ts'])![0]).not.toContain(
      'a.ts',
    );
  });
});

describe('a file history tab remembers whether it follows renames', () => {
  const tab = (view: unknown) => ({
    tabs: [{ id: 'a', kind: 'log', title: 'a.ts', view }],
    activeTabId: 'a',
  });

  it('keeps the choice, and drops a tab whose choice is not one', () => {
    const view = { scope: { type: 'head' }, paths: ['a.ts'], follow: false };
    expect(restoreTabs(tab(view))?.tabs[0]!.view).toEqual(view);
    expect(restoreTabs(tab({ ...view, follow: true }))?.tabs[0]!.view?.follow).toBe(true);
    expect(restoreTabs(tab({ ...view, follow: 'no' }))).toBeUndefined();
  });
});
