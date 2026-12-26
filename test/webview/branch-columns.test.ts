import { afterEach, describe, expect, it } from 'vitest';
import { clampWidth } from '../../src/webview/graph/columns';
import {
  BRANCH_COLUMNS,
  branchGrid,
  columnStarts,
  DEFAULT_COLUMNS,
  edgeAfter,
  fitBranchColumns,
  isDefaultColumns,
  parseBranchColumns,
  parseHidden,
  ROW_PADDING,
  setBranchColumns,
  setColumnWidth,
  shiftBranchColumn,
  useBranchColumns,
  widthWithin,
  type BranchColumn,
  type BranchColumns,
} from '../../src/webview/views/branches/branchColumns';

const having = (change: Partial<BranchColumns>): BranchColumns => ({ ...DEFAULT_COLUMNS, ...change });
const all = (widths: BranchColumns['widths'] = {}) => having({ hidden: [], widths });
const total = (columns: BranchColumns, width: number) =>
  Object.values(fitBranchColumns(columns, width).widths).reduce((sum, one) => sum + one, ROW_PADDING);

describe('the columns of the Branches view as they are kept', () => {
  it('come with the hash, and without the remote and the counts', () => {
    expect(parseBranchColumns(null)).toBe(DEFAULT_COLUMNS);
    expect(DEFAULT_COLUMNS.hidden).toEqual(['remote', 'files', 'lines']);
  });

  it('keep what 1.7.0 hid', () => {
    expect(parseHidden('standing author')).toEqual(
      having({ hidden: ['remote', 'author', 'files', 'lines', 'standing'] }),
    );
    expect(parseHidden('name [] date').hidden).toEqual(['remote', 'date', 'files', 'lines']);
  });

  it('take what is valid of what was stored', () => {
    const read = parseBranchColumns({
      order: ['date', 'nonsense', 'name', 'date', 'author', 'subject', 'standing'],
      hidden: ['author', 'name', 7],
      widths: { name: 300.4, date: 3, author: 'wide', subject: 200, sha: Infinity },
    });
    // Those it does not name are after the one they usually follow, and as they usually are.
    expect(read.order).toEqual([
      'date',
      'files',
      'lines',
      'name',
      'remote',
      'author',
      'subject',
      'standing',
      'sha',
    ]);
    expect(read.hidden).toEqual(['remote', 'author', 'files', 'lines']);
    // The latest commit has no width of its own, and none is too narrow to be dragged back.
    expect(read.widths).toEqual({ name: 300, date: clampWidth('date', 3) });
    for (const garbled of [7, 'x', {}, { order: 'name' }])
      expect(parseBranchColumns(garbled)).toBe(DEFAULT_COLUMNS);
  });
});

describe('how the columns fit a list', () => {
  it('gives the latest commit the room that is left', () => {
    const fit = fitBranchColumns(DEFAULT_COLUMNS, 1200);
    expect(fit.shown).toEqual(['name', 'subject', 'author', 'date', 'standing', 'sha']);
    expect(fit.widths).toEqual({ name: 444, author: 168, date: 104, standing: 160, sha: 84, subject: 234 });
    expect(branchGrid(fit)).toBe('444px minmax(0, 1fr) 168px 104px 160px 84px');
    expect(columnStarts(fit)).toMatchObject({ name: 6, subject: 450, author: 684 });
    // Without it, the name has it.
    const without = fitBranchColumns(having({ hidden: ['subject'], widths: { name: 200 } }), 1200);
    expect(without.rest).toBe('name');
    expect(without.widths.name).toBeGreaterThan(300);
  });

  it('keeps the widths given when the list changes', () => {
    const columns = having({ widths: { name: 300, author: 120, date: 90 } });
    for (const width of [1000, 1300, 1900])
      expect(fitBranchColumns(columns, width).widths).toMatchObject({ name: 300, author: 120, date: 90 });
  });

  it('leaves out the hash first, then the columns switched on, for a latest commit one can read', () => {
    const gone = (columns: BranchColumns, width: number) => {
      const { shown } = fitBranchColumns(columns, width);
      return BRANCH_COLUMNS.filter((column) => !columns.hidden.includes(column) && !shown.includes(column));
    };
    expect(gone(all(), 1500)).toEqual([]);
    expect(gone(all(), 1075)).toEqual(['sha']);
    expect(gone(all(), 1000)).toEqual(['lines', 'sha']);
    expect(gone(all(), 908)).toEqual(['files', 'lines', 'sha']);
    expect(gone(all(), 780)).toEqual(['remote', 'files', 'lines', 'sha']);
    // A narrow list has no room for the author and the latest commit, and the narrowest for less.
    expect(gone(DEFAULT_COLUMNS, 560)).toEqual(['subject', 'author', 'sha']);
    expect(gone(all(), 560)).toEqual(['remote', 'subject', 'author', 'files', 'lines', 'sha']);
    expect(gone(DEFAULT_COLUMNS, 331)).toEqual(['subject', 'author', 'sha']);
    expect(gone(DEFAULT_COLUMNS, 330)).toEqual(['subject', 'author', 'standing', 'sha']);
  });

  it('never is wider than the list, whatever widths were given', () => {
    const wide = Object.fromEntries(BRANCH_COLUMNS.map((column) => [column, 900]));
    for (const columns of [DEFAULT_COLUMNS, all(), all(wide), having({ widths: wide })])
      for (let width = 240; width <= 2400; width += 7) {
        const fit = fitBranchColumns(columns, width);
        expect(total(columns, width)).toBe(width);
        expect(fit.shown).toContain('name');
        expect(fit.widths[fit.rest]).toBeGreaterThanOrEqual(fit.rest === 'subject' ? 120 : 110);
      }
  });

  it('shows authors by their avatars where there is little room', () => {
    expect(fitBranchColumns(DEFAULT_COLUMNS, 1000).avatars).toBe(false);
    expect(fitBranchColumns(DEFAULT_COLUMNS, 760)).toMatchObject({ avatars: true, tight: true });
    expect(fitBranchColumns(having({ widths: { author: 40 } }), 1000).avatars).toBe(true);
  });
});

