import { describe, expect, it } from 'vitest';
import type { RefInfo, StashEntry } from '../../src/shared/models';
import { pieces, type Span } from '../../src/shared/searchMatch';
import {
  foldersOf,
  foldersTo,
  folderOfOne,
  indexOfRow,
  joinedIn,
  namesBetween,
  refsOf,
  visibleRows,
  type Section,
} from '../../src/webview/views/log/branchRows';

const branch = (short: string): RefInfo =>
  ({ name: `refs/heads/${short}`, short, kind: 'branch', target: 'a'.repeat(40) }) as RefInfo;
const section = (...names: string[]): Section => ({
  id: 'local',
  label: 'Local',
  icon: 'git-branch',
  refs: names.map(branch),
  labelOf: (ref) => ref.short,
  folders: true,
});
const NONE: ReadonlySet<string> = new Set();
const rowsOf = (names: string[], folded: string[] = [], filter = '') =>
  visibleRows([section(...names)], NONE, filter, [], new Set(folded)).filter(
    (row) => row.type === 'ref' || row.type === 'folder',
  );
const NAMES = ['feature/a', 'feature/wind/b', 'feature/wind/c', 'main', 'work'];

describe('the rows of the branches pane', () => {
  it('a folder stands for every branch in it, in folders below it too', () => {
    const [feature, wind] = rowsOf(NAMES);
    expect(feature).toMatchObject({ type: 'folder', path: 'feature/', depth: 1 });
    expect(refsOf(feature!).map((ref) => ref.short)).toEqual([
      'feature/a',
      'feature/wind/b',
      'feature/wind/c',
    ]);
    expect(wind).toMatchObject({ type: 'folder', path: 'feature/wind/', depth: 2 });
    expect(refsOf(wind!).map((ref) => ref.short)).toEqual(['feature/wind/b', 'feature/wind/c']);
  });

  it('a range takes the branches between two rows, whichever comes first', () => {
    const rows = rowsOf(NAMES);
    const at = (label: string) => rows.find((row) => 'label' in row && row.label === label)!.id;
    const range = (from: string | undefined, to: string) =>
      namesBetween(rows, from && at(from), at(to)).map((name) => name.slice('refs/heads/'.length));
    expect(range('c', 'main')).toEqual(['feature/wind/c', 'feature/a', 'main']);
    expect(range('main', 'c')).toEqual(['feature/wind/c', 'feature/a', 'main']);
    // An open folder on the way counts only with the rows below it that are in the range.
    expect(range('wind', 'b')).toEqual(['feature/wind/b']);
    // The first row is gone: the other alone.
    expect(range(undefined, 'main')).toEqual(['main']);
  });

  it('a folded folder in a range counts with all that is in it', () => {
    const rows = rowsOf(NAMES, ['local/feature']);
    expect(rows.map((row) => row.type)).toEqual(['folder', 'ref', 'ref']);
    expect(namesBetween(rows, rows[0]!.id, rows[1]!.id)).toEqual([
      'refs/heads/feature/a',
      'refs/heads/feature/wind/b',
      'refs/heads/feature/wind/c',
      'refs/heads/main',
    ]);
  });

  it('says how many there are where not all are listed, for the view that lists them all', () => {
    const many = section(...Array.from({ length: 320 }, (_, n) => `wx-${1000 + n}`));
    const rest = (of: Section) =>
      visibleRows([of], new Set(), '', []).find((row) => row.type === 'more') as Record<string, unknown>;
    expect(rest(many)).toMatchObject({ count: 20, all: 320, here: true });
    expect(rest({ ...many, id: 'remote:origin', remote: 'origin' })).toMatchObject({ all: 320, here: false });
    // Tags are not in the Branches view.
    expect(rest({ ...many, id: 'tags' }).all).toBeUndefined();
  });

  it('a filter lists matches without folders', () => {
    expect(rowsOf(NAMES, [], 'wind').map((row) => row.type)).toEqual(['ref', 'ref']);
  });
});

