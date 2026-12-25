/**
 * The columns the lists of branches show (one choice for all of them, kept in the webview's storage
 * like its other preferences): which of them, in what order and how wide, how they fit a list, and
 * the menu that changes them.
 */

import { create } from 'zustand';
import type { MenuEntry } from '../../components/Menu';
import { completeOrder, shiftInOrder } from '../../graph/columnOrder';

export type BranchColumn =
  | 'name'
  /** Where the branch is on a remote, and what is left to push and pull. */
  | 'remote'
  | 'subject'
  | 'author'
  | 'date'
  /** What it changes since it left the branch it is compared with. */
  | 'files'
  | 'lines'
  | 'standing'
  | 'sha';

/** Every column, in the order they come in. */
export const BRANCH_COLUMNS: readonly BranchColumn[] = [
  'name',
  'remote',
  'subject',
  'author',
  'date',
  'files',
  'lines',
  'standing',
  'sha',
];

/** Off until switched on. The counts are asked of git only while they show (see branchChanges.ts). */
const OPTIONAL: readonly BranchColumn[] = ['remote', 'files', 'lines'];

/** What menus call the columns. */
export const BRANCH_COLUMN_NAMES: Readonly<Record<BranchColumn, string>> = {
  name: 'Branch',
  remote: 'Remote',
  subject: 'Latest commit',
  author: 'Author',
  date: 'Date',
  files: 'Files changed',
  lines: 'Lines changed',
  standing: 'Ahead and behind',
  sha: 'Commit hash',
};

/** What they say of themselves that their names leave open. */
const HINTS: Readonly<Partial<Record<BranchColumn, string>>> = {
  remote: 'Where it is on a remote, and what is left to push and pull',
  files: 'Files it changes since it left the branch compared with; read for the rows in view',
  lines: 'Lines it adds and removes since then; read for the rows in view',
};

export interface BranchColumns {
  /** Every column, in the order shown (one switched off keeps its place for when it is back). */
  readonly order: readonly BranchColumn[];
  /** Those switched off (never the name). */
  readonly hidden: readonly BranchColumn[];
  /** The widths (px) given to columns; the others have their usual ones. */
  readonly widths: Readonly<Partial<Record<BranchColumn, number>>>;
}

export const DEFAULT_COLUMNS: BranchColumns = { order: BRANCH_COLUMNS, hidden: OPTIONAL, widths: {} };

// ---- widths ----------------------------------------------------------------------------------

/** Before the first column (px): the rows' own padding, the same as in the stylesheet. */
export const ROW_PADDING = 6;

/** What a column is as wide as until it is given a width; the name's follows the list's. */
const USUAL: Readonly<Record<Exclude<BranchColumn, 'name' | 'subject'>, number>> = {
  remote: 128,
  author: 168,
  date: 104,
  files: 58,
  lines: 100,
  // “Vs. origin/main”, with the arrow of the sort, in a wide font too.
  standing: 160,
  sha: 84,
};
const NAME_SHARE = 0.37;

/** No column is dragged narrower than this. */
const LEAST: Readonly<Record<BranchColumn, number>> = {
  name: 110,
  remote: 64,
  subject: 120,
  author: 34,
  date: 64,
  files: 48,
  lines: 96,
  standing: 96,
  sha: 64,
};
const WIDEST = 2000;
/** What the column with the rest of the room keeps of it: others go, or stop growing, before that. */
const ROOM = { subject: LEAST.subject, name: 170 } as const;

/** An author narrower than this is shown by their avatar alone. */
const AUTHOR_NAMED = 70;

/** Up to these widths (px) a list has avatars for authors, little beside the names, and no standing. */
const TIGHT = 760;
const NARROW = 560;
const NARROWEST = 330;

/** How the columns fit a list. */
export interface BranchFit {
  /** The columns on screen, in order. */
  readonly shown: readonly BranchColumn[];
  /** The one that has the room the others leave: the latest commit, or the name without it. */
  readonly rest: 'subject' | 'name';
  /** The width of each one shown. */
  readonly widths: Readonly<Partial<Record<BranchColumn, number>>>;
  /** Authors are shown by their avatars alone. */
  readonly avatars: boolean;
  /** The list says how wide the author's column is: it cannot be resized. */
  readonly tight: boolean;
}

