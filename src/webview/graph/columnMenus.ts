/**
 * The columns every graph shows (one choice, kept in the webview's storage like its other
 * preferences), and the menus that change them.
 */

import { create } from 'zustand';
import type { MenuEntry } from '../components/Menu';
import {
  authorWidthEntry,
  columnEntry,
  moveEntries,
  resetColumnsEntry,
  resetWidthsEntry,
  widthEntries,
} from './columnActions';
import {
  AVATAR_WIDTH,
  COLUMN_NAMES,
  resizable,
  resetWidths,
  resizeColumn,
  type ResizableColumn,
  DEFAULT_COLUMNS,
  parseColumns,
  sameColumns,
  shiftColumn,
  toggleColumn,
  toggleDescription,
  type ColumnId,
  type GraphColumns,
} from './columns';

/** Each kind of commit list remembers its layout independently. */
export function columnStore(key: string, defaults: GraphColumns, parse: (value: unknown) => GraphColumns) {
  function loadColumns(): GraphColumns {
    try {
      const stored = localStorage.getItem(key);
      return stored === null ? defaults : parse(JSON.parse(stored));
    } catch {
      return defaults;
    }
  }

  const useColumns = create<{ readonly columns: GraphColumns }>(() => ({
    columns: loadColumns(),
  }));

  function set(columns: GraphColumns): void {
    if (sameColumns(columns, useColumns.getState().columns)) return;
    useColumns.setState({ columns });
    try {
      // The usual columns are not stored: a later version's usual columns then apply.
      if (sameColumns(columns, defaults)) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(columns));
    } catch {
      // Not persisted; fine.
    }
  }

  // Another view of the same webview origin (the panel and an editor tab) changed them.
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key !== key && event.key !== null) return;
      const columns = loadColumns();
      if (!sameColumns(columns, useColumns.getState().columns)) useColumns.setState({ columns });
    });
  }

  return { useColumns, set, defaults };
}
const graph = columnStore('lanefold.graph.columns', DEFAULT_COLUMNS, parseColumns);
export const { useColumns: useGraphColumns, set: setGraphColumns } = graph;

// ---- menus -----------------------------------------------------------------------------------

/** What the columns say of themselves that their names leave open, or that cost something to show. */
const COLUMN_HINTS: Readonly<Partial<Record<ColumnId, string>>> = {
  signature: 'Whether signed commits check out; checked for the commits in view',
  committer: 'Who made the commit, where that is not its author',
  date: 'When the change was first written',
  committed: 'When the commit was made: a rebase, an amend or a cherry-pick renews it',
  files: 'Files added, changed and removed; read for the commits in view',
  lines: 'Lines added and removed; read for the commits in view',
};

/** What the message column shows besides the subject. */
export function descriptionEntry(columns: GraphColumns): MenuEntry {
  return {
    id: 'column-description',
    label: 'Description after the subject',
    checked: !!columns.description,
    stays: true,
    hint: 'How the description starts, where the subject leaves room',
    onSelect: () => setGraphColumns(toggleDescription(useGraphColumns.getState().columns)),
  };
}

/**
 * A checkable item per column, in their order: the message (always shown) with `message`, and
 * `dropped` ones (left out of a narrow graph) and `compact` ones (shortened in it) saying so. A
 * dropped one says it in its row: ticking it changes nothing in the graph.
 */
export function columnToggleEntries(
  columns: GraphColumns,
  options: {
    readonly message?: boolean;
    readonly dropped?: ReadonlySet<ColumnId>;
    readonly compact?: ReadonlySet<ColumnId>;
    readonly hint?: string;
  } = {},
  store = graph,
): MenuEntry[] {
  return columns.order
    .filter((id) => options.message || id !== 'message')
    .map((id) =>
      columnEntry(
        id,
        COLUMN_NAMES[id],
        !columns.hidden.includes(id),
        () => store.set(toggleColumn(store.useColumns.getState().columns, id)),
        {
          fixed: id === 'message' ? 'The commit message always shows' : undefined,
          dropped: options.dropped?.has(id)
            ? store === graph
              ? 'Shown when the graph is wider'
              : 'Shown when the list is wider'
            : undefined,
          avatars: (id === 'author' || id === 'committer') && columns.widths?.[id] === AVATAR_WIDTH,
          compact: options.compact?.has(id),
          hint: COLUMN_HINTS[id] ?? options.hint,
        },
      ),
    );
}

function setWidth(column: 'author' | 'committer', store = graph) {
  return (width: number) => store.set(resizeColumn(store.useColumns.getState().columns, column, width));
}

function resetGraphWidths(): void {
  setGraphColumns(resetWidths(useGraphColumns.getState().columns));
}

export function graphWidthEntries(columns: GraphColumns): MenuEntry[] {
  return [
    authorWidthEntry(columns.hidden.includes('author'), setWidth('author')),
    resetWidthsEntry(!!columns.widths, resetGraphWidths, true),
  ];
}

/**
 * The menu of the column headings: which columns show, moving `column` (the heading it was
 * opened on) left or right, and the usual columns back. `visible`: the columns on screen;
 * `dropped`: those a narrow graph leaves out; `compact`: those it shortens.
 */
export function columnMenuEntries(
  columns: GraphColumns,
  options: {
    readonly column?: ColumnId;
    readonly fit: (id: ResizableColumn) => void;
    readonly visible: readonly ColumnId[];
    readonly dropped: ReadonlySet<ColumnId>;
    readonly compact?: ReadonlySet<ColumnId>;
  },
  store = graph,
): MenuEntry[] {
  const { column, visible, dropped, compact } = options;
  const entries: MenuEntry[] = [
    ...(column && resizable(column)
      ? widthEntries(
          COLUMN_NAMES[column],
          () => options.fit(column),
          column === 'author' || column === 'committer'
            ? { column, setWidth: setWidth(column, store) }
            : undefined,
        )
      : []),
    ...(column === 'message' && store === graph
      ? [
          { kind: 'header', label: COLUMN_NAMES.message } as const,
          descriptionEntry(columns),
          { kind: 'separator' } as const,
        ]
      : []),
    { kind: 'header', label: 'Columns' },
    ...(!column && store !== graph
      ? [
          authorWidthEntry(columns.hidden.includes('author'), setWidth('author', store)),
          { kind: 'separator' as const },
        ]
      : []),
    ...columnToggleEntries(columns, { message: true, dropped, compact }, store),
  ];
  if (column) {
    entries.push(
      ...moveEntries(COLUMN_NAMES[column], visible.indexOf(column), visible.length, (direction) => {
        const next = shiftColumn(store.useColumns.getState().columns, column, direction, visible);
        if (next) store.set(next);
      }),
    );
  }
  return [
    ...entries,
    { kind: 'separator' },
    resetWidthsEntry(!!columns.widths, () => store.set(resetWidths(store.useColumns.getState().columns))),
    resetColumnsEntry(sameColumns(columns, store.defaults), () => store.set(store.defaults)),
  ];
}
