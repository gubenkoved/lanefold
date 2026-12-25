import { describe, expect, it } from 'vitest';
import type { RefInfo, StashEntry } from '../../src/shared/models';
import { pieces, type Span } from '../../src/shared/searchMatch';
import {
  folderOfOne,
  indexOfRow,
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
const rowsOf = (names: string[], folded: string[] = [], filter = '') =>
  visibleRows([section(...names)], new Set(folded), filter, []).filter(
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
    visibleRows([{ ...local, first: first.map(named) }], new Set(folded), filter, []);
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
    expect(rows.find((row) => row.type === 'more')).toMatchObject({ count: 21, all: 321 });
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
