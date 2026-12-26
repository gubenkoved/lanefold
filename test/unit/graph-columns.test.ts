import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COLUMNS,
  COLUMN_WIDTHS,
  resizeColumn,
  resetWidths,
  usualWidths,
  fitColumns,
  gridTemplate,
  isDefaultColumns,
  moveColumn,
  parseColumns,
  shiftColumn,
  columnHeading,
  toggleColumn,
  toggleDescription,
  visibleColumns,
  type GraphColumns,
} from '../../src/webview/graph/columns';

/** The columns that are off as they come. */
const OFF: GraphColumns['hidden'] = ['signature', 'committer', 'committed', 'files', 'lines'];

const columns = (order: GraphColumns['order'], hidden: GraphColumns['hidden'] = []): GraphColumns => ({
  order,
  hidden,
});

describe('stored columns', () => {
  it('gives the usual columns for anything unusable', () => {
    for (const value of [undefined, null, 'author', 42, {}, { order: 'message' }, { hidden: ['author'] }])
      expect(parseColumns(value)).toEqual(DEFAULT_COLUMNS);
  });

  it('keeps what is valid: known columns once, the message always shown', () => {
    expect(
      parseColumns({
        order: ['sha', 'nope', 'date', 'sha', 7, 'message', 'author'],
        hidden: ['message', 'author', 'bogus'],
      }),
    ).toEqual(
      columns(
        ['sha', 'files', 'lines', 'date', 'committed', 'message', 'signature', 'author', 'committer'],
        ['signature', 'author', 'committer', 'committed', 'files', 'lines'],
      ),
    );
  });

  it('puts the columns it does not name (newer ones) after those they follow, on or off as they come', () => {
    // Stored before the other columns existed: they stay off.
    expect(parseColumns({ order: ['date', 'message'], hidden: ['date'] })).toEqual(
      columns(
        ['date', 'committed', 'sha', 'files', 'lines', 'message', 'signature', 'author', 'committer'],
        ['signature', 'committer', 'date', 'committed', 'files', 'lines'],
      ),
    );
    // With the counts of files on, before there were a committer, a commit date and a signature.
    expect(
      parseColumns({ order: ['message', 'author', 'date', 'sha', 'files', 'lines'], hidden: ['lines'] }),
    ).toEqual(columns(DEFAULT_COLUMNS.order, ['signature', 'committer', 'committed', 'lines']));
    expect(parseColumns({ order: ['message', 'author', 'date', 'sha'], hidden: [] })).toEqual(
      DEFAULT_COLUMNS,
    );
  });

  it('keeps the counts of files and lines switched on, where they were put', () => {
    const stored = {
      order: ['message', 'lines', 'signature', 'author', 'committer', 'date', 'committed', 'sha', 'files'],
      hidden: ['files'],
    };
    expect(parseColumns(stored)).toEqual(columns(stored.order as GraphColumns['order'], ['files']));
  });

  it('lists hidden columns in their usual order', () => {
    expect(parseColumns({ order: DEFAULT_COLUMNS.order, hidden: ['sha', 'author'] }).hidden).toEqual([
      'author',
      'sha',
    ]);
  });
});

describe('the usual columns', () => {
  it('leave off what is read from git only once switched on, and what repeats the author', () => {
    expect(DEFAULT_COLUMNS.hidden).toEqual(OFF);
    expect(visibleColumns(DEFAULT_COLUMNS, new Set())).toEqual(['message', 'author', 'date', 'sha']);
    expect(visibleColumns(toggleColumn(DEFAULT_COLUMNS, 'files'), new Set())).toEqual([
      'message',
      'author',
      'date',
      'sha',
      'files',
    ]);
  });
});