describe('the branches listed first', () => {
  const local = section(...NAMES);
  const named = (name: string) => local.refs.find((ref) => ref.short === name)!;
  const rowsWith = (first: string[], folded: string[] = [], filter = '') =>
    visibleRows([{ ...local, first: first.map(named) }], NONE, filter, [], new Set(folded));
  const labels = (rows: ReturnType<typeof rowsWith>) =>
    rows.flatMap((row) => (row.type === 'ref' || row.type === 'folder' ? [row.label] : []));

  it('come before the folders, and one in a folder stays there too', () => {
    const rows = rowsWith(['feature/wind/b', 'main']);
    expect(labels(rows)).toEqual(['feature/wind/b', 'main', 'feature', 'wind', 'b', 'c', 'a', 'work']);
    expect(rows.slice(1, 3)).toMatchObject([
      { type: 'ref', depth: 1, again: true },
      { type: 'ref', depth: 1, again: false },
    ]);
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    // The heading and the folder count it once, and count it.
    expect(rows[0]).toMatchObject({ type: 'section', count: 5 });
    expect(refsOf(rows[3]!)).toHaveLength(3);
  });

  it('are in no way special for a filter', () => {
    expect(labels(rowsWith(['feature/wind/b', 'main'], [], 'wind'))).toEqual([
      'feature/wind/b',
      'feature/wind/c',
    ]);
  });

  it('are one branch in a range over both of its rows', () => {
    const rows = rowsWith(['feature/wind/b', 'main']);
    const names = namesBetween(rows, rows[1]!.id, rows.at(-1)!.id);
    expect(names).toHaveLength(5);
    expect(names.slice(0, 2)).toEqual(['refs/heads/feature/wind/b', 'refs/heads/main']);
  });

  it('are found in their folder once another branch is first', () => {
    const before = rowsWith(['feature/wind/b', 'main'])[1]!.id;
    const rows = rowsWith(['main']);
    expect(rows[indexOfRow(rows, before)]).toMatchObject({ label: 'b', depth: 3 });
    // Its folder is folded: it is nowhere.
    const folded = rowsWith(['main'], ['local/feature']);
    expect(indexOfRow(folded, before)).toBe(-1);
    expect(indexOfRow(rows, undefined)).toBe(-1);
  });

  it('do not add to how many are left out', () => {
    const many = section('a/x', ...Array.from({ length: 320 }, (_, n) => `wx-${1000 + n}`));
    const rows = visibleRows([{ ...many, first: [many.refs[0]!] }], new Set(), '', []);
    expect(rows.find((row) => row.type === 'more')).toMatchObject({ count: 20, all: 321 });
  });

  it('are listed once where they share no folder with another', () => {
    const rowsFor = (first: string[], ...names: string[]) => {
      const all = section(...names);
      return visibleRows(
        [{ ...all, first: all.refs.filter((ref) => first.includes(ref.short)) }],
        NONE,
        '',
        [],
      );
    };
    const alone = rowsFor(['docs/onboarding'], 'docs/onboarding', 'feature/a', 'feature/b', 'main');
    expect(labels(alone)).toEqual(['docs/onboarding', 'feature', 'a', 'b', 'main']);
    expect(alone[1]).toMatchObject({ id: 'local:refs/heads/docs/onboarding', depth: 1, again: false });
    expect(alone[0]).toMatchObject({ count: 4 });
    // The same row, in its place by the alphabet, once another branch is first.
    const other = rowsFor(['main'], 'chore/x', 'docs/onboarding', 'main');
    expect(labels(other)).toEqual(['main', 'chore/x', 'docs/onboarding']);
    expect(indexOfRow(other, alone[1]!.id)).toBe(3);

    // Alone in a folder that is in a bigger one: its row there stays.
    const deep = rowsFor(['team/docs/onboarding'], 'main', 'team/a', 'team/docs/onboarding');
    expect(labels(deep)).toEqual(['team/docs/onboarding', 'team', 'docs/onboarding', 'a', 'main']);
    expect(deep[1]).toMatchObject({ again: true });

    // The main branch too, and the two of them with each other.
    expect(labels(rowsFor(['work/trunk'], 'fix', 'work/trunk'))).toEqual(['work/trunk', 'fix']);
    expect(labels(rowsFor(['work/now', 'work/trunk'], 'work/now', 'work/trunk'))).toEqual([
      'work/now',
      'work/trunk',
      'work',
      'now',
      'trunk',
    ]);
    // Names that only start alike are in no folder together.
    expect(labels(rowsFor(['docs/x'], 'docs-old', 'docs/x', 'docsite/y'))).toEqual([
      'docs/x',
      'docsite/y',
      'docs-old',
    ]);
  });
});

