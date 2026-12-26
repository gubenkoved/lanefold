/**
 * The graph's columns after the lanes (which always come first): which of them show and in what
 * order, and which a narrow graph leaves out. The choice itself, one for every graph, is kept by
 * columnMenus.ts.
 */

import type { DateFormat } from '../../shared/models';
import { completeOrder, moveInOrder, shiftInOrder } from './columnOrder';

/** A column of the graph after the lanes. */
export type ColumnId =
  | 'message'
  | 'signature'
  | 'author'
  | 'committer'
  /** When the change was written (the author's date). */
  | 'date'
  /** When the commit was made (the committer's date). */
  | 'committed'
  | 'sha'
  | 'files'
  | 'lines';

/** Every column, in the order they come in. */
export const COLUMN_IDS: readonly ColumnId[] = [
  'message',
  'signature',
  'author',
  'committer',
  'date',
  'committed',
  'sha',
  'files',
  'lines',
];

/**
 * Columns that are off until switched on: who made the commit and when, where the author is not
 * all there is to say; what its signature is worth; and how many files and lines it changed. The
 * signature and the counts are asked of git only while they show (see signatures.ts and
 * commitStats.ts), the lines costing the most.
 */
export const OPTIONAL_COLUMNS: readonly ColumnId[] = [
  'signature',
  'committer',
  'committed',
  'files',
  'lines',
];

export type MetadataColumn = Exclude<ColumnId, 'message'>;
export type ResizableColumn = Exclude<MetadataColumn, 'signature'>;
type Preferences = Partial<Record<ResizableColumn, number>>;
export type ColumnWidths = Readonly<Record<MetadataColumn, number>>;

export interface GraphColumns {
  /** Preferred pixels, shared across graphs. Fitting one panel never changes these. */
  readonly widths?: Readonly<Preferences>;
  /** Every column, in the order shown (a column switched off keeps its place for when it is back). */
  readonly order: readonly ColumnId[];
  /** Columns switched off (never the message), in {@link COLUMN_IDS} order. */
  readonly hidden: readonly ColumnId[];
  /** The message column also shows how a commit's description starts, where its subject leaves room. */
  readonly description?: boolean;
}

export const DEFAULT_COLUMNS: GraphColumns = { order: COLUMN_IDS, hidden: OPTIONAL_COLUMNS };

/** What the column headings say (the signature's shows an icon: its column is as narrow as one). */
export const COLUMN_HEADINGS: Readonly<Record<ColumnId, string>> = {
  message: 'Commit message',
  signature: 'Signature',
  author: 'Author',
  committer: 'Committer',
  date: 'Date',
  committed: 'Commit date',
  sha: 'Commit',
  files: 'Files',
  lines: 'Lines',
};

/** What menus call the columns (out of the heading's context, "Commit" alone says too little). */
export const COLUMN_NAMES: Readonly<Record<ColumnId, string>> = {
  message: 'Commit message',
  signature: 'Signature',
  author: 'Author',
  committer: 'Committer',
  date: 'Author date',
  committed: 'Commit date',
  sha: 'Commit hash',
  files: 'Files changed',
  lines: 'Lines changed',
};

/** What a column's heading says beside the others on screen: which date it is, when both show. */
export function columnHeading(id: ColumnId, visible: readonly ColumnId[]): string {
  return id === 'date' && visible.includes('committed') ? COLUMN_NAMES.date : COLUMN_HEADINGS[id];
}

/** Widths (px) of the columns after the lanes; the message takes the room that is left. */
export const COLUMN_WIDTHS: ColumnWidths = {
  signature: 34,
  author: 168,
  committer: 148,
  date: 104,
  committed: 104,
  sha: 84,
  // One count, and two that meet in the middle, of five characters at most each ("+1.4K").
  files: 52,
  lines: 96,
};

export const AVATAR_WIDTH = 34;
export const NAME_WIDTH = 70;
export const DAY_AND_TIME_WIDTH = 138;

/** A name snaps to the avatar, never a few pixels of a letter. */
const limits: Record<ResizableColumn, readonly [number, number]> = {
  author: [AVATAR_WIDTH, 600],
  committer: [AVATAR_WIDTH, 600],
  date: [58, 200],
  committed: [58, 200],
  sha: [80, 480],
  files: [52, 120],
  lines: [96, 220],
};

export function resizable(id: ColumnId): id is ResizableColumn {
  return id !== 'message' && id !== 'signature';
}