describe('switching columns on and off', () => {
  it('switches a column off and on again', () => {
    const off = toggleColumn(DEFAULT_COLUMNS, 'date');
    expect(off).toEqual(
      columns(DEFAULT_COLUMNS.order, ['signature', 'committer', 'date', 'committed', 'files', 'lines']),
    );
    expect(toggleColumn(off, 'date')).toEqual(DEFAULT_COLUMNS);
    expect(toggleColumn(toggleColumn(off, 'sha'), 'author').hidden).toEqual([
      'signature',
      'author',
      'committer',
      'date',
      'committed',
      'sha',
      'files',
      'lines',
    ]);
    expect(toggleColumn(toggleColumn(DEFAULT_COLUMNS, 'lines'), 'files').hidden).toEqual([
      'signature',
      'committer',
      'committed',
    ]);
  });

  it('never switches the message off', () => {
    expect(toggleColumn(DEFAULT_COLUMNS, 'message')).toBe(DEFAULT_COLUMNS);
  });

  it('knows the usual columns', () => {
    expect(isDefaultColumns(DEFAULT_COLUMNS)).toBe(true);
    expect(isDefaultColumns(parseColumns(JSON.parse(JSON.stringify(DEFAULT_COLUMNS))))).toBe(true);
    expect(isDefaultColumns(toggleColumn(DEFAULT_COLUMNS, 'sha'))).toBe(false);
    expect(isDefaultColumns(toggleColumn(DEFAULT_COLUMNS, 'files'))).toBe(false);
    expect(isDefaultColumns(moveColumn(DEFAULT_COLUMNS, 'date', 'author'))).toBe(false);
  });
});

/** An order with the columns off by default left out: what a move does to the others. */
const usual = (of: GraphColumns | undefined) => of?.order.filter((id) => !OFF.includes(id));

describe('moving columns', () => {
  it('moves a column before another, or to the end', () => {
    expect(usual(moveColumn(DEFAULT_COLUMNS, 'date', 'author'))).toEqual([
      'message',
      'date',
      'author',
      'sha',
    ]);
    expect(usual(moveColumn(DEFAULT_COLUMNS, 'sha', 'message'))).toEqual([
      'sha',
      'message',
      'author',
      'date',
    ]);
    expect(usual(moveColumn(DEFAULT_COLUMNS, 'message', undefined))).toEqual([
      'author',
      'date',
      'sha',
      'message',
    ]);
  });

  it('leaves the columns as they are when nothing moves', () => {
    expect(moveColumn(DEFAULT_COLUMNS, 'author', 'author')).toBe(DEFAULT_COLUMNS);
    expect(moveColumn(DEFAULT_COLUMNS, 'author', 'committer')).toBe(DEFAULT_COLUMNS);
    expect(moveColumn(DEFAULT_COLUMNS, 'lines', undefined)).toBe(DEFAULT_COLUMNS);
  });

  it('moves a column past its neighbour on screen', () => {
    const all = visibleColumns(DEFAULT_COLUMNS, new Set());
    expect(usual(shiftColumn(DEFAULT_COLUMNS, 'date', -1, all))).toEqual([
      'message',
      'date',
      'author',
      'sha',
    ]);
    expect(usual(shiftColumn(DEFAULT_COLUMNS, 'message', 1, all))).toEqual([
      'author',
      'message',
      'date',
      'sha',
    ]);
    expect(shiftColumn(DEFAULT_COLUMNS, 'message', -1, all)).toBeUndefined();
    expect(shiftColumn(DEFAULT_COLUMNS, 'sha', 1, all)).toBeUndefined();
  });

  it('steps over the columns switched off, which keep their places', () => {
    const noAuthor = toggleColumn(DEFAULT_COLUMNS, 'author');
    const shown = visibleColumns(noAuthor, new Set());
    expect(shown).toEqual(['message', 'date', 'sha']);
    // Date goes left of the message; the author, off, stays between them.
    expect(usual(shiftColumn(noAuthor, 'date', -1, shown))).toEqual(['date', 'message', 'author', 'sha']);
    // The message goes right of the date.
    expect(usual(shiftColumn(noAuthor, 'message', 1, shown))).toEqual(['author', 'date', 'message', 'sha']);
  });

  it('cannot move a column that is not on screen', () => {
    const shown = visibleColumns(DEFAULT_COLUMNS, new Set(['sha'] as const));
    expect(shiftColumn(DEFAULT_COLUMNS, 'sha', -1, shown)).toBeUndefined();
  });
});

/** What fitColumns does to the columns beside lanes in `width` px: left out, and shortened. */
const fit = (of: GraphColumns, width: number) => {
  const { dropped, compact } = fitColumns(of, width);
  return { dropped: [...dropped], compact: [...compact] };
};