describe('a folder that does not branch', () => {
  const labels = (names: string[], folded: string[] = []) => rowsOf(names, folded).map((row) => row.label);

  it('is one row with the branch in it, among the folders', () => {
    const rows = rowsOf(['docs/onboarding', 'feature/a', 'feature/b', 'main']);
    expect(rows).toMatchObject([
      { type: 'ref', id: 'local:refs/heads/docs/onboarding', label: 'docs/onboarding', depth: 1 },
      { type: 'folder', label: 'feature', depth: 1 },
      { type: 'ref', label: 'a', depth: 2 },
      { type: 'ref', label: 'b', depth: 2 },
      { type: 'ref', label: 'main', depth: 1 },
    ]);
    // However deep it is, and in a folder too.
    expect(labels(['a/b/c/d', 'main'])).toEqual(['a/b/c/d', 'main']);
    expect(labels(['feature/a', 'feature/wind/map/b'])).toEqual(['feature', 'wind/map/b', 'a']);
  });

  it('is one folder with the folder in it', () => {
    const names = ['dependabot/npm/react', 'dependabot/npm/vite', 'main'];
    expect(rowsOf(names)[0]).toMatchObject({
      type: 'folder',
      id: 'local/dependabot/npm',
      label: 'dependabot/npm',
      path: 'dependabot/npm/',
      depth: 1,
      refs: [{ short: 'dependabot/npm/react' }, { short: 'dependabot/npm/vite' }],
    });
    expect(labels(names)).toEqual(['dependabot/npm', 'react', 'vite', 'main']);
    expect(labels(names, ['local/dependabot/npm'])).toEqual(['dependabot/npm', 'main']);
    // It branches: the folders are apart again.
    expect(labels([...names, 'dependabot/docker/node'])).toEqual([
      'dependabot',
      'docker/node',
      'npm',
      'react',
      'vite',
      'main',
    ]);
  });

  it('is in a range as the branch it holds', () => {
    const rows = rowsOf(['docs/onboarding', 'feature/a', 'feature/b', 'main'], ['local/feature']);
    expect(namesBetween(rows, rows[0]!.id, rows[1]!.id)).toEqual([
      'refs/heads/docs/onboarding',
      'refs/heads/feature/a',
      'refs/heads/feature/b',
    ]);
    expect(namesBetween(rows, rows[2]!.id, rows[0]!.id)).toHaveLength(4);
  });

  it('is known by a local branch that is alone in it', () => {
    const refs = ['docs/onboarding', 'feature/a', 'feature/wind/b', 'main'].map(branch);
    const folder = (short: string) =>
      folderOfOne(
        refs.find((ref) => ref.short === short)!,
        refs,
      );
    expect(folder('docs/onboarding')).toBe('docs/');
    expect(folder('feature/a')).toBeUndefined();
    expect(folder('feature/wind/b')).toBe('feature/wind/');
    expect(folder('main')).toBeUndefined();
    expect(folderOfOne({ ...branch('origin/docs/x'), kind: 'remote' }, refs)).toBeUndefined();
  });
});