/** Shared instructions for graph and branch headings. */
export function headingTitle(label: string, resize: boolean): string {
  const move = `${label}. Drag or press Alt+Left or Alt+Right to move. Right-click to choose columns.`;
  return resize ? `${move} Shift+Left or Shift+Right to resize.` : move;
}

/** A single key press unfolds an avatar far enough to show a name. */
export function steppedWidth(column: string, width: number, direction: -1 | 1): number {
  const next = width + direction * 16;
  return direction > 0 && (column === 'author' || column === 'committer') ? Math.max(NAME_WIDTH, next) : next;
}

export function clampWidth(id: ResizableColumn, requested: number): number {
  const [min, max] = limits[id];
  const width = Math.max(min, Math.min(max, Math.round(requested)));
  return (id === 'author' || id === 'committer') && width < NAME_WIDTH ? AVATAR_WIDTH : width;
}

export function resizeColumn(columns: GraphColumns, id: ResizableColumn, width: number): GraphColumns {
  return { ...columns, widths: { ...columns.widths, [id]: clampWidth(id, width) } };
}

export function resetWidths({ widths: _widths, ...rest }: GraphColumns): GraphColumns {
  return rest;
}

export const COMPACT_COLUMNS = ['author', 'committer', 'date', 'committed'] as const;
export type CompactColumn = (typeof COMPACT_COLUMNS)[number];

export interface ColumnFit {
  readonly dropped: ReadonlySet<ColumnId>;
  readonly compact: ReadonlySet<CompactColumn>;
  readonly widths: ColumnWidths;
}

/** The usual widths, before a user's choices and before fitting to one panel. */
export function usualWidths(dates: DateFormat = 'relative'): ColumnWidths {
  return dates === 'absolute'
    ? { ...COLUMN_WIDTHS, date: DAY_AND_TIME_WIDTH, committed: DAY_AND_TIME_WIDTH }
    : COLUMN_WIDTHS;
}

export function isColumnId(value: unknown): value is ColumnId {
  return typeof value === 'string' && (COLUMN_IDS as readonly string[]).includes(value);
}

/**
 * Columns as stored (maybe by another version, maybe garbled): what is valid of them. Columns it
 * does not name (newer ones) come after the one they usually follow, shown or not as they usually
 * are; anything unusable gives the usual columns.
 */
export function parseColumns(value: unknown): GraphColumns {
  if (!value || typeof value !== 'object') return DEFAULT_COLUMNS;
  const { order, hidden, description, widths } = value as Partial<Record<keyof GraphColumns, unknown>>;
  if (!Array.isArray(order)) return DEFAULT_COLUMNS;
  const saved: Preferences = {};
  if (widths && typeof widths === 'object') {
    for (const [id, width] of Object.entries(widths)) {
      if (isColumnId(id) && resizable(id) && typeof width === 'number' && Number.isFinite(width) && width > 0)
        saved[id] = clampWidth(id, width);
    }
  }
  const named = order.filter((id, index): id is ColumnId => isColumnId(id) && order.indexOf(id) === index);
  return {
    order: completeOrder(named, COLUMN_IDS),
    hidden: COLUMN_IDS.filter(
      (id) =>
        id !== 'message' &&
        (named.includes(id)
          ? Array.isArray(hidden) && (hidden as unknown[]).includes(id)
          : OPTIONAL_COLUMNS.includes(id)),
    ),
    ...(Object.keys(saved).length ? { widths: saved } : {}),
    ...(description === true ? { description } : {}),
  };
}

export function sameColumns(a: GraphColumns, b: GraphColumns): boolean {
  return (
    a.order.length === b.order.length &&
    a.order.every((id, index) => id === b.order[index]) &&
    a.hidden.length === b.hidden.length &&
    a.hidden.every((id, index) => id === b.hidden[index]) &&
    COLUMN_IDS.every((id) => !resizable(id) || a.widths?.[id] === b.widths?.[id]) &&
    !!a.description === !!b.description
  );
}

/** The columns are as they come. */
export function isDefaultColumns(columns: GraphColumns): boolean {
  return sameColumns(columns, DEFAULT_COLUMNS);
}

/** Switches a column on or off (the message always shows). */
export function toggleColumn(columns: GraphColumns, id: ColumnId): GraphColumns {
  if (id === 'message') return columns;
  const off = !columns.hidden.includes(id);
  return {
    ...columns,
    hidden: COLUMN_IDS.filter((other) => (other === id ? off : columns.hidden.includes(other))),
  };
}

/** Shows how commits' descriptions start after their subjects, or stops showing it. */
export function toggleDescription(columns: GraphColumns): GraphColumns {
  const { description, ...rest } = columns;
  return description ? rest : { ...rest, description: true };
}