describe('resizing', () => {
  const fit = fitBranchColumns(DEFAULT_COLUMNS, 1200);

  it('uses the same limits and avatar snap as the graph, including for saved widths', () => {
    for (const column of ['author', 'date', 'files', 'lines', 'sha'] as const) {
      const roomy = fitBranchColumns(all(), 3000);
      for (const width of [1, 34, 69, 70, 108, 168, 3000]) {
        const expected = clampWidth(column, width);
        expect(widthWithin(roomy, column, width)).toBe(expected);
        expect(parseBranchColumns(all({ [column]: width })).widths[column]).toBe(expected);
      }
    }
  });

  it('takes the room from the latest commit, on either side of it', () => {
    expect(edgeAfter(fit, 'name')).toEqual({ column: 'name', sign: 1 });
    expect(edgeAfter(fit, 'subject')).toEqual({ column: 'author', sign: -1 });
    expect(edgeAfter(fit, 'date')).toEqual({ column: 'standing', sign: -1 });
    // The list ends after the last one.
    expect(edgeAfter(fit, 'sha')).toBeUndefined();
    // The avatars have the width they have.
    expect(edgeAfter(fitBranchColumns(DEFAULT_COLUMNS, 700), 'subject')).toBeUndefined();
  });

  it('stops where the latest commit, or the column, would be too narrow', () => {
    expect(widthWithin(fit, 'author', 200)).toBe(200);
    expect(widthWithin(fit, 'author', 5000)).toBe(168 + 234 - 120);
    expect(widthWithin(fit, 'author', 1)).toBe(34);
    // As wide as it gets, no other column goes for it.
    const widest = having({ widths: { author: widthWithin(fit, 'author', 5000) } });
    expect(fitBranchColumns(widest, 1200).shown).toEqual(fit.shown);
    // Nor in a narrow list, for a column that takes its room from the name.
    const narrow = fitBranchColumns(all(), 560);
    const dates = all({ date: widthWithin(narrow, 'date', 5000) });
    expect(fitBranchColumns(dates, 560).shown).toEqual(narrow.shown);
  });
});

describe('changing the columns', () => {
  afterEach(() => setBranchColumns(DEFAULT_COLUMNS));
  const now = () => useBranchColumns.getState().columns;

  it('moves a column past its neighbour on screen', () => {
    const { shown } = fitBranchColumns(now(), 1200);
    expect(shiftBranchColumn('name', 1, shown)).toBe(true);
    // The remote's column is off, and keeps its place.
    expect(now().order.slice(0, 3)).toEqual(['remote', 'subject', 'name']);
    expect(shiftBranchColumn('sha', 1, shown)).toBe(false);
    expect(isDefaultColumns(now())).toBe(false);
  });

  it('gives a column a width, and the usual ones back', () => {
    setColumnWidth('date' satisfies BranchColumn, 90);
    expect(now().widths).toEqual({ date: 90 });
    setBranchColumns(DEFAULT_COLUMNS);
    expect(isDefaultColumns(now())).toBe(true);
  });
});