describe('the folders of a remote', () => {
  const remote = (...names: string[]): Section => ({
    ...section(),
    id: 'remote:origin:',
    label: 'origin',
    remote: 'origin',
    refs: names.map((name) => ({ ...branch(`origin/${name}`), kind: 'remote' })),
    labelOf: (ref) => ref.short.slice('origin/'.length),
  });
  const origin = remote('docs/a', 'feature/a', 'feature/wind/b', 'feature/wind/c', 'main');
  const labels = (rows: ReturnType<typeof visibleRows>) =>
    rows.map((row) => (row.type === 'more' ? `${row.count} more` : 'label' in row ? row.label : row.type));
  const listed = (of: Section, opened: string[] = []) => visibleRows([of], NONE, '', [], new Set(opened));

  it('start folded, and those opened are open', () => {
    expect(labels(listed(origin))).toEqual(['origin', 'docs/a', 'feature', 'main', 'addRemote']);
    const opened = listed(origin, ['remote:origin:/feature']);
    expect(labels(opened)).toEqual(['origin', 'docs/a', 'feature', 'wind', 'a', 'main', 'addRemote']);
    expect(opened[2]).toMatchObject({ type: 'folder', expanded: true });
    expect(opened[3]).toMatchObject({ type: 'folder', expanded: false });
    // The filter looks in them.
    expect(labels(visibleRows([origin], NONE, 'wind', []))).toEqual([
      'origin',
      'feature/wind/b',
      'feature/wind/c',
    ]);
  });

  it('are known by their branches, and by a row that joins them', () => {
    const feature = 'remote:origin:/feature';
    expect(foldersTo(origin, origin.refs[2]!)).toEqual([feature, `${feature}/wind`]);
    expect(foldersTo(origin, origin.refs[4]!)).toEqual([]);
    expect(foldersOf(origin)).toEqual(['remote:origin:/docs', feature, `${feature}/wind`]);
    // Opened while joined, "npm" is still in sight once "dependabot" holds more.
    const [, joined] = listed(remote('dependabot/npm/a', 'dependabot/npm/b'));
    const ids = joined?.type === 'folder' ? joinedIn(joined) : [];
    expect(ids).toEqual(['remote:origin:/dependabot', 'remote:origin:/dependabot/npm']);
    const apart = remote('dependabot/npm/a', 'dependabot/npm/b', 'dependabot/x');
    expect(labels(listed(apart, ids))).toEqual(['origin', 'dependabot', 'npm', 'a', 'b', 'x', 'addRemote']);
  });

  const many = (folder: string, count: number) =>
    Array.from({ length: count }, (_, n) => `${folder}/${1000 + n}`);

  it('are listed up to a limit, and one that is open there shows what is in it', () => {
    const teams = remote(...Array.from({ length: 1000 }, (_, n) => many(`team${1000 + n}`, 3)).flat());
    const folded = listed(teams);
    expect(folded).toHaveLength(303);
    expect(folded[301]).toMatchObject({ type: 'more', count: 2100, all: 3000, here: false });
    const one = listed(teams, ['remote:origin:/team1001']);
    expect(labels(one).slice(0, 7)).toEqual([
      'origin',
      'team1000',
      'team1001',
      '1000',
      '1001',
      '1002',
      'team1002',
    ]);
    expect(one).toHaveLength(306);
  });

  it('do not hide those after them, however much they hold', () => {
    const big = remote(...many('feature', 1000), ...many('fix', 200), ...many('user', 5), 'main');
    const one = listed(big, ['remote:origin:/feature']);
    expect(labels(one).slice(-5)).toEqual(['700 more', 'fix', 'user', 'main', 'addRemote']);
    expect(one.find((row) => row.type === 'more')).toMatchObject({
      depth: 2,
      all: 1000,
      within: 'origin/feature/',
    });
    // Open together, the small one is whole, and the big ones share what it leaves.
    const all = listed(big, foldersOf(big));
    expect(all.flatMap((row) => (row.type === 'more' ? [row.count] : []))).toEqual([852, 53]);
    const last = ['53 more', 'user', '1000', '1001', '1002', '1003', '1004', 'main', 'addRemote'];
    expect(labels(all).slice(-last.length)).toEqual(last);
  });

  it('leave nothing out where all of them fit', () => {
    const names = [...many('chore', 10), ...many('feature', 200), ...many('fix', 80), 'main'];
    expect(rowsOf(names)).toHaveLength(names.length + 3);
    const { length } = visibleRows([section(...names)], NONE, '', []).filter((row) => row.type === 'more');
    expect(length).toBe(0);
  });
});