describe('a narrow graph', () => {
  it('uses the space left for names, then the avatar, before losing the hash', () => {
    const layout = (width: number) => fitColumns(DEFAULT_COLUMNS, width);
    expect(layout(656).widths).toEqual(COLUMN_WIDTHS);
    expect(layout(655).widths.author).toBe(167);
    expect(layout(558).widths.author).toBe(70);
    expect(layout(557).widths.author).toBe(34);
    expect(fit(DEFAULT_COLUMNS, 522)).toEqual({ dropped: [], compact: ['author'] });
    expect(layout(500).widths.date).toBe(82);
    expect(fit(DEFAULT_COLUMNS, 480)).toEqual({ dropped: [], compact: ['author', 'date'] });
    expect(fit(DEFAULT_COLUMNS, 440)).toEqual({ dropped: ['sha'], compact: ['author'] });
    expect(fit(DEFAULT_COLUMNS, 300)).toEqual({ dropped: ['sha'], compact: ['author', 'date'] });
    expect(fit(DEFAULT_COLUMNS, 0)).toEqual({ dropped: ['sha', 'author'], compact: ['date'] });
  });

  it('gives space to the remaining columns when others are switched off', () => {
    expect(fit(toggleColumn(DEFAULT_COLUMNS, 'author'), 487)).toEqual({ dropped: [], compact: ['date'] });
    expect(fit(toggleColumn(DEFAULT_COLUMNS, 'sha'), 571)).toEqual({ dropped: [], compact: [] });
    expect(fitColumns(toggleColumn(DEFAULT_COLUMNS, 'date'), 500).widths.author).toBe(116);
  });

  it('leaves out the counts of lines and files before anything else', () => {
    const counts = toggleColumn(toggleColumn(DEFAULT_COLUMNS, 'files'), 'lines');
    // Everything fits: the message keeps its room beside 168 + 104 + 84 + 52 + 96 px of columns.
    expect(fit(counts, 804).dropped).toEqual([]);
    expect(fit(counts, 803).dropped).toEqual(['lines']);
    expect(fit(counts, 707).dropped).toEqual(['lines', 'files']);
    expect(fit(counts, 655).dropped).toEqual(['lines', 'files']);
    expect(fit(counts, 0)).toEqual({ dropped: ['lines', 'files', 'sha', 'author'], compact: ['date'] });
    // With the lines only, they go first all the same.
    expect(fit(toggleColumn(DEFAULT_COLUMNS, 'lines'), 751).dropped).toEqual(['lines']);
    expect(fit(toggleColumn(DEFAULT_COLUMNS, 'lines'), 752).dropped).toEqual([]);
  });

  it('leaves out the committer, the commit date and the signature next, before the hash', () => {
    const on = (['signature', 'committer', 'committed'] as const).reduce(toggleColumn, DEFAULT_COLUMNS);
    // 34 + 168 + 148 + 104 + 104 + 84 px of columns.
    expect(fit(on, 942)).toEqual({ dropped: [], compact: [] });
    expect(fit(on, 941).dropped).toEqual(['committer']);
    expect(fit(on, 793).dropped).toEqual(['committer', 'committed']);
    expect(fit(on, 689).dropped).toEqual(['committer', 'committed', 'signature']);
    expect(fit(on, 450).dropped).toEqual(['committer', 'committed', 'signature', 'sha']);
  });

  it('keeps the commit date where it is the only date, in its short form', () => {
    const on = toggleColumn(toggleColumn(DEFAULT_COLUMNS, 'committed'), 'date');
    expect(fit(on, 500)).toEqual({ dropped: [], compact: ['author', 'committed'] });
    expect(fit(on, 0)).toEqual({ dropped: ['sha', 'author'], compact: ['committed'] });
  });

  it('makes room for the time in absolute dates', () => {
    expect(fitColumns(DEFAULT_COLUMNS, 690, 'absolute').widths.author).toBe(168);
    expect(fitColumns(DEFAULT_COLUMNS, 689, 'absolute').widths.author).toBe(167);
    expect([...fitColumns(DEFAULT_COLUMNS, 500, 'absolute').compact]).toEqual(['author', 'date']);
  });

  it('shows the columns switched on that it has room for, in their order', () => {
    const arranged = columns(['sha', 'message', 'date', 'author'], ['date']);
    expect(visibleColumns(arranged, new Set())).toEqual(['sha', 'message', 'author']);
    expect(visibleColumns(arranged, fitColumns(arranged, 500).dropped)).toEqual(['sha', 'message', 'author']);
    expect(visibleColumns(arranged, fitColumns(arranged, 180).dropped)).toEqual(['message']);
  });
});

describe('headings', () => {
  it('say which date it is only where both show', () => {
    expect(columnHeading('date', ['message', 'date'])).toBe('Date');
    expect(columnHeading('date', ['message', 'date', 'committed'])).toBe('Author date');
    expect(columnHeading('committed', ['message', 'committed'])).toBe('Commit date');
  });
});