/**
 * How the columns fit a list `width` px wide. They keep their widths, and one of them has the room
 * that is left. When that is too little, the hash goes first; a name that was given no width gives
 * way; then the columns switched on go; and last the widths given are cut, for as long as the list
 * is that narrow.
 */
export function fitBranchColumns(columns: BranchColumns, width: number): BranchFit {
  const tight = width <= TIGHT;
  let shown = columns.order.filter(
    (column) =>
      !columns.hidden.includes(column) &&
      !(width <= NARROW && (column === 'subject' || column === 'author' || column === 'sha')) &&
      !(width <= NARROWEST && column === 'standing'),
  );
  const rest = shown.includes('subject') ? 'subject' : 'name';
  const widths: Partial<Record<BranchColumn, number>> = {};
  for (const column of shown) {
    if (column === rest) continue;
    if (column === 'author' && tight) widths.author = LEAST.author;
    else if (column === 'name') widths.name = columns.widths.name ?? Math.round(width * NAME_SHARE);
    else if (column !== 'subject') widths[column] = columns.widths[column] ?? USUAL[column];
  }
  const room = () => width - ROW_PADDING - Object.values(widths).reduce((sum, one) => sum + one, 0);
  const missing = () => Math.max(0, LEAST[rest] - room());
  const drop = (column: BranchColumn) => {
    if (room() >= ROOM[rest]) return;
    shown = shown.filter((other) => other !== column);
    delete widths[column];
  };
  const give = (column: BranchColumn, least: number) => {
    const now = widths[column];
    if (now !== undefined && now > least) widths[column] = Math.max(least, now - missing());
  };
  drop('sha');
  if (columns.widths.name === undefined) give('name', 220);
  for (const column of ['lines', 'files', 'remote'] as const) drop(column);
  give('name', 140);
  for (const column of ['standing', 'date', 'author'] as const) give(column, USUAL[column]);
  give('standing', 128);
  give('date', 84);
  widths[rest] = Math.max(0, room());
  return { shown, rest, widths, tight, avatars: (widths.author ?? 0) < AUTHOR_NAMED };
}

/** The CSS grid tracks of the columns on screen (`natural`: one to be as wide as what it holds). */
export function branchGrid({ shown, rest, widths }: BranchFit, natural?: BranchColumn): string {
  return shown
    .map((column) =>
      column === natural
        ? 'max-content'
        : column === rest && !natural
          ? 'minmax(0, 1fr)'
          : `${widths[column]}px`,
    )
    .join(' ');
}

/** Where each column on screen starts, from the list's left (px). */
export function columnStarts({ shown, widths }: BranchFit): Readonly<Partial<Record<BranchColumn, number>>> {
  const starts: Partial<Record<BranchColumn, number>> = {};
  let x = ROW_PADDING;
  for (const column of shown) {
    starts[column] = x;
    x += widths[column]!;
  }
  return starts;
}

/** Whether a column can be given a width as the list is now. */
export const canResize = (fit: BranchFit, column: BranchColumn) =>
  fit.shown.includes(column) && column !== fit.rest && !(fit.tight && column === 'author');

/**
 * The column that dragging the edge after `column` resizes, and which way it grows as the edge goes
 * right: the one before the edge, or past the column that has the rest of the room the one after it.
 */
export function edgeAfter(
  fit: BranchFit,
  column: BranchColumn,
): { readonly column: BranchColumn; readonly sign: 1 | -1 } | undefined {
  const index = fit.shown.indexOf(column);
  const next = fit.shown[index + 1];
  if (index < 0 || !next) return undefined;
  const edge =
    index < fit.shown.indexOf(fit.rest)
      ? ({ column, sign: 1 } as const)
      : ({ column: next, sign: -1 } as const);
  return canResize(fit, edge.column) ? edge : undefined;
}