/** Moves a column to just before another one (`before` undefined: to the end). */
export function moveColumn(columns: GraphColumns, id: ColumnId, before: ColumnId | undefined): GraphColumns {
  const order = moveInOrder(columns.order, id, before);
  return order === columns.order ? columns : { ...columns, order };
}

/**
 * Moves a column past its neighbour on screen, to the left (-1) or right (1); `visible`: the
 * columns on screen, in order. Undefined when it is the first or last column already.
 */
export function shiftColumn(
  columns: GraphColumns,
  id: ColumnId,
  direction: -1 | 1,
  visible: readonly ColumnId[],
): GraphColumns | undefined {
  const order = shiftInOrder(columns.order, id, direction, visible);
  return order && (order === columns.order ? columns : { ...columns, order });
}

/**
 * Fit the columns beside the lanes. Aim for 300px of message, less in very small panes.
 * Optional columns give way first. Keep the hash while a shorter name or date will do.
 * Fit from scratch on each resize, so temporary concessions never become preferences.
 */
export function fitColumns(columns: GraphColumns, width: number, dates?: DateFormat): ColumnFit {
  const usual = usualWidths(dates);
  const widths = { ...usual };
  const dropped = new Set<ColumnId>();
  const shown = (id: ColumnId) => !columns.hidden.includes(id) && !dropped.has(id);
  let room = Math.floor(width);
  for (const id of COLUMN_IDS) {
    if (id === 'message' || !shown(id)) continue;
    // Extra width a user asked for is allocated below, after the columns fit.
    if (resizable(id)) widths[id] = Math.min(usual[id], columns.widths?.[id] ?? usual[id]);
    room -= widths[id];
  }
  const target = Math.min(300, Math.max(160, Math.round(width * 0.63)));
  const drop = (id: MetadataColumn) => {
    if (!shown(id)) return;
    dropped.add(id);
    room += widths[id];
  };
  const give = (id: ResizableColumn, requested: number) => {
    const next = clampWidth(id, requested);
    room += widths[id] - next;
    widths[id] = next;
  };
  const date = columns.hidden.includes('date') ? 'committed' : 'date';
  for (const id of ['lines', 'files', 'committer', 'committed', 'signature'] as const) {
    if (room >= target) break;
    if (id !== date) drop(id);
  }
  for (const id of ['author', date, 'sha'] as const) {
    if (room < target && shown(id)) give(id, widths[id] + room - target);
  }
  if (room < target) drop('sha');
  if (room < target) drop('author');

  // Use spare room after a snap or a drop. A deliberate resize may borrow more of
  // the message, but never push another column off screen.
  for (const id of [date, 'author'] as const) {
    if (shown(id) && room > target)
      give(id, Math.min(usual[id], columns.widths?.[id] ?? usual[id], widths[id] + room - target));
  }
  for (const id of columns.order) {
    if (!resizable(id) || !shown(id)) continue;
    const preferred = columns.widths?.[id];
    if (preferred !== undefined && preferred > widths[id] && room > MIN_MESSAGE)
      give(id, Math.min(preferred, widths[id] + room - MIN_MESSAGE));
  }
  return columnFit(columns, dropped, widths, dates);
}

/** Also used during a drag, when only the active column and the message can change. */
export function columnFit(
  columns: GraphColumns,
  dropped: ReadonlySet<ColumnId>,
  widths: ColumnWidths,
  dates?: DateFormat,
): ColumnFit {
  const usual = usualWidths(dates);
  const compact = new Set<CompactColumn>();
  for (const id of COMPACT_COLUMNS) {
    const named = id === 'author' || id === 'committer';
    if (!columns.hidden.includes(id) && !dropped.has(id) && widths[id] < (named ? NAME_WIDTH : usual[id]))
      compact.add(id);
  }
  return { dropped, compact, widths };
}

export const MIN_MESSAGE = 180;

/** The columns on screen, in order: those switched on that the graph has room for. */
export function visibleColumns(columns: GraphColumns, dropped: ReadonlySet<ColumnId>): ColumnId[] {
  return columns.order.filter((id) => !columns.hidden.includes(id) && !dropped.has(id));
}

/** The message takes the room the other tracks leave it, wherever it was moved. */
export function gridTemplate(visible: readonly ColumnId[], widths: ColumnWidths): string {
  return [
    'var(--lf-col-graph)',
    ...visible.map((id) => (id === 'message' ? 'minmax(0, 1fr)' : `${widths[id]}px`)),
  ].join(' ');
}
