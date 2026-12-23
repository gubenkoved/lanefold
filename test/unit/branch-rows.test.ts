import { describe, expect, it } from 'vitest';
import type { RefInfo } from '../../src/shared/models';
import { namesBetween, refsOf, visibleRows, type Section } from '../../src/webview/views/log/branchRows';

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

  it('a filter lists matches without folders', () => {
    expect(rowsOf(NAMES, [], 'wind').map((row) => row.type)).toEqual(['ref', 'ref']);
  });
});