describe('the description after the subject', () => {
  it('is off as the columns come, and kept with them once switched on', () => {
    expect(DEFAULT_COLUMNS.description).toBeUndefined();
    const on = toggleDescription(DEFAULT_COLUMNS);
    expect(on.description).toBe(true);
    expect(isDefaultColumns(on)).toBe(false);
    expect(parseColumns(JSON.parse(JSON.stringify(on)))).toEqual(on);
    expect(toggleDescription(on)).toEqual(DEFAULT_COLUMNS);
    // Whatever else changes.
    expect(toggleColumn(on, 'author').description).toBe(true);
    expect(moveColumn(on, 'sha', 'message').description).toBe(true);
  });

  it('is off when what is stored of it is unusable', () => {
    expect(parseColumns({ ...DEFAULT_COLUMNS, description: 'yes' })).toEqual(DEFAULT_COLUMNS);
  });
});

describe('resizing', () => {
  it('stores only known, usable widths, with the same limits and snapping as a drag', () => {
    const parsed = parseColumns({
      ...DEFAULT_COLUMNS,
      widths: {
        author: 69,
        committer: 96.6,
        date: -5,
        committed: '150',
        sha: Infinity,
        files: 900,
        lines: 5,
        message: 100,
        signature: 55,
        other: 15,
      },
    });
    expect(parsed.widths).toEqual({ author: 34, committer: 97, files: 120, lines: 96 });
    expect(isDefaultColumns(parsed)).toBe(false);
    expect(resetWidths(parsed)).toEqual(DEFAULT_COLUMNS);
  });

  it('remembers choices across reordering, hiding, reload and a temporary shortage of space', () => {
    const wide = resizeColumn(DEFAULT_COLUMNS, 'author', 285);
    const chosen = resizeColumn(moveColumn(wide, 'sha', 'message'), 'date', 75);
    const stored = JSON.parse(JSON.stringify(toggleColumn(chosen, 'author')));
    const restored = toggleColumn(parseColumns(stored), 'author');
    expect(restored).toEqual(chosen);
    expect(fitColumns(restored, 360).widths.author).toBeLessThan(285);
    expect(fitColumns(restored, 1000).widths.author).toBe(285);
    expect(fitColumns(restored, 1000).widths.date).toBe(75);
    expect(resetWidths(restored)).toEqual(moveColumn(DEFAULT_COLUMNS, 'sha', 'message'));
  });

  it('a chosen avatar stays folded even in a wide graph and can make room for more columns', () => {
    const folded = resizeColumn(toggleColumn(DEFAULT_COLUMNS, 'lines'), 'author', 50);
    expect(fit(folded, 1200)).toEqual({ dropped: [], compact: ['author'] });
    expect(fit(folded, 620).dropped).toEqual([]);
    expect(fitColumns(folded, 620).widths.author).toBe(34);
  });

  it('keeps room for the message with large preferences, in any order', () => {
    const all: GraphColumns = {
      order: [...DEFAULT_COLUMNS.order].reverse(),
      hidden: [],
      widths: { author: 600, committer: 600, date: 200, committed: 200, sha: 480, files: 120, lines: 220 },
    };
    for (let width = 240; width <= 2000; width += 7) {
      const { dropped, widths } = fitColumns(all, width);
      const used = visibleColumns(all, dropped).reduce(
        (sum, id) => (id === 'message' ? sum : sum + widths[id]),
        0,
      );
      expect(width - used).toBeGreaterThanOrEqual(160);
      expect(dropped.has('date')).toBe(false);
    }
  });
});

describe('grid tracks', () => {
  it('uses the fitted widths with a flexible message wherever it was moved', () => {
    expect(gridTemplate(['message', 'author', 'date', 'sha'], COLUMN_WIDTHS)).toBe(
      'var(--lf-col-graph) minmax(0, 1fr) 168px 104px 84px',
    );
    expect(gridTemplate(['date', 'message'], usualWidths('absolute'))).toBe(
      'var(--lf-col-graph) 138px minmax(0, 1fr)',
    );
    expect(gridTemplate(['author', 'message', 'date'], fitColumns(DEFAULT_COLUMNS, 500).widths)).toBe(
      'var(--lf-col-graph) 34px minmax(0, 1fr) 82px',
    );
  });
});
