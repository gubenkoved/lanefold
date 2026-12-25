import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COLUMNS,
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
  it('leaves out the hash, then shortens the author and the date, then leaves out the author', () => {
    const none = { dropped: [], compact: [] };
    // The message keeps 300px beside 168 + 104 + 84 px of columns.
    expect(fit(DEFAULT_COLUMNS, 1200)).toEqual(none);
    expect(fit(DEFAULT_COLUMNS, 656)).toEqual(none);
    expect(fit(DEFAULT_COLUMNS, 655)).toEqual({ dropped: ['sha'], compact: [] });
    expect(fit(DEFAULT_COLUMNS, 572)).toEqual({ dropped: ['sha'], compact: [] });
    // The author as its avatar alone (34px).
    expect(fit(DEFAULT_COLUMNS, 571)).toEqual({ dropped: ['sha'], compact: ['author'] });
    expect(fit(DEFAULT_COLUMNS, 438)).toEqual({ dropped: ['sha'], compact: ['author'] });
    // The date in its short form (80px).
    expect(fit(DEFAULT_COLUMNS, 437)).toEqual({ dropped: ['sha'], compact: ['author', 'date'] });
    expect(fit(DEFAULT_COLUMNS, 414)).toEqual({ dropped: ['sha'], compact: ['author', 'date'] });
    expect(fit(DEFAULT_COLUMNS, 413)).toEqual({ dropped: ['sha', 'author'], compact: ['date'] });
    // The date stays, however narrow.
    expect(fit(DEFAULT_COLUMNS, 0)).toEqual({ dropped: ['sha', 'author'], compact: ['date'] });
  });

  it('has room for more when columns are switched off', () => {
    // Without the author, the hash fits where it otherwise would not.
    expect(fit(toggleColumn(DEFAULT_COLUMNS, 'author'), 488)).toEqual({ dropped: [], compact: [] });
    expect(fit(toggleColumn(DEFAULT_COLUMNS, 'author'), 487)).toEqual({ dropped: ['sha'], compact: [] });
    expect(fit(toggleColumn(DEFAULT_COLUMNS, 'author'), 403)).toEqual({
      dropped: ['sha'],
      compact: ['date'],
    });
    expect(fit(toggleColumn(DEFAULT_COLUMNS, 'sha'), 572)).toEqual({ dropped: [], compact: [] });
    expect(fit(toggleColumn(DEFAULT_COLUMNS, 'sha'), 571)).toEqual({ dropped: [], compact: ['author'] });
  });

  it('leaves out the counts of lines and files before anything else', () => {
    const counts = toggleColumn(toggleColumn(DEFAULT_COLUMNS, 'files'), 'lines');
    // Everything fits: the message keeps its room beside 168 + 104 + 84 + 52 + 96 px of columns.
    expect(fit(counts, 804).dropped).toEqual([]);
    expect(fit(counts, 803).dropped).toEqual(['lines']);
    expect(fit(counts, 707).dropped).toEqual(['lines', 'files']);
    expect(fit(counts, 655).dropped).toEqual(['lines', 'files', 'sha']);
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
    expect(fit(on, 655).dropped).toEqual(['committer', 'committed', 'signature', 'sha']);
  });

  it('keeps the commit date where it is the only date, in its short form', () => {
    const on = toggleColumn(toggleColumn(DEFAULT_COLUMNS, 'committed'), 'date');
    expect(fit(on, 655)).toEqual({ dropped: ['sha'], compact: [] });
    expect(fit(on, 0)).toEqual({ dropped: ['sha', 'author'], compact: ['committed'] });
  });

  it('has less room for the others where dates say the time', () => {
    // 168 + 138 + 84 px of columns, 34 px more than with relative dates.
    expect([...fitColumns(DEFAULT_COLUMNS, 690, 'absolute').dropped]).toEqual([]);
    expect([...fitColumns(DEFAULT_COLUMNS, 689, 'absolute').dropped]).toEqual(['sha']);
    // In its short form a date is as wide as ever.
    expect([...fitColumns(DEFAULT_COLUMNS, 414, 'absolute').compact]).toEqual(['author', 'date']);
    expect([...fitColumns(DEFAULT_COLUMNS, 414, 'absolute').dropped]).toEqual(['sha']);
  });

  it('shows the columns switched on that it has room for, in their order', () => {
    const arranged = columns(['sha', 'message', 'date', 'author'], ['date']);
    expect(visibleColumns(arranged, new Set())).toEqual(['sha', 'message', 'author']);
    expect(visibleColumns(arranged, fitColumns(arranged, 500).dropped)).toEqual(['message', 'author']);
    expect(visibleColumns(arranged, fitColumns(arranged, 300).dropped)).toEqual(['message']);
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

describe('grid tracks', () => {
  it('are the lanes, then each column on screen', () => {
    expect(gridTemplate(['message', 'author', 'date', 'sha'])).toBe(
      'var(--lf-col-graph) minmax(0, 1fr) 168px 104px 84px',
    );
    expect(gridTemplate(['date', 'message'])).toBe('var(--lf-col-graph) 104px minmax(0, 1fr)');
    expect(gridTemplate(['message', 'files', 'lines'])).toBe('var(--lf-col-graph) minmax(0, 1fr) 52px 96px');
  });

  it('are wider for dates with their time, but not in short', () => {
    expect(gridTemplate(['message', 'date', 'committed'], undefined, 'absolute')).toBe(
      'var(--lf-col-graph) minmax(0, 1fr) 138px 138px',
    );
    expect(gridTemplate(['message', 'date'], new Set(['date'] as const), 'absolute')).toBe(
      'var(--lf-col-graph) minmax(0, 1fr) 80px',
    );
  });

  it('are narrower for the columns in their short form', () => {
    expect(gridTemplate(['message', 'author', 'date'], new Set(['author', 'date'] as const))).toBe(
      'var(--lf-col-graph) minmax(0, 1fr) 34px 80px',
    );
    expect(gridTemplate(['message', 'author', 'date'], new Set(['date'] as const))).toBe(
      'var(--lf-col-graph) minmax(0, 1fr) 168px 80px',
    );
  });
});
