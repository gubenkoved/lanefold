/**
 * The columns every graph shows (one choice, kept in the webview's storage like its other
 * preferences), and the menus that change them.
 */

import { create } from 'zustand';
import type { MenuEntry } from '../components/Menu';
import {
  AVATAR_WIDTH,
  COLUMN_NAMES,
  COLUMN_WIDTHS,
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
    .map((id): MenuEntry => {
      const shown = !columns.hidden.includes(id);
      return {
        id: `column-${id}`,
        label: COLUMN_NAMES[id],
        checked: shown,
        stays: true,
        disabled: id === 'message',
        reason: 'The commit message always shows',
        value: shown && options.dropped?.has(id) ? 'No room' : undefined,
        hint:
          shown && options.dropped?.has(id)
            ? 'Shown when the graph is wider'
            : shown && (id === 'author' || id === 'committer') && columns.widths?.[id] === AVATAR_WIDTH
              ? 'Avatar only. Drag the edge of the heading to show names'
              : shown && options.compact?.has(id)
                ? 'Shortened to fit the column'
                : (COLUMN_HINTS[id] ?? options.hint),
        onSelect: () => setGraphColumns(toggleColumn(useGraphColumns.getState().columns, id)),
      };
    });
}

function nameWidths(column: 'author' | 'committer', stays = false): MenuEntry[] {
  return [
    { label: 'Avatar only', width: AVATAR_WIDTH },
    { label: 'Compact names', width: 108 },
    { label: 'Standard width', width: COLUMN_WIDTHS[column] },
  ].map(({ label, width }) => ({
    id: `width-${column}-${width}`,
    stays,
    label,
    value: `${width} px`,
    onSelect: () => setGraphColumns(resizeColumn(useGraphColumns.getState().columns, column, width)),
  }));
}

export function resetWidthsEntry(columns: GraphColumns, stays = false): MenuEntry {
  return {
    id: 'column-reset-widths',
    stays,
    label: 'Reset widths',
    disabled: !columns.widths,
    reason: 'No widths have been set',
    hint: 'Keep the columns you chose and their order',
    onSelect: () => setGraphColumns(resetWidths(useGraphColumns.getState().columns)),
  };
}

export function authorWidthEntry(columns: GraphColumns): MenuEntry {
  return {
    kind: 'submenu',
    id: 'author-width',
    label: 'Author width',
    disabled: columns.hidden.includes('author'),
    reason: 'Switch on Author first',
    entries: nameWidths('author', true),
  };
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
      ? [
          { kind: 'header', label: COLUMN_NAMES[column] } as const,
          ...(column === 'author' || column === 'committer' ? nameWidths(column) : []),
          {
            id: 'column-fit',
            label: 'Fit to text',
            hint: 'Double-click the edge of the column',
            onSelect: () => options.fit(column),
          },
          { kind: 'separator' } as const,
        ]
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
    const index = visible.indexOf(column);
    const shift = (direction: -1 | 1) => () => {
      const next = shiftColumn(useGraphColumns.getState().columns, column, direction, visible);
      if (next) setGraphColumns(next);
    };
    entries.push(
      { kind: 'separator' },
      {
        id: 'column-left',
        label: `Move ${COLUMN_NAMES[column]} left`,
        icon: 'arrow-left',
        shortcut: { arrow: 'left', alt: true },
        disabled: index <= 0,
        reason: 'It is the first column',
        onSelect: shift(-1),
      },
      {
        id: 'column-right',
        label: `Move ${COLUMN_NAMES[column]} right`,
        icon: 'arrow-right',
        shortcut: { arrow: 'right', alt: true },
        disabled: index < 0 || index >= visible.length - 1,
        reason: 'It is the last column',
        onSelect: shift(1),
      },
    );
  }
  entries.push({ kind: 'separator' }, resetWidthsEntry(columns), {
    id: 'column-reset',
    label: 'Reset columns',
    disabled: isDefaultColumns(columns),
    reason: 'The columns are as they come',
    hint: 'The usual columns, in the usual order',
    onSelect: () => setGraphColumns(DEFAULT_COLUMNS),
  });
  return entries;
}
