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
  isDefaultColumns,
  parseColumns,
  sameColumns,
  shiftColumn,
  toggleColumn,
  toggleDescription,
  type ColumnId,
  type GraphColumns,
} from './columns';

const STORAGE_KEY = 'lanefold.graph.columns';

function loadColumns(): GraphColumns {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === null ? DEFAULT_COLUMNS : parseColumns(JSON.parse(stored));
  } catch {
    return DEFAULT_COLUMNS;
  }
}

/** The columns every graph shows. */
export const useGraphColumns = create<{ readonly columns: GraphColumns }>(() => ({
  columns: loadColumns(),
}));

/** Shows these columns in every graph from now on, and remembers them. */
export function setGraphColumns(columns: GraphColumns): void {
  if (sameColumns(columns, useGraphColumns.getState().columns)) return;
  useGraphColumns.setState({ columns });
  try {
    // The usual columns are not stored: a later version's usual columns then apply.
    if (isDefaultColumns(columns)) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(columns));
  } catch {
    // Not persisted; fine.
  }
}

// Another view of the same webview origin (the panel and an editor tab) changed them.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    const columns = loadColumns();
    if (!sameColumns(columns, useGraphColumns.getState().columns)) useGraphColumns.setState({ columns });
  });
}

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
): MenuEntry[] {
  return columns.order
    .filter((id) => options.message || id !== 'message')
    .map((id) =>
      columnEntry(
        id,
        COLUMN_NAMES[id],
        !columns.hidden.includes(id),
        () => setGraphColumns(toggleColumn(useGraphColumns.getState().columns, id)),
        {
          fixed: id === 'message' ? 'The commit message always shows' : undefined,
          dropped: options.dropped?.has(id) ? 'Shown when the graph is wider' : undefined,
          avatars: (id === 'author' || id === 'committer') && columns.widths?.[id] === AVATAR_WIDTH,
          compact: options.compact?.has(id),
          hint: COLUMN_HINTS[id] ?? options.hint,
        },
      ),
    );
}

function setWidth(column: 'author' | 'committer') {
  return (width: number) => setGraphColumns(resizeColumn(useGraphColumns.getState().columns, column, width));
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
): MenuEntry[] {
  const { column, visible, dropped, compact } = options;
  const entries: MenuEntry[] = [
    ...(column && resizable(column)
      ? widthEntries(
          COLUMN_NAMES[column],
          () => options.fit(column),
          column === 'author' || column === 'committer' ? { column, setWidth: setWidth(column) } : undefined,
        )
      : []),
    ...(column === 'message'
      ? [
          { kind: 'header', label: COLUMN_NAMES.message } as const,
          descriptionEntry(columns),
          { kind: 'separator' } as const,
        ]
      : []),
    { kind: 'header', label: 'Columns' },
    ...columnToggleEntries(columns, { message: true, dropped, compact }),
  ];
  if (column) {
    entries.push(
      ...moveEntries(COLUMN_NAMES[column], visible.indexOf(column), visible.length, (direction) => {
        const next = shiftColumn(useGraphColumns.getState().columns, column, direction, visible);
        if (next) setGraphColumns(next);
      }),
    );
  }
  return [
    ...entries,
    { kind: 'separator' },
    resetWidthsEntry(!!columns.widths, resetGraphWidths),
    resetColumnsEntry(isDefaultColumns(columns), () => setGraphColumns(DEFAULT_COLUMNS)),
  ];
}