/** The width a column gets when it is asked to be `to` px wide: the others keep theirs. */
export function widthWithin(fit: BranchFit, column: BranchColumn, to: number): number {
  const spare = Math.max(0, Math.floor(fit.widths[fit.rest]! - ROOM[fit.rest]));
  return Math.round(Math.max(LEAST[column], Math.min(fit.widths[column]! + spare, to)));
}

// ---- the choice ------------------------------------------------------------------------------

const STORAGE_KEY = 'lanefold.branches.columns';
/** What 1.7.0 kept: the names of the columns switched off. */
const HIDDEN_KEY = 'lanefold.branches.hiddenColumns';

const isColumn = (value: unknown): value is BranchColumn =>
  (BRANCH_COLUMNS as readonly unknown[]).includes(value);

/**
 * Columns as stored (maybe by another version, maybe garbled): what is valid of them. Columns it
 * does not name (newer ones) come after the one they usually follow, shown or not as they usually are.
 */
export function parseBranchColumns(value: unknown): BranchColumns {
  if (!value || typeof value !== 'object') return DEFAULT_COLUMNS;
  const { order, hidden, widths } = value as Partial<Record<keyof BranchColumns, unknown>>;
  if (!Array.isArray(order)) return DEFAULT_COLUMNS;
  const named = order.filter((id, index): id is BranchColumn => isColumn(id) && order.indexOf(id) === index);
  const given = widths && typeof widths === 'object' ? (widths as Record<string, unknown>) : {};
  return {
    order: completeOrder(named, BRANCH_COLUMNS),
    hidden: BRANCH_COLUMNS.filter(
      (id) =>
        id !== 'name' &&
        (named.includes(id) ? Array.isArray(hidden) && hidden.includes(id) : OPTIONAL.includes(id)),
    ),
    widths: Object.fromEntries(
      BRANCH_COLUMNS.flatMap((id) => {
        const width = given[id];
        return id !== 'subject' && typeof width === 'number' && Number.isFinite(width)
          ? [[id, Math.round(Math.max(LEAST[id], Math.min(WIDEST, width)))]]
          : [];
      }),
    ),
  };
}

/** The columns as 1.7.0 kept them: it only knew which ones not to show. */
export function parseHidden(stored: string): BranchColumns {
  const names = stored.split(' ');
  return {
    ...DEFAULT_COLUMNS,
    hidden: BRANCH_COLUMNS.filter((id) => id !== 'name' && (OPTIONAL.includes(id) || names.includes(id))),
  };
}

/** As text: columns alike have the same. */
const stored = ({ order, hidden, widths }: BranchColumns) =>
  JSON.stringify({
    order,
    hidden,
    widths: Object.fromEntries(BRANCH_COLUMNS.flatMap((id) => (widths[id] ? [[id, widths[id]]] : []))),
  });
export const isDefaultColumns = (columns: BranchColumns) => stored(columns) === stored(DEFAULT_COLUMNS);

function load(): BranchColumns {
  try {
    const text = localStorage.getItem(STORAGE_KEY);
    if (text !== null) return parseBranchColumns(JSON.parse(text));
    const before = localStorage.getItem(HIDDEN_KEY);
    return before === null ? DEFAULT_COLUMNS : parseHidden(before);
  } catch {
    return DEFAULT_COLUMNS;
  }
}

/** The columns every list of branches shows. */
export const useBranchColumns = create<{ readonly columns: BranchColumns }>(() => ({ columns: load() }));

/** Shows these columns from now on, and remembers them. */
export function setBranchColumns(columns: BranchColumns): void {
  useBranchColumns.setState({ columns });
  try {
    localStorage.removeItem(HIDDEN_KEY);
    // The usual columns are not stored: a later version's usual columns then apply.
    if (isDefaultColumns(columns)) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, stored(columns));
  } catch {
    // Not persisted; fine.
  }
}

/** Gives a column a width (px). */
export function setColumnWidth(column: BranchColumn, width: number): void {
  const { columns } = useBranchColumns.getState();
  if (columns.widths[column] !== width)
    setBranchColumns({ ...columns, widths: { ...columns.widths, [column]: width } });
}