describe('what the filter matched', () => {
  /** The rows a filter leaves, each with what it matched in brackets. */
  const found = (filter: string, sections: readonly Section[], stashes: readonly StashEntry[] = []) =>
    visibleRows(sections, new Set(), filter, stashes).map((row) => {
      const show = (text: string, marks: readonly Span[] = []) =>
        pieces(text, marks)
          .map((piece) => (piece.mark ? `[${piece.text}]` : piece.text))
          .join('');
      if (row.type === 'section' || row.type === 'ref') return show(row.label, row.marks);
      if (row.type !== 'stash' || !row.found) return row.type;
      const { title, branch, ref } = row.found;
      return [
        show(title.text, title.marks),
        show(row.stash.branch ?? '', branch),
        ref && show(ref.text, ref.marks),
      ]
        .filter(Boolean)
        .join(' | ');
    });
  const upstream: Section = {
    ...section(),
    id: 'remote:upstream:',
    label: 'upstream',
    remote: 'upstream',
    refs: ['upstream/main', 'upstream/feature/up'].map((short) => ({ ...branch(short), kind: 'remote' })),
    labelOf: (ref) => ref.short.slice('upstream/'.length),
  };
  const stash = (index: number, more: Partial<StashEntry>): StashEntry =>
    ({ index, sha: String(index), message: '', generated: false, ...more }) as StashEntry;

  it('is marked in every name, in any case', () => {
    expect(found('WI', [section(...NAMES)])).toEqual(['Local', 'feature/[wi]nd/b', 'feature/[wi]nd/c']);
    expect(rowsOf(NAMES).every((row) => !('marks' in row) || !row.marks)).toBe(true);
  });

  it('is every word, wherever it is', () => {
    expect(found('b wind', [section(...NAMES)])).toEqual(['Local', 'feature/[wind]/[b]']);
    expect(found('main up', [upstream])).toEqual(['[up]stream', '[main]']);
    const list = [
      stash(0, { message: 'Try the wind map', branch: 'feature/map' }),
      stash(1, { message: 'Try the sun', branch: 'main' }),
    ];
    // In its message and its branch together.
    expect(found('feature wind', [], list)).toEqual(['Stashes', 'Try the [wind] map | [feature]/map']);
    expect(found('try stash@{1}', [], list)).toEqual(['Stashes', '[Try] the sun | main | [stash@{1}]']);
    expect(found('wind sun', [], list)).toEqual([]);
  });

  it('is marked in a remote’s heading where its branches were found by the remote’s name', () => {
    expect(found('main', [upstream])).toEqual(['upstream', '[main]']);
    expect(found('stream', [upstream])).toEqual(['up[stream]', 'main', 'feature/up']);
    expect(found('up', [upstream])).toEqual(['[up]stream', 'feature/[up]', 'main']);
    expect(found('am/main', [upstream])).toEqual(['upstre[am]', '[main]']);
  });

  it('is shown for a stash too, whatever it is in', () => {
    const list = [
      stash(0, { message: 'Try the wind map', branch: 'feature/map' }),
      stash(1, { message: 'WIP on main: 1234567 Fix the wind', branch: 'main', generated: true }),
    ];
    expect(found('wind', [], list)).toEqual([
      'Stashes',
      'Try the [wind] map | feature/map',
      // Not in the short title: the whole message shows.
      'WIP on main: 1234567 Fix the [wind] | main',
    ]);
    expect(found('feature', [], list)).toEqual(['Stashes', 'Try the wind map | [feature]/map']);
    expect(found('stash@{0}', [], list)).toEqual(['Stashes', 'Try the wind map | feature/map | [stash@{0}]']);
  });
});
