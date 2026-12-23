/**
 * The graph's columns after the lanes (which always come first): which of them show and in what
 * order, and which a narrow graph leaves out. The choice itself, one for every graph, is kept by
 * columnMenus.ts.
 */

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

export interface GraphColumns {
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
export const COLUMN_WIDTHS: Readonly<Record<Exclude<ColumnId, 'message'>, number>> = {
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

/** The columns that have a short form, and its width (px): the author's avatar alone, a short date. */
export const COMPACT_WIDTHS = { author: 34, date: 80, committed: 80 } as const;

/** A column that can be shown in a short form. */
export type CompactColumn = keyof typeof COMPACT_WIDTHS;

export const COMPACT_COLUMNS = Object.keys(COMPACT_WIDTHS) as readonly CompactColumn[];

function isCompactColumn(id: ColumnId): id is CompactColumn {
  return (COMPACT_COLUMNS as readonly ColumnId[]).includes(id);
}

/** Room (px) the message keeps beside the lanes: columns give way in a graph with less. */
const MESSAGE_ROOM = 300;

/**
 * How a narrow graph makes room for the message, step by step: the counts of lines and files go
 * first, then the committer, the commit date, the signature and the hash; then the author shows as
 * its avatar alone and the date in its short form; then the author goes. One date stays, however
 * narrow: the commit's own when the author's is off.
 */
const STEPS: readonly (readonly ['drop' | 'compact', ColumnId])[] = [
  ['drop', 'lines'],
  ['drop', 'files'],
  ['drop', 'committer'],
  ['drop', 'committed'],
  ['drop', 'signature'],
  ['drop', 'sha'],
  ['compact', 'author'],
  ['compact', 'date'],
  ['compact', 'committed'],
  ['drop', 'author'],
];

/** How the columns fit a graph: those left out for want of room, and those in their short form. */
export interface ColumnFit {
  readonly dropped: ReadonlySet<ColumnId>;
  readonly compact: ReadonlySet<CompactColumn>;
}

/** Width (px) of a column after the lanes, in its short form or not. */
export function columnWidth(id: Exclude<ColumnId, 'message'>, compact?: ReadonlySet<CompactColumn>): number {
  return isCompactColumn(id) && compact?.has(id) ? COMPACT_WIDTHS[id] : COLUMN_WIDTHS[id];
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
  const { order, hidden, description } = value as Partial<Record<keyof GraphColumns, unknown>>;
  if (!Array.isArray(order)) return DEFAULT_COLUMNS;
  const named = order.filter((id, index): id is ColumnId => isColumnId(id) && order.indexOf(id) === index);
  const all = [...named];
  COLUMN_IDS.forEach((id, index) => {
    if (!all.includes(id)) all.splice(index === 0 ? 0 : all.indexOf(COLUMN_IDS[index - 1]!) + 1, 0, id);
  });
  return {
    order: all,
    hidden: COLUMN_IDS.filter(
      (id) =>
        id !== 'message' &&
        (named.includes(id)
          ? Array.isArray(hidden) && (hidden as unknown[]).includes(id)
          : OPTIONAL_COLUMNS.includes(id)),
    ),
    ...(description === true ? { description } : {}),
  };
}

export function sameColumns(a: GraphColumns, b: GraphColumns): boolean {
  return (
    a.order.length === b.order.length &&
    a.order.every((id, index) => id === b.order[index]) &&
    a.hidden.length === b.hidden.length &&
    a.hidden.every((id, index) => id === b.hidden[index]) &&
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
  if (id === before) return columns;
  const rest = columns.order.filter((other) => other !== id);
  const at = before === undefined ? rest.length : rest.indexOf(before);
  if (at < 0) return columns;
  const order = [...rest.slice(0, at), id, ...rest.slice(at)];
  return order.every((other, index) => other === columns.order[index]) ? columns : { ...columns, order };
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
  const index = visible.indexOf(id);
  const neighbour = index < 0 ? undefined : visible[index + direction];
  if (!neighbour) return undefined;
  if (direction < 0) return moveColumn(columns, id, neighbour);
  // To the right: before whatever follows the neighbour (columns switched off keep their places).
  const rest = columns.order.filter((other) => other !== id);
  return moveColumn(columns, id, rest[rest.indexOf(neighbour) + 1]);
}

/**
 * How the columns fit beside the lanes in `width` px (the graph's width less its lanes'), so that
 * the message keeps about 300px: see {@link STEPS}.
 */
export function fitColumns(columns: GraphColumns, width: number): ColumnFit {
  const dropped = new Set<ColumnId>();
  const compact = new Set<CompactColumn>();
  const taken = () =>
    COLUMN_IDS.reduce(
      (sum, id) =>
        id === 'message' || columns.hidden.includes(id) || dropped.has(id)
          ? sum
          : sum + columnWidth(id, compact),
      0,
    );
  for (const [step, id] of STEPS) {
    if (width >= taken() + MESSAGE_ROOM) break;
    if (columns.hidden.includes(id) || dropped.has(id)) continue;
    // The only date on screen stays.
    if (step === 'drop' && id === 'committed' && columns.hidden.includes('date')) continue;
    if (step === 'drop') {
      dropped.add(id);
      if (isCompactColumn(id)) compact.delete(id);
    } else if (isCompactColumn(id)) compact.add(id);
  }
  return { dropped, compact };
}

/** The columns on screen, in order: those switched on that the graph has room for. */
export function visibleColumns(columns: GraphColumns, dropped: ReadonlySet<ColumnId>): ColumnId[] {
  return columns.order.filter((id) => !columns.hidden.includes(id) && !dropped.has(id));
}

/** The CSS grid tracks of the lanes and the columns on screen (`compact`: those in their short form). */
export function gridTemplate(visible: readonly ColumnId[], compact?: ReadonlySet<CompactColumn>): string {
  return [
    'var(--lf-col-graph)',
    ...visible.map((id) => (id === 'message' ? 'minmax(0, 1fr)' : `${columnWidth(id, compact)}px`)),
  ].join(' ');
}