/** Moves a column past its neighbour on screen; false when there is none on that side. */
export function shiftBranchColumn(
  column: BranchColumn,
  direction: -1 | 1,
  shown: readonly BranchColumn[],
): boolean {
  const { columns } = useBranchColumns.getState();
  const order = shiftInOrder(columns.order, column, direction, shown);
  if (order) setBranchColumns({ ...columns, order });
  return !!order;
}

function toggle(column: BranchColumn): void {
  const { columns } = useBranchColumns.getState();
  setBranchColumns({
    ...columns,
    hidden: BRANCH_COLUMNS.filter((one) => columns.hidden.includes(one) !== (one === column)),
  });
}

// Another view of the same webview origin (the panel and an editor tab) changed them.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY || event.key === null) useBranchColumns.setState({ columns: load() });
  });
}

// ---- menus -----------------------------------------------------------------------------------

/** A checkable item per column but the name, for a list the columns fit as `shown`. */
function branchColumnEntries(shown: readonly BranchColumn[]): MenuEntry[] {
  const { columns } = useBranchColumns.getState();
  return columns.order
    .filter((column) => column !== 'name')
    .map((column): MenuEntry => {
      const on = !columns.hidden.includes(column);
      return {
        id: `column-${column}`,
        label: BRANCH_COLUMN_NAMES[column],
        checked: on,
        stays: true,
        hint: on && !shown.includes(column) ? 'Shown when the list is wider' : HINTS[column],
        onSelect: () => toggle(column),
      };
    });
}

/** A menu's entry that opens the columns, for a list they fit as `shown`. */
export function branchColumnsMenu(shown: readonly BranchColumn[]): MenuEntry {
  const { columns } = useBranchColumns.getState();
  // (The name always shows: it is not one to count.)
  const on = columns.order.filter((column) => column !== 'name' && !columns.hidden.includes(column)).length;
  return {
    kind: 'submenu',
    id: 'columns',
    label: 'Columns',
    value: `${on} on`,
    hint: 'The same for every repository',
    entries: [...branchColumnEntries(shown), { kind: 'separator' }, resetColumnsEntry()],
  };
}

/** The usual columns back. */
function resetColumnsEntry(): MenuEntry {
  return {
    id: 'column-reset',
    label: 'Reset columns',
    icon: 'discard',
    disabled: isDefaultColumns(useBranchColumns.getState().columns),
    reason: 'The columns are as they come',
    hint: 'The usual columns, in the usual order and widths',
    onSelect: () => setBranchColumns(DEFAULT_COLUMNS),
  };
}

/** The menu of a heading: which columns show, and what can be done with this one. */
export function headingMenuEntries(
  fit: BranchFit,
  column: BranchColumn | undefined,
  onFit: (column: BranchColumn) => void,
): MenuEntry[] {
  const entries: MenuEntry[] = [{ kind: 'header', label: 'Columns' }, ...branchColumnEntries(fit.shown)];
  if (column) {
    const name = BRANCH_COLUMN_NAMES[column];
    const index = fit.shown.indexOf(column);
    entries.push(
      { kind: 'separator' },
      {
        id: 'column-left',
        label: `Move ${name} left`,
        icon: 'arrow-left',
        shortcut: { arrow: 'left', alt: true },
        disabled: index <= 0,
        reason: 'It is the first column',
        onSelect: () => shiftBranchColumn(column, -1, fit.shown),
      },
      {
        id: 'column-right',
        label: `Move ${name} right`,
        icon: 'arrow-right',
        shortcut: { arrow: 'right', alt: true },
        disabled: index < 0 || index >= fit.shown.length - 1,
        reason: 'It is the last column',
        onSelect: () => shiftBranchColumn(column, 1, fit.shown),
      },
      {
        id: 'column-fit',
        label: `Fit ${name} to its text`,
        icon: 'arrow-both',
        disabled: !canResize(fit, column),
        reason:
          column === fit.rest ? 'It has the room the other columns leave' : 'The list is too narrow for it',
        hint: 'As wide as the rows in view need; also a double-click on its edge',
        onSelect: () => onFit(column),
      },
    );
  }
  return [...entries, { kind: 'separator' }, resetColumnsEntry()];
}
