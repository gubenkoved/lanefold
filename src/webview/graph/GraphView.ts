import type { AnimationLevel, CommitStats, DateFormat, Density, RefInfo } from '../../shared/models';
import { around, pieces, type Span } from '../../shared/searchMatch';
import { describeSignature, type SignatureStatus, type SignatureTone } from '../../shared/signature';
import { tagMark } from '../../shared/tagMarks';
import {
  COLUMN_HEADINGS,
  COLUMN_IDS,
  columnHeading,
  COLUMN_NAMES,
  COLUMN_WIDTHS,
  DAY_AND_TIME_WIDTH,
  MIN_MESSAGE,
  NAME_WIDTH,
  clampWidth,
  columnFit,
  resizable,
  resizeColumn,
  type ColumnWidths,
  type ResizableColumn,
  COMPACT_COLUMNS,
  fitColumns,
  gridTemplate,
  isColumnId,
  moveColumn,
  shiftColumn,
  visibleColumns,
  type ColumnFit,
  type ColumnId,
  type CompactColumn,
  type GraphColumns,
} from './columns';
import {
  absoluteTime,
  branchTooltip,
  committedByOther,
  compactCount,
  cutEnd,
  cutName,
  dayAndTime,
  detailedDate,
  filesChangedText,
  initials,
  linesBarWidth,
  linesChangedText,
  minimalDate,
  relativeTime,
  shortDate,
  shortSha,
  shortTime,
  stringHash,
} from './format';
import { followPointer } from '../components/followPointer';
import type { MenuAnchor, MenuPoint } from '../components/Menu';
import type { StatsWant } from './commitStats';
import type { LogModel, RowSource } from './logModel';
import { recentRenames } from './renames';
import { paintGraph, RowFlag } from './painter';
import { avatarColor, drawnColor, pillFill, type Palette } from './palette';
import { laneColors, repoColor } from './repoColors';
import { rowQuotes, type FoundCommits, type RowQuote, type SearchMarks } from './searchMarks';
import styles from './GraphView.module.css';
import { mark } from '../perf';

export interface GraphViewCallbacks {
  /** Selection changed (SHAs in row order) and the focused commit. */
  onSelectionChange(shas: readonly string[], focused: string | undefined): void;
  onContextMenu(row: number, at: MenuPoint): void;
  /** Double click / Enter on a row. */
  onOpen(row: number): void;
  /**
   * Pointer rests on a commit (its message or the graph), at `point`; undefined: the card shown for
   * the hover goes.
   */
  onHover(row: number | undefined, point: DOMRect | undefined): void;
  /**
   * The pill of a branch or tag was clicked, or its menu asked for (a `contextmenu` event); or a
   * "+N", which stands for one or several.
   */
  onRefClick?(refs: readonly RefInfo[], event: MouseEvent): void;
  /**
   * Pointer rests on a pill, on `row`: a view that shows cards by pills takes it. Its pills then
   * have no tooltips of their own, nor do the cells whose words a commit's card has (one popup at
   * a time). It goes as a row's hover does: `onHover` without a row.
   */
  onPillHover?(pill: PillTarget, row: number, rect: DOMRect): void;
  /** The stash pill of a commit was clicked, or its menu asked for (a `contextmenu` event). */
  onStashClick?(sha: string, event: MouseEvent): void;
  /** A branch/tag pill or the selected commits were dropped on a row. */
  onDrop?(item: DragItem, targetRow: number, at: MenuPoint): void;
  /** The column headings' menu, opened on a heading (`column`) or on the lanes' (undefined). */
  onColumnsMenu?(column: ColumnId | undefined, anchor: MenuAnchor): void;
  /** The columns were rearranged here: a heading dragged, or moved from the keyboard. */
  onColumnsChange?(columns: GraphColumns): void;
}

/** What can be dragged in the graph: a ref pill, the selected commits, or the uncommitted changes. */
export type DragItem =
  | { readonly kind: 'ref'; readonly ref: RefInfo }
  | { readonly kind: 'commits'; readonly shas: readonly string[] }
  | { readonly kind: 'changes' };

interface DragState {
  readonly item: DragItem;
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  /** Row pressed (a commit press without movement selects just that row). */
  readonly pressRow: number;
  active: boolean;
  ghost?: HTMLElement;
  stop: () => void;
}

/** Pointer travel before a press becomes a drag. */
const DRAG_THRESHOLD = 5;

export interface GraphViewOptions {
  readonly density: Density;
  readonly curved: boolean;
  readonly palette: Palette;
  readonly animations: AnimationLevel;
  /** Which columns show, in what order (the person's choice; a narrow graph shows fewer). */
  readonly columns: GraphColumns;
  readonly dateFormat: DateFormat;
}

/** A status chip on a commit's row. */
export interface RowMark {
  readonly label: string;
  /** A codicon. */
  readonly icon: string;
  readonly tone: 'done' | 'current' | 'pending' | 'good' | 'bad' | 'muted';
  readonly title?: string;
}

/** The stashes made on a commit, as its row says so: how many, and their names for the tooltip. */
export interface StashMark {
  readonly count: number;
  readonly title: string;
}

/** What a pill on a row stands for: what the card a view shows by it is about. */
export type PillTarget =
  /** A branch, remote-tracking branch or tag; `upstream`: the remote one the pill also stands for (in sync). */
  | { readonly kind: 'ref'; readonly ref: RefInfo; readonly upstream?: RefInfo }
  /** HEAD, detached on this commit. */
  | { readonly kind: 'head' }
  /** "+N": the pills that did not fit. */
  | { readonly kind: 'more'; readonly pills: readonly PillTarget[] }
  /** The stashes made on this commit. */
  | { readonly kind: 'stash'; readonly stash: StashMark };

/** A count of uncommitted changes, as their row shows it. */
interface ChangeCount {
  readonly text: string;
  /** The class of its color. */
  readonly tone: string;
  /** What a count of several kinds is made of. */
  readonly title?: string;
}

/** One pill of a row from another, whatever its row was filled with. */
export function pillKey(pill: PillTarget): string {
  return pill.kind === 'ref' ? `ref:${pill.ref.name}` : pill.kind;
}

/** The Signature column's icons: filled for a good one, an outline while nothing is known of it. */
const SIGNATURE_ICONS: Readonly<Record<SignatureTone, string>> = {
  good: 'verified-filled',
  warning: 'unverified',
  problem: 'error',
  unknown: 'verified',
};

/** What a signed commit's signature says until it is checked. */
const SIGNATURE_UNCHECKED = 'Signed, not checked yet';

/** How long a card stays once the pointer has left what it is about (it may be on its way to the card). */
const CARD_GRACE_MS = 300;
/** How long the pointer has to be still on something for its card, and how far a still one strays (px). */
const REST_MS = 500;
const REST_PX = 3;
/** How far beside a commit's words the pointer is still on them (px). */
const WORDS_MARGIN = 4;

export interface Highlight {
  readonly shas: ReadonlySet<string>;
  /** 'highlight' dims non-matching rows; 'filter' is handled by the model. */
  readonly mode: 'highlight';
}

/** What the graph says when it has no rows, in place of its own words (a search matching nothing). */
export interface EmptyNote {
  readonly title: string;
  readonly detail: string;
  /** Buttons under the words; the first is the main one. */
  readonly actions?: readonly { readonly label: string; readonly run: () => void }[];
}

const ROW_HEIGHT: Record<Density, number> = { compact: 22, comfortable: 26, spacious: 30 };
const LANE_WIDTH: Record<Density, number> = { compact: 12, comfortable: 14, spacious: 16 };
/** Lanes close up to this spacing at most when the graph has too little room for them. */
const MIN_LANE_WIDTH = 7;
const GRAPH_PADDING = 10;
/** Two 8px insets, an 18px avatar and the space to its name. */
const PERSON_CHROME = 40;
const TRANSITION_MS = 280;

let graphCounter = 0;

interface Slot {
  readonly el: HTMLDivElement;
  readonly graph: HTMLDivElement;
  /** The stripe naming the row's repository (logs of several repositories), made on first use. */
  marker?: HTMLSpanElement;
  readonly refs: HTMLSpanElement;
  readonly subject: HTMLSpanElement;
  /** What a search matched that the row does not show (see fillWords). */
  readonly quotes: HTMLSpanElement;
  /** How the commit's description starts (see GraphColumns.description). */
  readonly description: HTMLSpanElement;
  readonly avatar: HTMLSpanElement;
  readonly authorName: HTMLSpanElement;
  readonly committerAvatar: HTMLSpanElement;
  readonly committerName: HTMLSpanElement;
  readonly sha: HTMLDivElement;
  /** The Files column's count, of all files the commit changed. */
  readonly fileCount: HTMLSpanElement;
  /** The Lines column's counts: added, removed. */
  readonly lineCounts: readonly [HTMLSpanElement, HTMLSpanElement];
  /** The cells of the columns after the lanes (reordered with the columns). */
  readonly cells: Readonly<Record<ColumnId, HTMLDivElement>>;
  row: number;
  /** What the slot currently shows (it is refilled when any of these change). */
  shownSha: string;
  shownMeta: boolean;
  shownVersion: number;
  stateKey: number;
  y: number;
  opacity: string;
}

interface Transition {
  readonly start: number;
  /** Previous on-screen position of commits that were visible (sha → x, y in viewport space). */
  readonly from: ReadonlyMap<string, { x: number; y: number }>;
  readonly mode: 'move' | 'fade';
}

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;

/**
 * JavaScript time spent per rendered frame (ring buffer), read by performance tests through
 * `globalThis.__lanefoldPerf`. Costs two `performance.now()` calls per frame.
 */
const frameTimes = { samples: new Float32Array(2048), count: 0 };
(globalThis as { __lanefoldPerf?: unknown }).__lanefoldPerf = {
  frameTimes: () =>
    Array.from(frameTimes.samples.subarray(0, Math.min(frameTimes.count, frameTimes.samples.length))),
  reset: () => (frameTimes.count = 0),
};

/**
 * The commit graph: an imperative, virtualized view that owns its scroll position, recycles a
 * small pool of row elements and paints lanes on a canvas — all in the same animation frame, so
 * text and graph never drift apart and React never re-renders while scrolling.
 */
export class GraphView {
  readonly root: HTMLDivElement;
  private readonly header: HTMLDivElement;
  private readonly headerCells: Readonly<Record<ColumnId, HTMLDivElement>>;
  /** Where a dragged column heading would go: a line between two columns. */
  private readonly columnDrop: HTMLDivElement;
  private readonly body: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly rowsLayer: HTMLDivElement;
  private readonly ghostLayer: HTMLDivElement;
  private readonly scrollbar: HTMLDivElement;
  private readonly thumb: HTMLDivElement;
  private readonly markers: HTMLCanvasElement;
  private readonly status: HTMLDivElement;
  /** Why the graph is empty (no commits yet, nothing in this view). */
  private readonly emptyNote: HTMLDivElement;
  private readonly emptyTitle: HTMLDivElement;
  private readonly emptyText: HTMLDivElement;
  private readonly emptyActions: HTMLDivElement;
  private emptyOverride: EmptyNote | undefined;
  private readonly slots: Slot[] = [];
  private readonly resizeObserver: ResizeObserver;

  private model: LogModel | undefined;
  private unsubscribeModel: (() => void) | undefined;
  private options: GraphViewOptions;
  private rowHeight: number;
  /** Spacing of the lanes: the density's, or closer when the graph has too little room. */
  private laneWidth: number;
  /** The density's lane spacing. */
  private baseLaneWidth: number;
  /** The lanes last counted on screen, and for which rows of which layout (see lanesOnScreen). */
  private readonly laneCount = { layout: undefined as unknown, first: -1, last: -1, rows: -1, lanes: 1 };
  private readonly laneEdges: number[] = [];

  private scrollTop = 0;
  private scrollTarget = 0;
  private viewportHeight = 0;
  private viewportWidth = 0;
  private graphWidth = 48;
  /** The graph width ref pills were last fitted for. */
  private fittedGraphWidth = 48;
  /** The panel width ref pills were last fitted for. */
  private fittedViewportWidth = 0;
  private graphShrinkAt = 0;
  /**
   * The graph width the columns are fitted to: the widest the graph has settled at since the panel
   * last changed width (or the graph its repository), so that columns stay put as it scrolls.
   */
  private columnsGraphWidth = 0;
  private frame = 0;
  private scrollingTimer: ReturnType<typeof setTimeout> | undefined;

  /** Selected commits (sha → row in the current model). */
  private selected = new Map<string, number>();
  private anchorRow = -1;
  private background = '#1f1f1f';
  private accent = '#0078d4';
  private findMatch = 'rgba(209, 134, 22, 0.8)';
  private focusRow = 0;
  /** Prefix of row element ids (for aria-activedescendant: focus stays on the grid itself). */
  private readonly idPrefix = `lf-graph-${++graphCounter}`;
  private activeDescendant = '';
  private hoverRow = -1;
  /**
   * What the pointer is on that has a card: a row's commit, or a pill on it (see pillKey), and where
   * it came to rest there. Kept when the card is dismissed: it does not come back before the pointer
   * has been elsewhere.
   */
  private resting:
    | { readonly row: number; readonly pill: string | undefined; readonly x: number; readonly y: number }
    | undefined;
  /** What each pill stands for (pills are made anew whenever their row is filled). */
  private readonly pillTargets = new WeakMap<Element, PillTarget>();
  private hoverTimer: ReturnType<typeof setTimeout> | undefined;
  private repositionHover = false;
  /**
   * What the view was last asked to show a card for: a row, and on it a pill, or for its commit where
   * the pointer was (from the window's left edge, and from the row's top).
   */
  private shown:
    | { readonly row: number; readonly pill: string | undefined; readonly x: number; readonly y: number }
    | undefined;
  /** Measures a commit's words (see onCommit). */
  private words: Range | undefined;
  /** The pointer is on that card (see holdCard). */
  private onCard = false;
  private closeTimer: ReturnType<typeof setTimeout> | undefined;
  private dragSelect: { pointerId: number; startRow: number } | undefined;
  private autoScroll = 0;
  private highlight: Highlight | undefined;
  private contentVersion = 0;
  /** Ref pills shown on a row before the rest collapse into "+N" (fewer in narrow panels). */
  private pillLimit = 4;
  private markersKey = '';
  private pendingAnchor: { sha: string; offset: number } | undefined;
  private transition: Transition | undefined;
  /** Colors by lane color index (repositories' included). */
  private colors: readonly string[] = [];
  private disposed = false;
  private drag: DragState | undefined;
  private dropRow = -1;
  /** Swallows the click that follows a drop on a pill. */
  private suppressClick = false;
  private paintedRows = false;
  /** The columns on screen, in order, and those a narrow graph leaves out (see applyColumns). */
  private visible: readonly ColumnId[] = [];
  private dropped: ReadonlySet<ColumnId> = new Set();
  /** Columns on screen in their short form (the author's avatar alone, a short date). */
  private compact: ReadonlySet<CompactColumn> = new Set();
  /** How the columns on screen write dates: they are as wide as that takes. */
  private dates: DateFormat = 'relative';
  private widths: ColumnWidths = COLUMN_WIDTHS;
  private tracks = '';
  /** The counts the columns on screen show of each commit (none unless switched on). */
  private statsWanted: StatsWant = 'none';
  /** The Signature column is on screen: the commits' signatures are checked. */
  private signaturesWanted = false;
  /** The order the cells are in (the DOM follows the screen, for screen readers). */
  private cellOrder = '';
  /** The heading Tab reaches: the arrow keys move between them. */
  private headerFocus: ColumnId = 'message';
  /** A column heading being dragged sideways. */
  private columnDrag: { readonly stop: () => void } | undefined;

  constructor(
    container: HTMLElement,
    private readonly callbacks: GraphViewCallbacks,
    options: GraphViewOptions,
  ) {
    this.options = options;
    this.rowHeight = ROW_HEIGHT[options.density];
    this.laneWidth = this.baseLaneWidth = LANE_WIDTH[options.density];

    this.root = el('div', styles.root!);
    this.root.tabIndex = 0;
    this.root.setAttribute('role', 'grid');
    this.root.setAttribute('aria-label', 'Commit graph');
    this.root.setAttribute('aria-multiselectable', 'true');

    this.header = el('div', styles.header!);
    this.header.setAttribute('role', 'row');
    const heading = (column: ColumnId | 'graph') => {
      const cell = el('div', styles.headerCell!);
      cell.setAttribute('role', 'columnheader');
      cell.dataset.column = column;
      if (column === 'graph') return cell;
      const label = el('span', styles.headingLabel!);
      if (column === 'signature') label.append(icon(SIGNATURE_ICONS.unknown));
      else label.textContent = COLUMN_HEADINGS[column];
      cell.append(label);
      if (resizable(column)) {
        const edge = el('span', styles.edge!);
        edge.setAttribute('role', 'separator');
        edge.setAttribute('aria-orientation', 'vertical');
        edge.setAttribute('aria-label', `Width of ${COLUMN_NAMES[column]}`);
        edge.title = 'Drag to resize, double-click to fit the text';
        edge.addEventListener('pointerdown', (event) => this.resizeFromEdge(column, edge, event));
        edge.addEventListener('dblclick', () => this.fitToText(column));
        cell.append(edge);
      }
      cell.tabIndex = -1;
      return cell;
    };
    this.header.append(heading('graph'));
    this.headerCells = {
      message: heading('message'),
      signature: heading('signature'),
      author: heading('author'),
      committer: heading('committer'),
      date: heading('date'),
      committed: heading('committed'),
      sha: heading('sha'),
      files: heading('files'),
      lines: heading('lines'),
    };
    this.header.append(...options.columns.order.map((id) => this.headerCells[id]));
    this.setHeaderFocus('message');
    this.columnDrop = el('div', styles.columnDrop!);
    this.columnDrop.hidden = true;

    this.body = el('div', styles.body!);
    this.canvas = el('canvas', styles.canvas!);
    this.ctx = this.canvas.getContext('2d')!;
    this.rowsLayer = el('div', styles.rows!);
    this.rowsLayer.setAttribute('role', 'rowgroup');
    this.ghostLayer = el('div', styles.ghosts!);
    this.scrollbar = el('div', styles.scrollbar!);
    this.scrollbar.dataset.lfScrollbar = '';
    this.markers = el('canvas', styles.markers!);
    this.thumb = el('div', styles.thumb!);
    this.scrollbar.append(this.markers, this.thumb);
    this.status = el('div', styles.status!);
    this.status.hidden = true;
    this.emptyNote = el('div', styles.emptyNote!);
    this.emptyNote.hidden = true;
    this.emptyTitle = el('div', styles.emptyTitle!);
    this.emptyText = el('div', styles.emptyText!);
    this.emptyActions = el('div', styles.emptyActions!);
    this.emptyActions.hidden = true;
    this.emptyNote.append(this.emptyTitle, this.emptyText, this.emptyActions);
    this.body.append(
      this.rowsLayer,
      this.ghostLayer,
      this.canvas,
      this.scrollbar,
      this.status,
      this.emptyNote,
    );
    this.root.append(this.header, this.body, this.columnDrop);
    container.append(this.root);

    this.applyDensity();
    this.updateColors();
    this.attachEvents();
    this.resizeObserver = new ResizeObserver(() => this.measure());
    this.resizeObserver.observe(this.body);
    this.measure();
  }

  // ---- public API --------------------------------------------------------------------------

  setModel(model: LogModel | undefined, options: { animate?: boolean } = {}): void {
    const previous = this.model;
    if (previous === model) return;
    // Commits just rewritten by a history edit, as far as this graph showed them.
    const renames =
      previous && model && previous.repoId === model.repoId
        ? this.renamesFrom(previous, model.repoId)
        : undefined;
    const renamed = (sha: string) => renames?.get(sha) ?? sha;
    // Keep the commit at the top (or the focused one) at the same place on screen. A view at
    // the very top stays there: new commits (a commit, a pull) come into view above the others.
    // A search filter that comes, goes or changes brings no new commits: there too the commit
    // chosen stays in sight.
    if (previous && model) {
      const focusVisible = this.focusRowVisible();
      const anchorRow = focusVisible ? this.focusRow : Math.floor(this.scrollTop / this.rowHeight);
      const sameHistory = (previous.source ?? previous) === (model.source ?? model);
      const chosen = focusVisible && this.selected.size > 0;
      if ((this.scrollTop > 0 || (sameHistory && chosen)) && anchorRow < previous.rowCount) {
        this.pendingAnchor = {
          sha: renamed(previous.sha(anchorRow)),
          offset: anchorRow * this.rowHeight - this.scrollTop,
        };
      }
      if (options.animate && this.options.animations !== 'off') this.beginTransition(previous, renames);
    } else {
      this.scrollTop = this.scrollTarget = 0;
      this.focusRow = 0;
    }
    // Another repository's graph is as wide as its own lanes need: the columns fit it afresh.
    if (previous?.repoId !== model?.repoId) this.columnsGraphWidth = 0;
    this.unsubscribeModel?.();
    this.model = model;
    this.unsubscribeModel = model?.subscribe(() => this.onModelChange());
    this.pendingSelection =
      this.selected.size > 0 ? [...new Set([...this.selected.keys()].map(renamed))] : undefined;
    this.selectionRenamed = !!renames && [...this.selected.keys()].some((sha) => renames.has(sha));
    if (renames && renames.size > 0) this.flash(new Set(renames.values()));
    for (const slot of this.slots) slot.shownSha = '';
    this.contentVersion++;
    this.markersKey = '';
    this.invalidate();
  }

  /** The rewrites (old → new commit) that concern commits `previous` holds. */
  private renamesFrom(previous: LogModel, repoId: string): ReadonlyMap<string, string> | undefined {
    const all = recentRenames(repoId);
    if (!all) return undefined;
    const relevant = new Map<string, string>();
    for (const [from, to] of all) if (from !== to && previous.rowOf(from) >= 0) relevant.set(from, to);
    return relevant.size > 0 ? relevant : undefined;
  }

  private flashing: ReadonlySet<string> | undefined;
  private flashTimer: ReturnType<typeof setTimeout> | undefined;

  /** Makes the rows of these commits glow briefly (e.g. the result of a history edit). */
  flash(shas: ReadonlySet<string>): void {
    if (this.options.animations === 'off') return;
    this.flashing = shas;
    this.contentVersion++;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => {
      this.flashing = undefined;
      this.contentVersion++;
      this.invalidate();
    }, 1800);
    this.invalidate();
  }

  /** Selection carried over from a previous model; re-resolved once rows have streamed in. */
  private pendingSelection: string[] | undefined;
  /** The carried-over selection follows rewritten commits (listeners must hear about it). */
  private selectionRenamed = false;

  private resolvePendingSelection(model: LogModel): void {
    if (!this.pendingSelection || model.rowCount === 0) return;
    const rows = model.rowsOf(this.pendingSelection);
    if (rows.size === this.pendingSelection.length || model.phase === 'ready') {
      const lost = rows.size !== this.pendingSelection.length;
      this.selected = rows;
      this.pendingSelection = undefined;
      if (rows.size > 0) this.focusRow = this.anchorRow = Math.min(...rows.values());
      else this.focusRow = Math.min(this.focusRow, Math.max(0, model.rowCount - 1));
      this.markersKey = '';
      // Commits that vanished (amended, rebased, filtered out) leave the selection; rewritten
      // ones are replaced by what they became.
      if (lost || this.selectionRenamed) queueMicrotask(() => this.emitSelection());
      this.selectionRenamed = false;
    }
  }

  /**
   * A selection made now takes over from one still being carried over from the previous model:
   * resolved a frame later, that one would replace it without a word to the listeners, and the
   * details would be of one commit while the graph marks another. What a toggled row or a range
   * adds to is the carried-over selection, as far as its commits are here. It also replaces a
   * commit still awaited.
   */
  private settleSelection(): void {
    this.awaited = undefined;
    if (!this.pendingSelection || !this.model) return;
    this.selected = this.model.rowsOf(this.pendingSelection);
    this.pendingSelection = undefined;
    this.selectionRenamed = false;
  }

  setOptions(options: GraphViewOptions): void {
    const densityChanged = options.density !== this.options.density;
    const columnsChanged =
      options.columns !== this.options.columns || options.dateFormat !== this.options.dateFormat;
    this.options = options;
    if (densityChanged) {
      const topRow = this.scrollTop / this.rowHeight;
      this.rowHeight = ROW_HEIGHT[options.density];
      this.laneWidth = this.baseLaneWidth = LANE_WIDTH[options.density];
      // Lanes of another spacing: the columns fit the graph afresh as it settles.
      this.columnsGraphWidth = 0;
      this.applyDensity();
      this.scrollTop = this.scrollTarget = topRow * this.rowHeight;
    }
    if (columnsChanged) this.applyColumns();
    this.updateColors();
    this.contentVersion++;
    this.markersKey = '';
    this.invalidate();
  }

  /** Status chips on commits (a rebase's progress, bisect verdicts), keyed by object ID. */
  setMarks(marks: ReadonlyMap<string, RowMark> | undefined): void {
    if (marks === this.marks) return;
    this.marks = marks;
    this.contentVersion++;
    this.invalidate();
  }

  private marks: ReadonlyMap<string, RowMark> | undefined;

  /**
   * The commits stashes were made on, keyed by object ID: each carries a stash pill after its
   * branches and tags. No row is added and no lane moves: the stashes themselves are not drawn.
   */
  setStashes(stashes: ReadonlyMap<string, StashMark> | undefined): void {
    if (stashes === this.stashes) return;
    this.stashes = stashes;
    this.contentVersion++;
    this.invalidate();
  }

  private stashes: ReadonlyMap<string, StashMark> | undefined;

  setHighlight(highlight: Highlight | undefined): void {
    this.highlight = highlight;
    this.root.toggleAttribute('data-highlight', !!highlight);
    this.highlightRows = highlight && this.model ? this.model.rowsOf(highlight.shas) : undefined;
    this.contentVersion++;
    this.markersKey = '';
    this.invalidate();
  }

  /**
   * What a search found: where it matched is marked in the rows of those commits, and quoted where
   * a row does not show it. Which commits stand out is setHighlight's to say.
   */
  setSearch(search: FoundCommits | undefined): void {
    if (search?.marks === this.search?.marks && search?.shas === this.search?.shas) return;
    if (search?.marks !== this.search?.marks) {
      this.unsubscribeSearch?.();
      this.unsubscribeSearch = search?.marks.subscribe(() => this.onModelChange());
    }
    this.search = search;
    this.contentVersion++;
    this.invalidate();
  }

  private search: FoundCommits | undefined;
  private unsubscribeSearch: (() => void) | undefined;
  /** The rows the search's matches were last asked for (as LogModel's keys). */
  private searchKey = '';

  /** Has it read where the search matched the commits in rows `[first, last]` (and a few below). */
  private requestMatches(model: LogModel, first: number, last: number): void {
    // Which commits need it is known once their metadata is in: the content changes then.
    const key = this.search ? `${first}:${last}:${this.contentVersion}` : '';
    if (key === this.searchKey) return;
    this.searchKey = key;
    if (!this.search) return;
    const { shas, marks } = this.search;
    const wanted: string[] = [];
    for (let row = first; row <= Math.min(model.rowCount - 1, last + MATCHES_AHEAD); row++) {
      const sha = model.sha(row);
      const meta = shas.has(sha) ? model.metaOf(sha) : undefined;
      if (meta && marks.asks(meta)) wanted.push(sha);
    }
    marks.want(wanted, (sha) => model.repoOf(sha));
  }

  /** What to say, and offer, when there are no rows (undefined: the graph's own words). */
  setEmptyNote(note: EmptyNote | undefined): void {
    const words = (n: EmptyNote | undefined) =>
      n ? [n.title, n.detail, ...(n.actions ?? []).map((action) => action.label)].join('\n') : '';
    const changed = words(note) !== words(this.emptyOverride);
    // The buttons call the latest handlers, also when the words stay the same.
    this.emptyOverride = note;
    if (!changed) return;
    this.emptyActions.replaceChildren(
      ...(note?.actions ?? []).map((action, index) => {
        const button = el('button', `${styles.emptyAction} ${index === 0 ? styles.emptyActionMain : ''}`);
        button.type = 'button';
        button.textContent = action.label;
        button.addEventListener('click', () => this.emptyOverride?.actions?.[index]?.run());
        return button;
      }),
    );
    this.invalidate();
  }

  /** Rows of the current highlight matches, top to bottom (for "next match" navigation). */
  get highlightedRows(): number[] {
    return this.highlightRows ? [...this.highlightRows.values()].sort((a, b) => a - b) : [];
  }

  /** Selects commits by SHA (e.g. restoring a selection after a refresh). */
  setSelection(shas: readonly string[], focusSha?: string): void {
    if (!this.model) return;
    this.awaited = undefined;
    this.pendingSelection = undefined;
    this.selected = this.model.rowsOf(shas);
    if (focusSha) {
      const row = this.selected.get(focusSha) ?? this.model.rowOf(focusSha);
      if (row >= 0) this.focusRow = this.anchorRow = row;
    }
    this.markersKey = '';
    this.invalidate();
  }

  /** A selection made from the details pane, including any gaps the user asked to fill. */
  selectCommits(shas: readonly string[]): void {
    this.setSelection(shas, shas[0]);
    this.emitSelection();
  }

  private diffLabels: ReadonlyMap<string, string> | undefined;

  setDiffLabels(labels: ReadonlyMap<string, string> | undefined): void {
    this.diffLabels = labels;
    this.contentVersion++;
    this.invalidate();
  }

  get selection(): readonly string[] {
    return [...this.selected.keys()];
  }

  /** The first row in view (for keeping the reading position across reloads). */
  get topRow(): number {
    return Math.floor(this.scrollTop / this.rowHeight);
  }

  /**
   * The columns on screen, and those switched on that this width leaves out (`dropped`) or shortens
   * (`compact`).
   */
  get columnFit(): ColumnFit & { readonly visible: readonly ColumnId[] } {
    return { visible: this.visible, dropped: this.dropped, compact: this.compact, widths: this.widths };
  }

  /** Focuses the headings, on the one Tab reaches. */
  focusHeadings(): void {
    this.headerCells[this.headerFocus].focus({ preventScroll: true });
  }

  /** Selects one row and scrolls it into view (e.g. stepping through search matches). */
  selectRow(row: number, align: 'nearest' | 'center' = 'center'): void {
    if (!this.model || row < 0) return;
    // A row far below may not be laid out yet (a filtered history lays itself out in the background).
    this.model.ensureLayout(row);
    if (row >= this.model.rowCount) return;
    this.selectSingle(row);
    this.revealRow(row, align);
  }

  /** Scrolls a row into view without changing the selection. */
  showRow(row: number): void {
    if (!this.model || row < 0) return;
    this.model.ensureLayout(row);
    this.revealRow(row, 'center');
  }

  /** Scrolls so `row` is visible ('center' puts it in the middle). */
  revealRow(row: number, align: 'nearest' | 'center' = 'nearest', smooth = true): void {
    const h = this.rowHeight;
    const top = row * h;
    let target = this.scrollTarget;
    if (align === 'center') target = top - (this.viewportHeight - h) / 2;
    else if (top < this.scrollTarget) target = top;
    // (Where a row is all that fits, or less while a panel slides, its top stays in view.)
    else if (top + h > this.scrollTarget + this.viewportHeight)
      target = Math.min(top, top + h - this.viewportHeight);
    this.scrollTo(target, smooth && this.options.animations !== 'off');
  }

  /** Focuses, selects and reveals a commit. Returns false if it is not loaded. */
  goTo(sha: string): boolean {
    if (!this.model) return false;
    const row = this.model.rowOf(sha);
    if (row < 0) return false;
    // A just-activated tab can still have the zero height measured while hidden.
    // Center against its visible body before the next ResizeObserver notification.
    if (!this.viewportHeight) this.measure();
    // The model may just have changed: the place kept from the last one gives way.
    this.pendingAnchor = undefined;
    this.selectSingle(row);
    this.revealRow(row, 'center');
    return true;
  }

  /** A commit asked for before it was here (see {@link goToOnceLoaded}). */
  private awaited: { readonly sha: string; readonly missing: () => void } | undefined;

  /**
   * As {@link goTo}, for a commit that may still be on its way: then it is gone to once it is
   * here, unless something else is selected first. `missing` hears that it is not in this view.
   */
  goToOnceLoaded(sha: string, missing: () => void): void {
    if (this.goTo(sha)) return;
    this.awaited = { sha, missing };
    this.invalidate();
  }

  private resolveAwaited(model: LogModel): void {
    const awaited = this.awaited;
    if (!awaited || this.goTo(awaited.sha) || !model.settled) return;
    this.awaited = undefined;
    queueMicrotask(awaited.missing);
  }

  focus(): void {
    this.root.focus({ preventScroll: true });
  }

  rowRect(row: number): DOMRect | undefined {
    const slot = this.slots.find((s) => s.row === row && !s.el.hidden);
    return slot?.el.getBoundingClientRect();
  }

  dispose(): void {
    this.disposed = true;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.drag?.stop();
    this.columnDrag?.stop();
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    this.unsubscribeModel?.();
    this.unsubscribeSearch?.();
    clearTimeout(this.hoverTimer);
    clearTimeout(this.closeTimer);
    this.root.remove();
  }

  // ---- layout & rendering ------------------------------------------------------------------

  private applyDensity(): void {
    this.root.style.setProperty('--lf-row-h', `${this.rowHeight}px`);
  }

  /** Palette and theme colors used while painting; refreshed on theme/option changes only. */
  private updateColors(): void {
    this.colors = laneColors(this.options.palette);
    const style = getComputedStyle(this.root);
    this.background = style.getPropertyValue('--lf-bg').trim() || this.background;
    this.accent = style.getPropertyValue('--lf-focus').trim() || this.accent;
    this.findMatch = style.getPropertyValue('--lf-match').trim() || this.findMatch;
  }

  private measure(): void {
    const rect = this.body.getBoundingClientRect();
    // Opening details can shorten the graph below the row just selected. Leave a user
    // who has scrolled away from the selection where they are.
    const keepFocus =
      rect.height > 0 &&
      rect.height < this.viewportHeight &&
      this.selected.size > 0 &&
      this.focusRowVisible();
    this.viewportHeight = rect.height;
    if (keepFocus && (this.focusRow + 1) * this.rowHeight > this.scrollTop + rect.height)
      this.revealRow(this.focusRow, 'nearest', false);
    // A panel of another width fits its columns afresh, to the graph as it settles in it.
    if (rect.width !== this.viewportWidth) this.columnsGraphWidth = 0;
    this.viewportWidth = rect.width;
    // Narrow panels make room for the message: some columns go, others take a short form.
    this.applyColumns();
    // Fewer, whole pills read better than many squeezed ones.
    const pillLimit = this.viewportWidth < 480 ? 2 : this.viewportWidth < 800 ? 3 : 4;
    // Ref pills are fitted to the message column's room: a wider panel shows the names it had to
    // cut, a narrower one cuts them anew.
    if (pillLimit !== this.pillLimit || Math.abs(this.viewportWidth - this.fittedViewportWidth) >= 8) {
      this.pillLimit = pillLimit;
      this.fittedViewportWidth = this.viewportWidth;
      this.contentVersion++;
    }
    this.repositionHover = !!this.shown;
    this.invalidate();
  }

  /**
   * Shows the columns switched on that the graph has room for, in the person's order: the grid's
   * tracks, the cells that take no place, and the cells' order in the DOM (headings and rows),
   * which follows the screen's for screen readers.
   */
  private applyColumns(preview?: ColumnFit): void {
    const { columns, dateFormat: dates } = this.options;
    // The room beside the lanes, as wide as they have been here (see columnsGraphWidth).
    const fit =
      preview ?? fitColumns(columns, this.viewportWidth - (this.columnsGraphWidth || this.graphWidth), dates);
    this.dropped = fit.dropped;
    const visible = visibleColumns(columns, this.dropped);
    const tracks = gridTemplate(visible, fit.widths);
    if (tracks !== this.tracks || visible.join() !== this.visible.join() || dates !== this.dates) {
      this.visible = visible;
      this.compact = fit.compact;
      this.dates = dates;
      this.widths = fit.widths;
      this.tracks = tracks;
      this.statsWanted = visible.includes('lines') ? 'lines' : visible.includes('files') ? 'files' : 'none';
      this.signaturesWanted = visible.includes('signature');
      for (const id of COLUMN_IDS) this.root.toggleAttribute(`data-no-${id}`, !visible.includes(id));
      for (const id of COMPACT_COLUMNS) this.root.toggleAttribute(`data-short-${id}`, fit.compact.has(id));
      this.updateHeadings();
      this.root.style.setProperty('--lf-cols', tracks);
      // Tab reaches a heading on screen.
      if (!visible.includes(this.headerFocus)) this.setHeaderFocus(visible[0] ?? 'message');
      // Ref pills are fitted to the message column's room, dates written in the column's form.
      this.contentVersion++;
      this.invalidate();
    }
    this.root.toggleAttribute('data-description', !!columns.description);
    const order = columns.order.join();
    if (order === this.cellOrder) return;
    this.cellOrder = order;
    const focused = document.activeElement;
    this.header.append(...columns.order.map((id) => this.headerCells[id]));
    for (const slot of this.slots) slot.el.append(...columns.order.map((id) => slot.cells[id]));
    // A heading moved from the keyboard lost focus as it moved: it keeps it.
    if (focused instanceof HTMLElement && focused !== document.activeElement && this.header.contains(focused))
      focused.focus({ preventScroll: true });
  }

  /** The edge facing the flexible message moves, even after reordering the columns. */
  private beforeMessage(column: ColumnId): boolean {
    return this.visible.indexOf(column) < this.visible.indexOf('message');
  }

  private updateHeadings(): void {
    for (const id of this.visible) {
      const cell = this.headerCells[id];
      const name = columnHeading(id, this.visible);
      const label = cell.firstElementChild!;
      cell.setAttribute('aria-label', name);
      cell.title = `${name}. Drag or press Alt+Left or Alt+Right to move. Right-click to choose columns.`;
      if (!resizable(id)) continue;
      cell.title += ' Shift+Left or Shift+Right to resize.';
      const edge = cell.lastElementChild!;
      edge.toggleAttribute('data-right', this.beforeMessage(id));
      cell.setAttribute(
        'aria-description',
        `${this.widths[id]} pixels. Shift+Left or Shift+Right to resize.`,
      );
      const person = id === 'author' || id === 'committer';
      const date = id === 'date' || id === 'committed';
      const small = (person || date) && this.widths[id] < this.textWidth(name.toUpperCase(), 600) + 22;
      cell.toggleAttribute('data-icon', small);
      if (small) label.replaceChildren(icon(person ? 'person' : 'calendar'));
      else label.textContent = name;
    }
  }

  private maximumWidth(id: ResizableColumn): number {
    return this.widths[id] + Math.max(0, Math.floor(this.messageRoom() + MESSAGE_PADDING - MIN_MESSAGE));
  }

  private setWidth(id: ResizableColumn, width: number): void {
    this.callbacks.onColumnsChange?.(
      resizeColumn(this.options.columns, id, Math.min(this.maximumWidth(id), width)),
    );
  }

  /** Measure only the rendered rows. Fitting a count must never ask git for more data. */
  fitToText(id: ResizableColumn): void {
    const person = id === 'author' || id === 'committer';
    let width = person ? NAME_WIDTH : COLUMN_WIDTHS[id];
    for (const slot of this.slots) {
      if (slot.el.hidden || slot.y + this.rowHeight <= 0 || slot.y >= this.viewportHeight) continue;
      const meta = this.model?.metaOf(slot.shownSha);
      if (!meta) continue;
      if (person) {
        if (id === 'committer' && !committedByOther(meta)) continue;
        width = Math.max(width, this.textWidth(meta[id], 400, this.subjectSize || 13) + PERSON_CHROME);
      } else if (id === 'sha') {
        width = Math.max(width, this.textWidth(meta.sha, 400, 11, true) + 17);
      } else if (id === 'date' || id === 'committed') {
        const time = id === 'date' ? meta.authorTime : meta.committerTime;
        width = Math.max(
          width,
          DAY_AND_TIME_WIDTH + 1,
          this.textWidth(detailedDate(time), 400, this.subjectSize || 13) + 17,
        );
      } else {
        const stats = this.model?.statsOf(slot.shownSha);
        if (!stats) continue;
        const measure = (n: number) => this.textWidth(n.toLocaleString(), 400, 12);
        if (id === 'files')
          width = Math.max(width, measure(stats.added + stats.modified + stats.removed) + 16);
        else if (stats.lines)
          width = Math.max(
            width,
            40 + 2 * Math.max(measure(stats.lines.added), measure(stats.lines.removed)),
          );
      }
    }
    width = Math.ceil(width);
    this.setWidth(id, width);
  }

  private resizeFromEdge(id: ResizableColumn, edge: HTMLElement, event: PointerEvent): void {
    if (event.button !== 0 || !this.callbacks.onColumnsChange) return;
    event.preventDefault();
    event.stopPropagation();
    this.columnDrag?.stop();
    this.forgetHover();
    const from = this.widths[id];
    const max = this.maximumWidth(id);
    const sign = this.beforeMessage(id) ? 1 : -1;
    let width = from;
    const size = el('span', styles.widthHint!);
    size.setAttribute('aria-hidden', 'true');
    size.textContent = `${from} px`;
    edge.append(size);
    this.root.classList.add(styles.resizing!);
    edge.toggleAttribute('data-held', true);
    const finish = (done: boolean) => {
      size.remove();
      this.root.classList.remove(styles.resizing!);
      edge.removeAttribute('data-held');
      this.columnDrag = undefined;
      if (done && width !== from)
        this.callbacks.onColumnsChange?.(resizeColumn(this.options.columns, id, width));
      if (!this.disposed) this.applyColumns();
    };
    const stop = followPointer(event, {
      onMove: (dx) => {
        const next = clampWidth(id, Math.min(max, from + sign * dx));
        if (next === width) return;
        width = next;
        size.textContent = `${width} px`;
        this.applyColumns(
          columnFit(this.options.columns, this.dropped, { ...this.widths, [id]: width }, this.dates),
        );
      },
      onEnd: finish,
    });
    this.columnDrag = {
      stop: () => {
        stop();
        finish(false);
      },
    };
  }

  /** Makes a column's heading the one Tab reaches. */
  private setHeaderFocus(id: ColumnId): void {
    this.headerFocus = id;
    for (const column of COLUMN_IDS) this.headerCells[column].tabIndex = column === id ? 0 : -1;
  }

  private onModelChange(): void {
    this.contentVersion++;
    this.invalidate();
  }

  invalidate(): void {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private get maxScroll(): number {
    return Math.max(0, (this.model?.rowCount ?? 0) * this.rowHeight - this.viewportHeight);
  }

  private scrollTo(target: number, smooth: boolean): void {
    this.scrollTarget = Math.min(Math.max(0, target), this.maxScroll);
    if (!smooth) this.scrollTop = this.scrollTarget;
    // A long way (Home, End, a search match far off): jump most of it, glide the last screen.
    else if (Math.abs(this.scrollTarget - this.scrollTop) > this.viewportHeight * 2)
      this.scrollTop =
        this.scrollTarget - Math.sign(this.scrollTarget - this.scrollTop) * this.viewportHeight;
    this.markScrolling();
    this.invalidate();
  }

  private markScrolling(): void {
    this.root.classList.add(styles.scrolling!);
    if (this.scrollingTimer) clearTimeout(this.scrollingTimer);
    this.scrollingTimer = setTimeout(() => this.root.classList.remove(styles.scrolling!), 900);
  }

  private focusRowVisible(): boolean {
    const top = this.focusRow * this.rowHeight;
    return top >= this.scrollTop && top < this.scrollTop + this.viewportHeight;
  }

  private render(): void {
    const started = performance.now();
    this.renderFrame();
    frameTimes.samples[frameTimes.count++ % frameTimes.samples.length] = performance.now() - started;
  }

  private renderFrame(): void {
    const model = this.model;
    const h = this.rowHeight;
    let animating = false;

    // Smooth scrolling: approach the target exponentially (frame-rate independent enough here).
    if (Math.abs(this.scrollTarget - this.scrollTop) > 0.5) {
      this.scrollTop += (this.scrollTarget - this.scrollTop) * 0.32;
      animating = true;
    } else this.scrollTop = this.scrollTarget;

    if (!model) {
      for (const slot of this.slots) slot.el.hidden = true;
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      return;
    }

    this.resolvePendingSelection(model);
    // Resolve a scroll anchor carried over from the previous model.
    if (this.pendingAnchor && model.rowCount > 0) {
      const row = model.rowOf(this.pendingAnchor.sha);
      if (row >= 0) {
        this.scrollTop = this.scrollTarget = Math.max(0, row * h - this.pendingAnchor.offset);
        this.pendingAnchor = undefined;
      } else if (model.phase === 'ready') this.pendingAnchor = undefined;
    }
    this.resolveAwaited(model);

    // Lay out what is in view right away; background slices take care of the rest.
    model.ensureLayout(Math.floor((this.scrollTop + this.viewportHeight) / h) + 1);
    const rows = model.rowCount;
    this.scrollTop = Math.min(this.scrollTop, Math.max(0, rows * h - this.viewportHeight));
    const first = Math.max(0, Math.floor(this.scrollTop / h));
    const last = Math.min(rows - 1, Math.floor((this.scrollTop + this.viewportHeight) / h));
    if (last >= 0) {
      model.ensureLayout(last + 1);
      model.requestMeta(first, last);
    }
    // What commits changed is read only while a column shows it (a narrow graph leaves them out).
    model.requestStats(first, last, last < 0 ? 'none' : this.statsWanted);
    model.requestSignatures(first, last, last >= 0 && this.signaturesWanted);
    this.requestMatches(model, first, last);

    animating = this.updateGraphWidth(first, last) || animating;
    const transitionT = this.transitionProgress();
    if (transitionT < 1) animating = true;

    this.prepareFrame(model, first, last);
    if (!this.paintedRows && last >= first && last >= 0) {
      this.paintedRows = true;
      mark(`first-rows:${model.id}`);
    }
    this.renderRows(model, first, last, transitionT);
    // Fitting the columns can replace or collapse pills. Resolve the source on the new rows.
    if (this.repositionHover) {
      this.repositionHover = false;
      if (this.shown) this.placeHover();
    }
    this.paint(model, first, last, transitionT);
    this.renderScrollbar(model);
    this.renderStatus(model);

    this.root.setAttribute('aria-rowcount', String(rows));
    if (animating || this.autoScroll !== 0) {
      if (this.autoScroll !== 0) this.applyAutoScroll();
      this.invalidate();
    }
  }

  /**
   * Graph column width follows the lanes on screen: grows at once, shrinks after a pause. A narrow
   * panel gives the graph a smaller share (see graphCap): lanes close up to stay within it.
   */
  private updateGraphWidth(first: number, last: number): boolean {
    const model = this.model!;
    const lanes = last >= first ? this.lanesOnScreen(model, first, last) : 1;
    const cap = graphCap(this.viewportWidth);
    const base = this.baseLaneWidth;
    const laneTarget =
      GRAPH_PADDING * 2 + lanes * base > cap
        ? Math.max(MIN_LANE_WIDTH, (cap - GRAPH_PADDING * 2) / lanes)
        : base;
    const target = Math.min(Math.max(36, GRAPH_PADDING * 2 + lanes * laneTarget), cap);
    const now = performance.now();
    const instant = this.options.animations === 'off';
    let width = this.graphWidth;
    if (target > width || laneTarget < this.laneWidth) this.graphShrinkAt = now + 500;
    if (target > width) {
      width = instant ? target : width + (target - width) * 0.35;
    } else if (target < width && now >= this.graphShrinkAt) {
      width = instant ? target : width + (target - width) * 0.2;
    }
    if (Math.abs(width - target) < 0.5) width = target;
    // Lanes close up at once, and spread out again after the same pause.
    let laneWidth = this.laneWidth;
    if (laneTarget < laneWidth)
      laneWidth = instant ? laneTarget : laneWidth + (laneTarget - laneWidth) * 0.35;
    else if (laneTarget > laneWidth && now >= this.graphShrinkAt)
      laneWidth = instant ? laneTarget : laneWidth + (laneTarget - laneWidth) * 0.2;
    if (Math.abs(laneWidth - laneTarget) < 0.05) laneWidth = laneTarget;
    this.laneWidth = laneWidth;
    if (
      Math.abs(width - this.graphWidth) >= 0.25 ||
      this.root.style.getPropertyValue('--lf-col-graph') === ''
    ) {
      this.repositionHover = !!this.shown;
      this.graphWidth = width;
      this.root.style.setProperty('--lf-col-graph', `${Math.round(width)}px`);
    }
    // Ref pills are fitted to the room the graph leaves: refit once it settles elsewhere.
    if (width === target && Math.abs(target - this.fittedGraphWidth) >= 16) {
      this.fittedGraphWidth = target;
      this.contentVersion++;
    }
    // Columns are fitted to the widest graph yet (see columnsGraphWidth).
    if (width === target && target > this.columnsGraphWidth + 0.5) {
      this.columnsGraphWidth = target;
      this.applyColumns();
    }
    return width !== target || laneWidth !== laneTarget || (target < width && now < this.graphShrinkAt);
  }

  /** The lanes the rows on screen draw in, counted again only when those rows or their layout change. */
  private lanesOnScreen(model: LogModel, first: number, last: number): number {
    const layout = model.layout;
    const count = this.laneCount;
    if (
      count.layout !== layout ||
      count.first !== first ||
      count.last !== last ||
      count.rows !== layout.rowsDone
    ) {
      count.layout = layout;
      count.first = first;
      count.last = last;
      count.rows = layout.rowsDone;
      count.lanes = layout.lanesInWindow(first, last, this.laneEdges);
    }
    return count.lanes;
  }

  private transitionProgress(): number {
    if (!this.transition) return 1;
    const t = (performance.now() - this.transition.start) / TRANSITION_MS;
    if (t >= 1) {
      this.transition = undefined;
      this.ghostLayer.replaceChildren();
      return 1;
    }
    return easeOutCubic(Math.max(0, t));
  }

  private beginTransition(previous: LogModel, renames?: ReadonlyMap<string, string>): void {
    const from = new Map<string, { x: number; y: number }>();
    const h = this.rowHeight;
    const first = Math.floor(this.scrollTop / h);
    const last = Math.min(previous.rowCount - 1, first + Math.ceil(this.viewportHeight / h));
    const ghosts: HTMLElement[] = [];
    for (let row = first; row <= last; row++) {
      const sha = previous.sha(row);
      const y = row * h - this.scrollTop;
      const position = { x: this.laneX(previous.layout.nodeLane[row] ?? 0), y };
      from.set(sha, position);
      // A rewritten commit starts where its original was; for a squash that is the oldest of the
      // group (the lowest row), so the others fold down into it.
      const renamed = renames?.get(sha);
      if (renamed) from.set(renamed, position);
      const slot = this.slots.find((s) => s.row === row && !s.el.hidden);
      if (slot) {
        const ghost = slot.el.cloneNode(true) as HTMLDivElement;
        ghost.dataset.sha = sha;
        ghost.dataset.y = String(y);
        if (renamed) ghost.dataset.renamed = renamed;
        ghost.style.transform = `translateY(${y}px)`;
        ghosts.push(ghost);
      }
    }
    this.ghostLayer.replaceChildren(...ghosts);
    this.transition = {
      start: performance.now(),
      from,
      mode: this.options.animations === 'full' ? 'move' : 'fade',
    };
  }

  private laneX(lane: number): number {
    return GRAPH_PADDING + this.laneWidth / 2 + lane * this.laneWidth;
  }

  /** The visible rows' SHAs and state flags, computed once per frame for rows and painter. */
  private frameFirst = 0;
  private readonly frameShas: string[] = [];
  private frameFlags = new Uint16Array(256);

  private prepareFrame(model: LogModel, first: number, last: number): void {
    const count = Math.max(0, last - first + 1);
    if (this.frameFlags.length < count) this.frameFlags = new Uint16Array(count * 2);
    this.frameFirst = first;
    this.frameShas.length = count;
    for (let i = 0; i < count; i++) {
      const sha = model.sha(first + i);
      this.frameShas[i] = sha;
      this.frameFlags[i] = this.computeFlags(model, first + i, sha);
    }
  }

  private frameSha(model: LogModel, row: number): string {
    const index = row - this.frameFirst;
    return index >= 0 && index < this.frameShas.length ? this.frameShas[index]! : model.sha(row);
  }

  private rowFlags(model: LogModel, row: number): number {
    const index = row - this.frameFirst;
    return index >= 0 && index < this.frameShas.length
      ? this.frameFlags[index]!
      : this.computeFlags(model, row, model.sha(row));
  }

  private computeFlags(model: LogModel, row: number, sha: string): number {
    let flags = 0;
    if (this.selected.has(sha)) flags |= RowFlag.Selected;
    // The row whose card the pointer is on stays marked: the card is about it.
    if (row === this.hoverRow || (this.onCard && row === this.shown?.row)) flags |= RowFlag.Hovered;
    if (row === this.focusRow) flags |= RowFlag.Focused;
    if (model.isHeadSha(sha)) flags |= RowFlag.Head;
    const workingTree = row === 0 && model.hasWorkingTreeRow;
    if (workingTree) flags |= RowFlag.WorkingTree;
    if (row === this.dropRow) flags |= RowFlag.DropTarget;
    if (this.flashing?.has(sha)) flags |= RowFlag.Flash;
    // Selected rows stay legible even when they don't match.
    if (this.highlight && !workingTree && !(flags & RowFlag.Selected) && !this.highlight.shas.has(sha))
      flags |= RowFlag.Dimmed;
    return flags;
  }

  private ensureSlots(count: number): void {
    while (this.slots.length < count) {
      const row = el('div', styles.row!);
      row.setAttribute('role', 'row');
      const graph = el('div', styles.cell!);
      const message = el('div', `${styles.cell} ${styles.message}`);
      const refs = el('span', styles.refs!);
      const subject = el('span', styles.subject!);
      const quotes = el('span', styles.quotes!);
      const description = el('span', styles.description!);
      const descriptionText = el('span', styles.descriptionText!);
      description.append(descriptionText);
      message.append(refs, subject, quotes, description);
      const signature = el('div', `${styles.cell} ${styles.signature}`);
      const author = el('div', `${styles.cell} ${styles.author}`);
      const avatar = el('span', styles.avatar!);
      const authorName = el('span', styles.authorName!);
      author.append(avatar, authorName);
      const committer = el('div', `${styles.cell} ${styles.committer}`);
      const committerAvatar = el('span', styles.avatar!);
      const committerName = el('span', styles.committerName!);
      committer.append(committerAvatar, committerName);
      const date = el('div', `${styles.cell} ${styles.date}`);
      const committed = el('div', `${styles.cell} ${styles.committed}`);
      const sha = el('div', `${styles.cell} ${styles.sha}`);
      const files = el('div', `${styles.cell} ${styles.stats} ${styles.files}`);
      const fileCount = el('span', styles.count!);
      files.append(fileCount);
      const lines = el('div', `${styles.cell} ${styles.stats} ${styles.lines}`);
      const lineCounts = [
        el('span', `${styles.count} ${styles.countAdded}`),
        el('span', `${styles.count} ${styles.countRemoved}`),
      ] as const;
      lines.append(...lineCounts);
      const cells = { message, signature, author, committer, date, committed, sha, files, lines };
      row.append(graph, ...this.options.columns.order.map((id) => cells[id]));
      for (const cell of [graph, ...Object.values(cells)]) cell.setAttribute('role', 'gridcell');
      this.rowsLayer.append(row);
      this.slots.push({
        el: row,
        graph,
        refs,
        subject,
        quotes,
        description: descriptionText,
        avatar,
        authorName,
        committerAvatar,
        committerName,
        sha,
        fileCount,
        lineCounts,
        cells,
        row: -1,
        shownSha: '',
        shownMeta: false,
        shownVersion: -1,
        stateKey: -1,
        y: NaN,
        opacity: '',
      });
    }
  }

  private renderRows(model: LogModel, first: number, last: number, t: number): void {
    const h = this.rowHeight;
    const count = last >= first ? last - first + 1 : 0;
    this.ensureSlots(count + 1);
    const transition = this.transition;

    // Reuse slots that already show a row in the window, so unchanged rows keep their DOM.
    const byRow = new Map<number, Slot>();
    const free: Slot[] = [];
    for (const slot of this.slots) {
      if (slot.row >= first && slot.row <= last && !byRow.has(slot.row)) byRow.set(slot.row, slot);
      else free.push(slot);
    }
    for (let row = first; row <= last; row++) {
      let slot = byRow.get(row);
      if (!slot) {
        slot = free.pop()!;
        slot.row = row;
        slot.shownSha = '';
        slot.el.id = `${this.idPrefix}-r${row}`;
      }
      if (slot.el.hidden) slot.el.hidden = false;
      let y = row * h - this.scrollTop;
      let opacity = '';
      if (transition && t < 1) {
        const from = transition.from.get(this.frameSha(model, row));
        if (from && transition.mode === 'move') y = from.y + (y - from.y) * t;
        else if (!from) opacity = String(t);
      }
      if (y !== slot.y) {
        slot.el.style.transform = `translateY(${y}px)`;
        slot.y = y;
      }
      if (opacity !== slot.opacity) {
        slot.el.style.opacity = opacity;
        slot.opacity = opacity;
      }
      this.fillSlot(model, slot, row);
    }
    for (const slot of free) {
      if (!slot.el.hidden) slot.el.hidden = true;
      slot.row = -1;
    }
    // Screen readers follow the focused row while keyboard focus stays on the grid.
    const focused =
      this.focusRow >= first && this.focusRow <= last ? `${this.idPrefix}-r${this.focusRow}` : '';
    if (focused !== this.activeDescendant) {
      this.activeDescendant = focused;
      if (focused) this.root.setAttribute('aria-activedescendant', focused);
      else this.root.removeAttribute('aria-activedescendant');
    }

    // Ghosts of rows that disappeared fade out; rows that still exist hand over to real rows.
    // Rewritten commits glide toward the commit they became while fading.
    if (transition && t < 1) {
      for (const ghost of this.ghostLayer.children as HTMLCollectionOf<HTMLElement>) {
        const sha = ghost.dataset.sha!;
        const stillThere = model.rowOf(sha) >= 0;
        const target = ghost.dataset.renamed ? model.rowOf(ghost.dataset.renamed) : -1;
        if (target >= 0 && !stillThere && transition.mode === 'move') {
          const fromY = Number(ghost.dataset.y);
          const toY = target * h - this.scrollTop;
          ghost.style.transform = `translateY(${fromY + (toY - fromY) * t}px)`;
          ghost.style.opacity = String((1 - t) * (1 - t));
        } else ghost.style.opacity = stillThere ? '0' : String(1 - t);
      }
    }
  }

  private fillSlot(model: LogModel, slot: Slot, row: number): void {
    const flags = this.rowFlags(model, row);
    const state =
      flags &
      (RowFlag.Selected |
        RowFlag.Hovered |
        RowFlag.Focused |
        RowFlag.Dimmed |
        RowFlag.DropTarget |
        RowFlag.Flash);
    if (state !== slot.stateKey) {
      slot.stateKey = state;
      slot.el.classList.toggle(styles.dropTarget!, (flags & RowFlag.DropTarget) !== 0);
      slot.el.classList.toggle(styles.flash!, (flags & RowFlag.Flash) !== 0);
      slot.el.classList.toggle(styles.selected!, (flags & RowFlag.Selected) !== 0);
      slot.el.classList.toggle(styles.hover!, (flags & RowFlag.Hovered) !== 0);
      slot.el.classList.toggle(styles.focused!, (flags & RowFlag.Focused) !== 0);
      slot.el.classList.toggle(styles.dim!, (flags & RowFlag.Dimmed) !== 0);
      slot.el.setAttribute('aria-selected', String((flags & RowFlag.Selected) !== 0));
    }

    const sha = this.frameSha(model, row);
    const meta = model.metaOf(sha);
    if (slot.shownSha === sha && slot.shownMeta === !!meta && slot.shownVersion === this.contentVersion)
      return;
    slot.shownSha = sha;
    slot.shownMeta = !!meta;
    slot.shownVersion = this.contentVersion;
    slot.el.dataset.row = String(row);
    const label = this.diffLabels?.get(sha);
    if (label) slot.cells.message.dataset.diffLabel = label;
    else delete slot.cells.message.dataset.diffLabel;
    slot.el.setAttribute('aria-rowindex', String(row + 2));
    const source = model.sourceAt(row);
    if (source || slot.marker) this.fillMarker(slot, source);

    if (flags & RowFlag.WorkingTree) {
      this.fillWorkingTree(model, slot);
      return;
    }
    // The uncommitted changes, which the slot may have shown, have their counts after their words.
    if (slot.refs.previousSibling) slot.cells.message.prepend(slot.refs);
    slot.el.classList.toggle(styles.loading!, !meta);
    const found = this.search?.shas.has(sha) ? this.search.marks : undefined;
    // What a search matched is marked in the row's words; other commits that stand out are bold.
    const bold = !!this.highlight?.shas.has(sha) && this.highlight.shas !== this.search?.shas;
    slot.el.classList.toggle(styles.match!, bold);
    const person = meta && this.personLabel('author', meta.author);
    const quotes =
      found && meta
        ? rowQuotes(found, meta, {
            author: this.visible.includes('author') && person === meta.author,
            sha: this.visible.includes('sha'),
          })
        : [];
    const subject = meta && this.subjectWidth(slot, meta.subject, bold);
    const pills = this.fillRefs(
      model,
      slot,
      row,
      this.marks?.get(sha),
      subject === undefined ? undefined : subject + (quotes.length > 0 ? QUOTE_ROOM : 0),
      found,
    );
    this.fillWords(slot, meta?.subject ?? '', found, quotes, this.messageRoom() - pills);
    if (this.options.columns.description) slot.description.textContent = meta?.excerpt ?? '';
    const hashLength =
      this.widths.sha <= COLUMN_WIDTHS.sha
        ? 8
        : Math.max(8, Math.floor((this.widths.sha - 16) / this.textWidth('0', 400, 11, true)));
    fillMarked(slot.sha, shortSha(sha, hashLength), found?.matcher.hash(sha));
    slot.sha.title = sha;
    if (this.statsWanted !== 'none') this.fillStats(slot, model.statsOf(sha));
    if (this.signaturesWanted) this.fillSignature(slot, !!meta?.signed, model.signatureOf(sha));
    this.fillPerson(slot.avatar, slot.authorName, meta?.author, meta?.authorEmail, person);
    if (found && meta && person === meta.author)
      fillMarked(slot.authorName, meta.author, found.matcher.author(meta.author, meta.authorEmail).name);
    if (
      meta &&
      person === meta.author &&
      this.widths.author > COLUMN_WIDTHS.author &&
      meta.authorEmail &&
      this.textWidth(person, 400, this.subjectSize || 13) +
        this.textWidth(meta.authorEmail, 400, 12) +
        PERSON_CHROME +
        8 <=
        this.widths.author
    ) {
      const email = el('span', styles.email!);
      email.textContent = meta.authorEmail;
      slot.authorName.append(email);
    }
    this.fillDate(slot, 'date', meta?.authorTime);
    if (this.visible.includes('committer')) {
      // Blank where the author made the commit too: the others stand out.
      const other = meta && committedByOther(meta) ? meta : undefined;
      this.fillPerson(
        slot.committerAvatar,
        slot.committerName,
        other?.committer,
        other?.committerEmail,
        other && this.personLabel('committer', other.committer),
      );
    }
    if (this.visible.includes('committed')) this.fillDate(slot, 'committed', meta?.committerTime);
    slot.el.title = '';
  }

  /**
   * Writes a commit's subject with what a search matched in it marked, and after it the matches the
   * row does not show, quoted: each with an icon for where the words are from. `room`: the pixels
   * the pills leave. The first match always shows: where the subject is too long, what comes
   * before the match is cut, not the match.
   */
  private fillWords(
    slot: Slot,
    subject: string,
    found: SearchMarks | undefined,
    quotes: readonly RowQuote[],
    room: number,
  ): void {
    slot.subject.className = styles.subject!;
    const quoted = quotes.length > 0;
    const least = quoted ? Math.floor(Math.min(QUOTE_ROOM, room * 0.45)) : 0;
    const own = room - least - (quoted ? QUOTE_GAP : 0);
    const marks = found?.matcher.message(subject) ?? [];
    if (marks.length === 0) slot.subject.textContent = subject;
    else {
      const measure = (text: string) => this.subjectWidth(slot, text, false);
      const [start, end] = marks[0]!;
      const after = Math.min(measure(subject.slice(end)), SUBJECT_TAIL) + SUBJECT_SLACK;
      if (start > 0 && measure(subject.slice(0, end)) + after > own) {
        const lead = cutEnd(
          subject.slice(0, start),
          own - after - measure(subject.slice(start, end)),
          measure,
        );
        const cut = el('span', '');
        cut.setAttribute('aria-hidden', 'true');
        cut.textContent = '…';
        // Out of sight, not out of the text: a screen reader reads the subject whole.
        const rest = el('span', 'visually-hidden');
        rest.textContent = subject.slice(lead.length, start);
        slot.subject.replaceChildren(lead, cut, rest, ...markedNodes(subject, marks, start));
      } else fillMarked(slot.subject, subject, marks);
    }

    slot.el.toggleAttribute('data-quoted', quoted);
    if (!quoted) {
      if (slot.quotes.firstChild) slot.quotes.replaceChildren();
      return;
    }
    slot.quotes.style.minWidth = `${least}px`;
    const wide = Math.max(least, room - this.subjectWidth(slot, subject, false) - QUOTE_GAP);
    const beside = Math.min(quotes.length, Math.max(1, Math.floor(wide / QUOTE_ROOM)));
    slot.quotes.replaceChildren(...quotes.map((quote) => this.quoteElement(quote, wide / beside)));
  }

  /** A quote after a subject, `room` px wide: its first match shows whole, what follows gives way. */
  private quoteElement(quote: RowQuote, room: number): HTMLSpanElement {
    const element = el('span', styles.quote!);
    const place = el('span', 'visually-hidden');
    place.textContent = `${quote.place}: `;
    const words = el('span', quote.code ? `${styles.quoteText} ${styles.quoteCode}` : styles.quoteText!);
    const [start, end] = quote.marks[0] ?? [0, 0];
    const width = (text: string) =>
      quote.code ? this.textWidth(text, 400, CODE_SIZE, true) : this.textWidth(text, 400, QUOTE_SIZE);
    const rest = quote.rest ? this.textWidth(quote.rest, 400, QUOTE_SIZE) + QUOTE_GAP : 0;
    const spare = room - QUOTE_CHROME - rest - width(quote.text.slice(start, end));
    // What comes before the match has the room that what follows it leaves, and 40% at least.
    const lead = Math.max(spare * 0.4, spare - width(quote.text.slice(end)));
    let before = start;
    if (width(quote.text.slice(0, start)) > lead) {
      const ahead = [...quote.text.slice(0, start)].reverse().join('');
      before = cutEnd(ahead, lead, width).length;
    }
    const { text, marks } = around(quote, before, quote.text.length);
    fillMarked(words, text, marks);
    element.append(icon(quote.icon), place, words);
    if (quote.rest) {
      const more = el('span', styles.quoteRest!);
      more.textContent = quote.rest;
      element.append(more);
    }
    return element;
  }

  /** Keep a whole name whenever possible. A short label never changes the underlying identity. */
  private personLabel(id: 'author' | 'committer', name: string): string {
    if (!this.visible.includes(id) || this.compact.has(id)) return '';
    const room = this.widths[id] - PERSON_CHROME;
    const fits = (value: string) => this.textWidth(value, 400, this.subjectSize || 13) <= room;
    if (fits(name)) return name;
    const words = name.trim().split(/\s+/);
    if (words.length > 1) {
      const first = words[0]!;
      const short = `${first} ${Array.from(words[1]!)[0]}.`;
      if (fits(short)) return short;
      if (fits(first)) return first;
    }
    // A long single name has no natural break. CSS ellipsizes it beside the avatar.
    return name;
  }

  private fillPerson(avatar: HTMLElement, label: HTMLElement, name?: string, email = '', text = ''): void {
    const cell = label.parentElement!;
    label.textContent = text;
    if (name) {
      const identity = email ? `${name} <${email}>` : name;
      cell.setAttribute('aria-label', identity);
      cell.title = identity;
    } else {
      cell.removeAttribute('aria-label');
      cell.removeAttribute('title');
    }
    avatar.textContent = name === undefined ? '' : initials(name);
    avatar.style.background =
      name === undefined
        ? 'transparent'
        : avatarColor(stringHash(email.toLowerCase()), this.options.palette.kind);
  }

  private fillDate(slot: Slot, column: 'date' | 'committed', time: number | undefined): void {
    const cell = slot.cells[column];
    cell.removeAttribute('title');
    if (time === undefined) {
      cell.textContent = '';
      delete cell.dataset.time;
      return;
    }
    const width = this.widths[column];
    const room = width - 16;
    const fits = (label: string) => this.textWidth(label, 400, this.subjectSize || 13) <= room;
    const absolute = this.dates === 'absolute';
    let text = width > DAY_AND_TIME_WIDTH ? detailedDate(time) : '';
    if (!text || !fits(text))
      text = absolute || width >= DAY_AND_TIME_WIDTH ? dayAndTime(time) : relativeTime(time);
    if (this.compact.has(column) || !fits(text)) text = absolute ? shortDate(time) : shortTime(time);
    cell.textContent = fits(text) ? text : minimalDate(time);
    // The full date is formatted on hover (Intl formatting is too slow for every scrolled row).
    cell.dataset.time = String(time);
  }

  /**
   * The Signature cell of a commit: nothing unless it is signed; an outline until its signature is
   * checked, or when it cannot be; then what the signature is worth.
   */
  private fillSignature(slot: Slot, signed: boolean, status: SignatureStatus | undefined): void {
    const cell = slot.cells.signature;
    cell.removeAttribute('title');
    if (!signed) {
      cell.replaceChildren();
      cell.removeAttribute('aria-label');
      delete cell.dataset.tone;
      return;
    }
    const wording = status && describeSignature(status, 'commit');
    const tone = wording?.tone ?? 'unknown';
    if (cell.dataset.tone !== tone || !cell.firstChild) {
      cell.dataset.tone = tone;
      cell.replaceChildren(icon(SIGNATURE_ICONS[tone]));
    }
    cell.setAttribute('aria-label', wording?.text ?? SIGNATURE_UNCHECKED);
  }

  /**
   * The Files and Lines cells of a commit: how many files it changed, and its lines added and
   * removed, which meet in the middle with a bar under each (see linesBarWidth). Counts are
   * shortened ("1.4K"); a skeleton shows until they are read. `stats` 'none': a row without any (the
   * uncommitted changes).
   */
  private fillStats(slot: Slot, stats: CommitStats | undefined | 'none'): void {
    const known = stats === 'none' ? undefined : stats;
    const { files, lines } = slot.cells;
    // Their exact counts are worded on hover (see titleStats).
    files.removeAttribute('title');
    lines.removeAttribute('title');
    const total = known && known.added + known.modified + known.removed;
    files.classList.toggle(styles.statsLoading!, stats === undefined);
    slot.fileCount.textContent = total === undefined ? '' : this.countLabel(total, this.widths.files - 16);
    slot.fileCount.classList.toggle(styles.countNone!, total === 0);

    const [added, removed] = slot.lineCounts;
    const counted = known?.lines;
    const noLines = !!counted && counted.added + counted.removed === 0;
    lines.classList.toggle(styles.statsLoading!, stats !== 'none' && !counted);
    this.fillLines(added, '+', counted?.added ?? 0);
    this.fillLines(removed, '\u2212', counted?.removed ?? 0);
    if (noLines) added.textContent = counted.binary > 0 ? 'binary' : '0';
    added.classList.toggle(styles.countNone!, noLines);
  }

  private countLabel(count: number, room: number): string {
    if (count < 1000) return String(count);
    const exact = count.toLocaleString();
    return this.textWidth(exact, 400, 12) <= room ? exact : compactCount(count);
  }

  /** A count of lines over its bar; nothing for none. */
  private fillLines(cell: HTMLElement, sign: string, count: number): void {
    cell.textContent = count > 0 ? `${sign}${this.countLabel(count, (this.widths.lines - 20) / 2 - 10)}` : '';
    cell.style.setProperty('--lf-bar', `${linesBarWidth(count)}px`);
  }

  /** Shows a row's repository: a stripe in its color, its name on hover and for screen readers. */
  private fillMarker(slot: Slot, source: RowSource | undefined): void {
    let marker = slot.marker;
    if (!marker) {
      marker = el('span', styles.repoMarker!);
      marker.setAttribute('aria-hidden', 'true');
      slot.graph.append(marker);
      slot.marker = marker;
    }
    marker.hidden = !source;
    if (!source) {
      slot.graph.removeAttribute('aria-label');
      return;
    }
    marker.style.setProperty('--lf-repo', repoColor(source.colorIndex, this.options.palette.kind));
    // A view of cards names the repository in the commit's card.
    if (this.cards) marker.removeAttribute('title');
    else marker.title = source.name;
    slot.graph.setAttribute('aria-label', source.name);
  }

  private fillWorkingTree(model: LogModel, slot: Slot): void {
    slot.el.classList.remove(styles.loading!);
    // What the row is comes first and shows whole; the counts have what is left.
    slot.subject.className = `${styles.subject} ${styles.wipSubject}`;
    slot.subject.textContent = UNCOMMITTED;
    slot.subject.after(slot.refs);
    const room = this.messageRoom() - this.subjectWidth(slot, UNCOMMITTED, false);
    slot.refs.replaceChildren(
      ...this.changeCounts(model.workingTree, room).map(({ text, tone, title }) => {
        const chip = el('span', `${styles.wipChip} ${tone}`);
        chip.textContent = text;
        if (title) chip.title = title;
        return chip;
      }),
    );
    slot.quotes.replaceChildren();
    slot.el.removeAttribute('data-quoted');
    slot.description.textContent = '';
    // Dragging them is not something a row says by itself.
    slot.el.title =
      'Select this row, then drag it onto a commit to amend that commit with the staged changes';
    this.fillPerson(slot.avatar, slot.authorName);
    this.fillPerson(slot.committerAvatar, slot.committerName);
    this.fillSignature(slot, false, undefined);
    for (const cell of [slot.cells.date, slot.cells.committed]) {
      cell.textContent = 'now';
      cell.removeAttribute('title');
      delete cell.dataset.time;
    }
    slot.sha.textContent = '';
    slot.sha.removeAttribute('title');
    this.fillStats(slot, 'none');
  }

  /**
   * The uncommitted changes counted, for `room` px: each kind where that fits; else what a commit
   * would take now and what it would not; and where even that could not be read, all in one number.
   */
  private changeCounts(tree: LogModel['workingTree'], room: number): ChangeCount[] {
    if (!tree) return [];
    const { conflicted, staged, unstaged, untracked, settled = 0 } = tree;
    const some = (count: number, label: string, tone: string): ChangeCount[] =>
      count > 0 ? [{ text: `${count} ${label}`, tone }] : [];
    const ready = [
      ...some(conflicted, 'conflicted', styles.wipConflicted!),
      ...some(staged, 'staged', styles.wipStaged!),
      ...some(settled, 'resolved', styles.wipStaged!),
    ];
    const rest = [
      ...some(unstaged, 'modified', styles.wipModified!),
      ...some(untracked, 'untracked', styles.wipUntracked!),
    ];
    const kinds = [...ready, ...rest];
    const width = kinds.reduce(
      (sum, { text }) => sum + this.textWidth(text, 400) + CHIP_CHROME + PILL_GAP,
      0,
    );
    if (width <= room) return kinds;
    const named = (counts: readonly ChangeCount[]) => counts.map(({ text }) => text).join(', ');
    const short =
      rest.length > 1
        ? [...ready, { text: `${unstaged + untracked} not staged`, tone: rest[0]!.tone, title: named(rest) }]
        : kinds;
    if (short.length * (CHIP_LEAST + PILL_GAP) <= room) return short;
    const tone = conflicted > 0 ? styles.wipConflicted! : '';
    return [
      { text: String(conflicted + staged + unstaged + untracked + settled), tone, title: named(kinds) },
    ];
  }

  /**
   * Fills a row's pills. `subject` is the width its words need (undefined while the commit's
   * text is still on its way): the pills may take the room short ones leave. The branch or tag a
   * search `found` the commit by is marked. Returns the width the pills take.
   */
  private fillRefs(
    model: LogModel,
    slot: Slot,
    row: number,
    status: RowMark | undefined,
    subject: number | undefined,
    found?: SearchMarks,
  ): number {
    slot.refs.replaceChildren();
    const refs = model.refsAt(row) ?? [];
    const color = this.colors[model.layout.nodeColor[row] ?? 0] ?? this.colors[0]!;
    const remotesShown = new Set<string>();
    const pills: HTMLElement[] = [];
    const add = (pill: HTMLElement, target: PillTarget) => {
      this.pillTargets.set(pill, target);
      pills.push(pill);
    };
    const detachedHead = model.isDetachedHead(row);
    if (detachedHead) {
      const pill = this.pill('HEAD', 'git-commit', `${styles.pill} ${styles.pillHead}`, color);
      this.fillHead(pill, color);
      pill.title = 'HEAD (detached)';
      add(pill, { kind: 'head' });
    }
    for (const ref of refs) {
      if (ref.kind === 'branch') {
        const cls = `${styles.pill} ${ref.isHead ? styles.pillHead : ''}`;
        const pill = this.pill(ref.short, ref.isHead ? 'check' : 'git-branch', cls, color);
        if (ref.isHead) this.fillHead(pill, color);
        // A local branch and its upstream on the same commit collapse into one pill.
        const upstream = ref.upstream
          ? refs.find((r) => r.kind === 'remote' && r.short === ref.upstream)
          : undefined;
        if (upstream) {
          remotesShown.add(upstream.short);
          pill.classList.add(styles.pillTracking!);
          const badge = el('span', styles.pillUpstream!);
          badge.append(icon('cloud'));
          pill.append(badge);
          pill.title = `${ref.short} (in sync with ${upstream.short})`;
        } else {
          const ahead = ref.ahead ?? 0;
          const behind = ref.behind ?? 0;
          pill.title = branchTooltip(ref);
          if (ahead || behind) {
            const badge = el('span', styles.pillUpstream!);
            if (ahead) badge.append(syncMark('up', ahead));
            if (behind) badge.append(syncMark('down', behind));
            pill.append(badge);
          }
        }
        this.wirePill(pill, ref);
        add(pill, { kind: 'ref', ref, upstream });
      } else if (ref.kind === 'remote' && !remotesShown.has(ref.short)) {
        // With one remote, its name says nothing the cloud doesn't: the pill leaves it off (but for
        // its HEAD, which would read as the repository's own).
        const remote = soleRemote(model);
        const name =
          remote && ref.short.startsWith(`${remote}/`) && ref.short !== `${remote}/HEAD`
            ? ref.short.slice(remote.length + 1)
            : ref.short;
        const pill = this.pill(name, 'cloud', `${styles.pill} ${styles.pillRemote}`, color);
        pill.title = `${ref.short} (remote-tracking branch)`;
        this.wirePill(pill, ref);
        add(pill, { kind: 'ref', ref });
      } else if (ref.kind === 'tag') {
        const pill = this.pill(ref.short, 'tag', `${styles.pill} ${styles.pillTag}`, color);
        pill.title = `${ref.annotated ? 'Annotated tag' : 'Tag'} ${ref.short}`;
        // Not pushed yet, or a remote has another of its name: as a branch's pill shows ↑.
        const mark = tagMark(ref);
        if (mark) {
          const badge = el('span', styles.pillUpstream!);
          if (mark.kind === 'onlyHere') badge.append(syncMark('up'));
          else badge.append(icon('warning'));
          pill.append(badge);
          pill.title += ` · ${mark.title}`;
        }
        this.wirePill(pill, ref);
        add(pill, { kind: 'ref', ref });
      }
    }
    // The stashes made here have a pill of their own kind, after the refs' (it always shows), and a
    // status chip (a rebase's progress, a bisect verdict) comes first: the refs get what is left.
    const stashed = this.stashes?.get(slot.shownSha);
    const stashPill = stashed ? this.stashPill(slot.shownSha, stashed) : undefined;
    const chip = status && this.markChip(status);
    // Written as a number, the stashes take less than in words: what that saves is the subject's.
    const saved = stashed
      ? this.textWidth(stashWords(stashed), 400) - this.textWidth(String(stashed.count), 400)
      : 0;
    const others =
      (stashPill ? this.pillWidth(stashPill) + PILL_GAP : 0) +
      (status ? this.textWidth(status.label, 600, 10) + MARK_CHROME + PILL_GAP : 0);
    const budget = this.refsBudget(subject, saved) - others;
    const { shown, width } = this.fitPills(pills, budget);
    const matches = (pill: HTMLElement) => {
      const target = this.pillTargets.get(pill);
      return (
        !!found &&
        target?.kind === 'ref' &&
        [target.ref, target.upstream].some((ref) => ref && found.matcher.ref(ref.short))
      );
    };
    if (chip) slot.refs.append(chip);
    if (shown < pills.length) {
      const more = el('span', `${styles.pill} ${styles.pillMore}`);
      more.textContent = `+${pills.length - shown}`;
      more.title = pills
        .slice(shown)
        .map((p) => p.title)
        .join('\n');
      const targets = pills.slice(shown).map((pill) => this.pillTargets.get(pill)!);
      this.pillTargets.set(more, { kind: 'more', pills: targets });
      this.wireMore(more, slot.shownSha, targets);
      more.classList.toggle(styles.pillFound!, pills.slice(shown).some(matches));
      slot.refs.append(...pills.slice(0, shown), more);
    } else slot.refs.append(...pills);
    if (stashPill) slot.refs.append(stashPill);
    if (found) for (const pill of pills) pill.classList.toggle(styles.pillFound!, matches(pill));
    // Where the view shows a card by each pill: no tooltip besides.
    if (this.cards)
      for (const pill of slot.refs.children) if (this.pillTargets.has(pill)) pill.removeAttribute('title');
    return width + others;
  }

  /**
   * Fits a row's pills into `budget` px, in their order (the current branch's first): as many as
   * can have at least their readable least (see pillLeast; the first always shows), keeping room
   * for "+N" when some are left over. The room left goes to the first pill, then to the others in
   * turn; a pill given less than its name needs shows the name cut (see cutName). Returns how
   * many show, and the width they take.
   */
  private fitPills(
    pills: readonly HTMLElement[],
    budget: number,
  ): { readonly shown: number; readonly width: number } {
    const natural = pills.map((pill) => Math.min(this.pillWidth(pill), PILL_MAX_WIDTH));
    const least = pills.map((pill, index) => Math.min(natural[index]!, this.pillLeast(pill)));
    const moreWidth = MORE_PILL_WIDTH + PILL_GAP;
    let shown = 0;
    let used = 0;
    while (shown < pills.length && shown < this.pillLimit) {
      const more = shown + 1 < pills.length ? moreWidth : 0;
      if (shown > 0 && used + least[shown]! + more > budget) break;
      used += least[shown]! + PILL_GAP;
      shown++;
    }
    if (shown < pills.length) used += moreWidth;
    let spare = budget - used;
    for (let index = 0; index < shown; index++) {
      const pill = pills[index]!;
      const width = least[index]! + Math.max(0, Math.min(spare, natural[index]! - least[index]!));
      spare -= width - least[index]!;
      used += width - least[index]!;
      // CSS keeps each pill between its least and its share: should the estimates be short of the
      // room the row has, the pills give way (the current branch's last) instead of being cut off.
      // A pill with all the room its name needs keeps it, as its text measures on screen.
      pill.style.minWidth = `${Math.floor(least[index]!)}px`;
      const label = pill.querySelector<HTMLElement>(`.${styles.pillText}`);
      if (!label || width >= this.pillWidth(pill) - 0.5) continue;
      pill.style.maxWidth = `${Math.ceil(width) + 1}px`;
      const name = label.textContent ?? '';
      const room = width - (this.pillWidth(pill) - this.textWidth(name, pillWeight(pill)));
      label.textContent = cutName(name, room, (text) => this.textWidth(text, pillWeight(pill)));
    }
    return { shown, width: used };
  }

  /** The pill of the stashes made on a commit: one pill, with their number. */
  private stashPill(sha: string, stashed: StashMark): HTMLSpanElement {
    const pill = el('span', `${styles.pill} ${styles.pillStash}`);
    const label = el('span', styles.pillText!);
    label.textContent = String(stashed.count);
    pill.append(icon('git-stash'), label);
    // In words for those who do not see the icon.
    pill.setAttribute('role', 'img');
    pill.setAttribute('aria-label', stashWords(stashed));
    pill.title = stashed.title;
    pill.dataset.lfKey = `stash ${sha}`;
    this.pillTargets.set(pill, { kind: 'stash', stash: stashed });
    pill.addEventListener('click', (event) => this.callbacks.onStashClick?.(sha, event));
    // A right click opens the stash's menu, not its commit's.
    pill.addEventListener('contextmenu', (event) => {
      if (!this.callbacks.onStashClick) return;
      event.preventDefault();
      event.stopPropagation();
      this.forgetHover();
      this.callbacks.onStashClick(sha, event);
    });
    return pill;
  }

  /**
   * Pixels the pills of a row may take: all the room its subject (`subject` px wide) leaves, and
   * where that is short, up to 62% of the message column and never so much that the subject has
   * less than SUBJECT_ROOM (the first pill still shows, at its least). `saved`: what a cut subject
   * has besides.
   */
  private refsBudget(subject: number | undefined, saved: number): number {
    const message = this.messageRoom();
    const least = Math.min(message * 0.62, message - SUBJECT_ROOM) - saved;
    return Math.max(0, least, subject === undefined ? 0 : message - subject - SUBJECT_SLACK);
  }

  /** Pixels the message column has for a commit's pills and words. */
  private messageRoom(): number {
    let columns = this.graphWidth;
    for (const id of this.visible) if (id !== 'message') columns += this.widths[id];
    return this.viewportWidth - columns - MESSAGE_PADDING;
  }

  /** The width a row's subject needs, in its type (bold where its commit is to stand out). */
  private subjectWidth(slot: Slot, subject: string, bold: boolean): number {
    if (!subject) return 0;
    this.subjectSize ||= parseFloat(getComputedStyle(slot.subject).fontSize) || 13;
    return this.textWidth(subject, bold ? 600 : 400, this.subjectSize);
  }

  private readonly textWidths = new Map<string, number>();
  /** The subjects' font size (px), read once it is needed. */
  private subjectSize = 0;
  private measureContext: CanvasRenderingContext2D | null | undefined;
  private measureFont = '';
  private codeFont = '';

  /** Width of a text in the pills' type (or that of `code`), at `weight` and `size`, cached. */
  private textWidth(text: string, weight: number, size = 11, code = false): number {
    const key = `${code ? 'code ' : ''}${weight} ${size} ${text}`;
    let width = this.textWidths.get(key);
    if (width === undefined) {
      this.measureContext ??= document.createElement('canvas').getContext('2d');
      if (this.measureContext) {
        const style = getComputedStyle(this.root);
        this.measureFont ||= style.fontFamily;
        if (code) this.codeFont ||= style.getPropertyValue('--lf-mono').trim();
        this.measureContext.font = `${weight} ${size}px ${code ? this.codeFont : this.measureFont}`;
        width = this.measureContext.measureText(text).width;
      } else width = text.length * size * 0.6;
      if (this.textWidths.size > 4000) this.textWidths.clear();
      this.textWidths.set(key, width);
    }
    return width;
  }

  /** A pill's width as it comes: its name, icon, padding, border and badge (not the gap after it). */
  private pillWidth(pill: HTMLElement): number {
    if (pill.classList.contains(styles.pillMore!)) return MORE_PILL_WIDTH;
    const label = pill.querySelector(`.${styles.pillText}`);
    return this.textWidth(label?.textContent ?? '', pillWeight(pill)) + PILL_CHROME + this.badgeWidth(pill);
  }

  /** The least a pill is cut to: its icon, badge and the first four characters of its name. */
  private pillLeast(pill: HTMLElement): number {
    if (pill.classList.contains(styles.pillStash!)) return this.pillWidth(pill);
    const name = pill.querySelector(`.${styles.pillText}`)?.textContent ?? '';
    const short = name.length > 6 ? `${name.slice(0, 4)}…` : name;
    return this.textWidth(short, pillWeight(pill)) + PILL_CHROME + this.badgeWidth(pill);
  }

  /** Width of a pill's badge (in sync, ahead and behind, a tag's warning), with its gap. */
  private badgeWidth(pill: HTMLElement): number {
    const badge = pill.querySelector(`.${styles.pillUpstream}`);
    if (!badge) return 0;
    let width = BADGE_CHROME + 2 * Math.max(0, badge.children.length - 1);
    // An icon is as wide as its 12px glyph; an arrow and its count, 8px and the digits.
    for (const part of badge.children)
      width += part.classList.contains('codicon') ? 12 : 8 + this.textWidth(part.textContent ?? '', 600, 10);
    return width;
  }

  /** A status chip on a row (a rebase's progress, a bisect verdict). */
  private markChip(mark: RowMark): HTMLSpanElement {
    const chip = el('span', `${styles.mark} ${styles[`mark-${mark.tone}`] ?? ''}`);
    chip.append(icon(mark.icon), mark.label);
    if (mark.title) chip.title = mark.title;
    return chip;
  }

  private pill(text: string, iconName: string, className: string, color: string): HTMLSpanElement {
    const pill = el('span', className);
    pill.style.setProperty('--c', color);
    const label = el('span', styles.pillText!);
    label.textContent = text;
    pill.append(icon(iconName), label);
    return pill;
  }

  /** Fills the pill of what is checked out, on a lane of `color`, so that its text can be read. */
  private fillHead(pill: HTMLElement, color: string): void {
    const { fill, text } = pillFill(drawnColor(color), this.options.palette.kind);
    pill.style.setProperty('--lf-pill-fill', fill);
    pill.style.setProperty('--lf-pill-on', text);
  }

  private paint(model: LogModel, first: number, last: number, t: number): void {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.ceil(this.graphWidth) + 4;
    const height = Math.ceil(this.viewportHeight);
    if (this.canvas.width !== width * dpr || this.canvas.height !== height * dpr) {
      this.canvas.width = width * dpr;
      this.canvas.height = height * dpr;
      this.canvas.style.width = `${width}px`;
      this.canvas.style.height = `${height}px`;
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const transition = this.transition;
    const h = this.rowHeight;
    paintGraph({
      ctx: this.ctx,
      width,
      height,
      scrollTop: this.scrollTop,
      first,
      last,
      geometry: { rowHeight: h, laneWidth: this.laneWidth, originX: GRAPH_PADDING + this.laneWidth / 2 },
      layout: model.layout,
      topology: model.topology,
      colors: this.colors,
      curved: this.options.curved,
      background: this.background,
      accent: this.accent,
      rowFlags: (row) => this.rowFlags(model, row),
      nodePosition:
        transition && t < 1 && transition.mode === 'move'
          ? (row) => {
              const from = transition.from.get(this.frameSha(model, row));
              if (!from) return undefined;
              const x = this.laneX(model.layout.nodeLane[row] ?? 0);
              const y = row * h + h / 2 - this.scrollTop;
              return { x: from.x + (x - from.x) * t, y: from.y + h / 2 + (y - from.y - h / 2) * t };
            }
          : undefined,
    });
    if (transition && t < 1) this.canvas.style.opacity = String(0.35 + 0.65 * t);
    else this.canvas.style.opacity = '';
  }

  private renderScrollbar(model: LogModel): void {
    const rows = model.rowCount;
    const total = rows * this.rowHeight;
    const track = this.viewportHeight;
    // Markers stand for places along the scroll range: with nothing to scroll every row is in
    // view, and markers spread over the track would sit beside the wrong rows.
    const scrolls = total > track && track > 0;
    this.thumb.hidden = !scrolls;
    this.markers.hidden = !scrolls;
    if (!scrolls) return;
    const size = Math.max(24, (track / total) * track);
    const top = (this.scrollTop / (total - track)) * (track - size);
    this.thumb.style.height = `${size}px`;
    this.thumb.style.transform = `translateY(${top}px)`;
    // Markers only change when rows, refs, selection or matches change — not on every frame.
    const key = `${rows}:${model.layout.rowsDone === rows}:${model.refsVersion}:${track}:${this.selectionVersion}:${this.highlightRows?.size ?? -1}`;
    if (key === this.markersKey) return;
    this.markersKey = key;
    const dpr = window.devicePixelRatio || 1;
    const width = 12;
    this.markers.width = width * dpr;
    this.markers.height = Math.max(1, track * dpr);
    this.markers.style.width = `${width}px`;
    this.markers.style.height = `${track}px`;
    const ctx = this.markers.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, track);
    if (rows === 0) return;
    const yOf = (row: number) => Math.min(track - 2, (row / rows) * track);
    const colorOf = (row: number) => this.colors[model.layout.nodeColor[row] ?? 0] ?? this.colors[0]!;
    // Branch tips in their lane color, matches and selection in theme colors, HEAD widest.
    for (const ref of model.refs.refs) {
      if (ref.kind !== 'branch') continue;
      const row = model.tipRows.get(ref.target);
      if (row === undefined || row >= rows) continue;
      ctx.fillStyle = colorOf(row);
      ctx.fillRect(width - 5, yOf(row), 4, 2);
    }
    if (this.highlightRows) {
      ctx.fillStyle = this.findMatch;
      for (const row of this.highlightRows.values()) if (row < rows) ctx.fillRect(1, yOf(row), 5, 2);
    }
    ctx.fillStyle = this.accent;
    for (const row of this.selected.values()) if (row < rows) ctx.fillRect(1, yOf(row), 10, 2);
    for (const sha of model.headShas()) {
      const head = model.tipRows.get(sha);
      if (head === undefined || head >= rows) continue;
      ctx.fillStyle = colorOf(head);
      ctx.fillRect(0, yOf(head) - 1, width, 3);
    }
  }

  private selectionVersion = 0;
  /** Rows of highlighted (matching) commits, resolved in one pass when the highlight is set. */
  private highlightRows: Map<string, number> | undefined;

  private renderStatus(model: LogModel): void {
    let text = '';
    if (model.phase === 'opening') text = 'Loading history…';
    else if (model.phase === 'streaming')
      text = `Loading history… ${model.topology.rowCount.toLocaleString()} commits`;
    else if (model.phase === 'error') text = `Could not load history: ${model.error ?? 'unknown error'}`;
    if (this.status.textContent !== text) this.status.textContent = text;
    this.status.hidden = text === '';

    // Nothing to show: say why, in the middle of the graph.
    const empty = model.phase === 'ready' && model.rowCount === 0;
    let title = '';
    let detail = '';
    if (empty && this.emptyOverride) {
      title = this.emptyOverride.title;
      detail = this.emptyOverride.detail;
    } else if (empty && model.refs.head.unborn && model.refs.refs.length === 0) {
      title = 'No commits yet';
      detail = 'Add or change files: they show up here as uncommitted changes, ready for the first commit.';
    } else if (empty && model.refs.head.unborn) {
      title = 'No commits on this branch yet';
      detail = 'Its first commit will show up here. Other branches are in the “All” view.';
    } else if (empty) {
      title = 'No commits in this view';
      detail = 'Nothing this view shows has commits. Change what it shows from the toolbar.';
    }
    if (this.emptyTitle.textContent !== title) this.emptyTitle.textContent = title;
    if (this.emptyText.textContent !== detail) this.emptyText.textContent = detail;
    this.emptyActions.hidden = !(empty && this.emptyOverride?.actions?.length);
    this.emptyNote.hidden = !empty;
  }

  // ---- interaction --------------------------------------------------------------------------

  private attachEvents(): void {
    this.body.addEventListener(
      'wheel',
      (event) => {
        if (event.ctrlKey) return; // pinch zoom
        event.preventDefault();
        this.forgetHover();
        const unit = event.deltaMode === 1 ? this.rowHeight : event.deltaMode === 2 ? this.viewportHeight : 1;
        const delta = event.deltaY * unit;
        // Mouse wheels (big discrete steps) glide; trackpads (small deltas) track 1:1.
        const smooth = Math.abs(delta) >= 50 && this.options.animations !== 'off';
        this.scrollTo(this.scrollTarget + delta, smooth);
      },
      { passive: false },
    );

    this.rowsLayer.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    this.rowsLayer.addEventListener('pointermove', (event) => this.onPointerMove(event));
    this.rowsLayer.addEventListener('pointerup', (event) => this.endDrag(event));
    this.rowsLayer.addEventListener('pointercancel', (event) => this.endDrag(event));
    this.rowsLayer.addEventListener('pointerleave', () => this.setHover(-1));
    this.rowsLayer.addEventListener('pointerover', (event) => this.titleCell(event));
    this.rowsLayer.addEventListener('dblclick', (event) => {
      const row = this.rowFromEvent(event);
      if (row >= 0) this.callbacks.onOpen(row);
    });
    this.rowsLayer.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const row = this.rowFromEvent(event);
      if (row < 0 || !this.model) return;
      if (!this.selected.has(this.model.sha(row))) this.selectSingle(row);
      this.callbacks.onContextMenu(row, this.selectionAt(event.clientX, event.clientY));
    });

    this.root.addEventListener('keydown', (event) => this.onKeyDown(event));

    // Column headings: a menu of the columns, dragged sideways to move, and keys of their own.
    this.header.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-column]');
      const column = cell?.dataset.column;
      // Beside the headings (over the lanes) the menu is about all of them.
      this.openColumnsMenu(isColumnId(column) ? column : undefined, {
        x: event.clientX,
        y: event.clientY,
        about: cell ?? this.header,
      });
    });
    // A click leaves focus where it was (the rows): Tab reaches the headings.
    this.header.addEventListener('mousedown', (event) => event.preventDefault());
    this.header.addEventListener('pointerdown', (event) => this.onHeaderPointerDown(event));
    this.header.addEventListener('keydown', (event) => this.onHeaderKeyDown(event));

    this.thumb.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.thumb.setPointerCapture(event.pointerId);
      this.thumb.classList.add(styles.dragging!);
      const startY = event.clientY;
      const startScroll = this.scrollTop;
      const move = (e: PointerEvent) => {
        const total = (this.model?.rowCount ?? 0) * this.rowHeight;
        const track = this.viewportHeight;
        const size = Math.max(24, (track / Math.max(total, 1)) * track);
        const ratio = (total - track) / Math.max(1, track - size);
        this.scrollTo(startScroll + (e.clientY - startY) * ratio, false);
      };
      const up = () => {
        this.thumb.classList.remove(styles.dragging!);
        this.thumb.removeEventListener('pointermove', move);
        this.thumb.removeEventListener('pointerup', up);
        this.thumb.removeEventListener('pointercancel', up);
        this.thumb.removeEventListener('lostpointercapture', up);
      };
      this.thumb.addEventListener('pointermove', move);
      this.thumb.addEventListener('pointerup', up);
      // A pointer taken away (touch turned into a gesture, capture lost) ends the drag as well.
      this.thumb.addEventListener('pointercancel', up);
      this.thumb.addEventListener('lostpointercapture', up);
    });
    this.scrollbar.addEventListener('pointerdown', (event) => {
      if (event.target === this.thumb || !this.model) return;
      // Click on the track: jump to that point of history.
      const rect = this.scrollbar.getBoundingClientRect();
      const ratio = (event.clientY - rect.top) / rect.height;
      this.scrollTo(ratio * this.model.rowCount * this.rowHeight - this.viewportHeight / 2, true);
    });
  }

  /**
   * Words what a pointed-at cell shows in short: a date, the counts of files and lines, a signature
   * (too slow to format for every row).
   * Where the view shows commits' cards, only on a selected row: another row's card says it.
   */
  private titleCell(event: Event): void {
    const cell = (event.target as HTMLElement).closest<HTMLElement>(
      `.${styles.date}, .${styles.committed}, .${styles.stats}, .${styles.signature}`,
    );
    const row = Number(cell?.closest<HTMLElement>('[data-row]')?.dataset.row ?? -1);
    if (!cell || !this.model || row < 0 || row >= this.model.rowCount) return;
    if (this.cards && !this.selected.has(this.model.sha(row))) {
      cell.removeAttribute('title');
      return;
    }
    if (cell.title) return;
    if (cell.dataset.time) {
      cell.title = absoluteTime(Number(cell.dataset.time));
      return;
    }
    if (cell.classList.contains(styles.signature!)) {
      const status = this.model.signatureOf(this.model.sha(row));
      const wording = status && describeSignature(status, 'commit');
      if (cell.dataset.tone)
        cell.title = wording ? `${wording.text}. ${wording.detail}` : SIGNATURE_UNCHECKED;
      return;
    }
    const stats = this.model.statsOf(this.model.sha(row));
    if (!stats) return;
    const merge = this.model.isMerge(row);
    const text = cell.classList.contains(styles.files!)
      ? filesChangedText(stats, merge)
      : stats.lines && linesChangedText(stats.lines, merge);
    if (text) cell.title = text;
  }

  private openColumnsMenu(column: ColumnId | undefined, anchor: MenuAnchor): void {
    this.forgetHover();
    this.callbacks.onColumnsMenu?.(column, anchor);
  }

  /** Keys on a focused heading: arrows move between headings, Alt+arrows move the column. */
  private onHeaderKeyDown(event: KeyboardEvent): void {
    const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-column]');
    const column = cell?.dataset.column;
    if (!cell || !isColumnId(column)) return;
    const visible = this.visible;
    const index = visible.indexOf(column);
    const focusAt = (at: number) => {
      const next = visible[Math.max(0, Math.min(visible.length - 1, at))];
      if (!next) return;
      this.setHeaderFocus(next);
      this.headerCells[next].focus();
    };
    const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    if (horizontal && event.altKey) {
      const next = shiftColumn(this.options.columns, column, event.key === 'ArrowLeft' ? -1 : 1, visible);
      if (next) this.callbacks.onColumnsChange?.(next);
    } else if (horizontal && event.shiftKey && resizable(column)) {
      const current = this.widths[column];
      const grow = event.key === 'ArrowRight';
      const next =
        grow && (column === 'author' || column === 'committer')
          ? Math.max(NAME_WIDTH, current + 16)
          : current + (grow ? 16 : -16);
      this.setWidth(column, next);
    } else if (horizontal) focusAt(index + (event.key === 'ArrowLeft' ? -1 : 1));
    else if (event.key === 'Home') focusAt(0);
    else if (event.key === 'End') focusAt(visible.length - 1);
    // Down to the rows again.
    else if (event.key === 'ArrowDown' || event.key === 'Escape') this.focus();
    else if (
      event.key === 'Enter' ||
      event.key === ' ' ||
      event.key === 'ContextMenu' ||
      (event.key === 'F10' && event.shiftKey)
    )
      this.openColumnsMenu(column, cell);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }

  /** A press on a heading: dragged sideways, it moves its column where it is dropped. */
  private onHeaderPointerDown(event: PointerEvent): void {
    const cell = (event.target as HTMLElement).closest<HTMLElement>('[data-column]');
    const column = cell?.dataset.column;
    if (event.button !== 0 || !cell || !isColumnId(column) || !this.callbacks.onColumnsChange) return;
    this.columnDrag?.stop();
    const startX = event.clientX;
    const pointerId = event.pointerId;
    let active = false;
    let bounds = { min: 0, max: 0 };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (!active) {
        if (Math.abs(e.clientX - startX) < DRAG_THRESHOLD) return;
        active = true;
        // The heading follows the pointer between the lanes' heading and the header's end.
        const header = this.header.getBoundingClientRect();
        const rect = cell.getBoundingClientRect();
        bounds = {
          min: header.left + this.graphWidth - rect.left,
          max: header.right - rect.right,
        };
        cell.classList.add(styles.headerDragged!);
        this.root.classList.add(styles.columnsDragging!);
        this.forgetHover();
      }
      const dx = Math.max(bounds.min, Math.min(bounds.max, e.clientX - startX));
      cell.style.transform = `translateX(${dx}px)`;
      this.showColumnDrop(this.columnDropAt(column, e.clientX));
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      const target = active ? this.columnDropAt(column, e.clientX) : undefined;
      stop();
      if (target) this.callbacks.onColumnsChange?.(moveColumn(this.options.columns, column, target.before));
    };
    const cancel = (e: PointerEvent) => {
      if (e.pointerId === pointerId) stop();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !active) return;
      e.preventDefault();
      e.stopPropagation();
      stop();
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, true);
      cell.classList.remove(styles.headerDragged!);
      cell.style.transform = '';
      this.root.classList.remove(styles.columnsDragging!);
      this.showColumnDrop(undefined);
      if (this.columnDrag === drag) this.columnDrag = undefined;
    };
    const drag = { stop };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
    this.columnDrag = drag;
  }

  /**
   * Where a heading dropped at `clientX` takes its column: before the column on screen whose
   * middle is past that point (`before` undefined: to the end), and the line between the two
   * (`x`, from the graph's left). Undefined when the column would stay where it is.
   */
  private columnDropAt(column: ColumnId, clientX: number): { before?: ColumnId; x: number } | undefined {
    const others = this.visible.filter((other) => other !== column);
    const last = others[others.length - 1];
    if (!last) return undefined;
    const before = others.find((other) => {
      const rect = this.headerCells[other].getBoundingClientRect();
      return clientX < rect.left + rect.width / 2;
    });
    const next = moveColumn(this.options.columns, column, before);
    if (visibleColumns(next, this.dropped).join() === this.visible.join()) return undefined;
    const edge = before
      ? this.headerCells[before].getBoundingClientRect().left
      : this.headerCells[last].getBoundingClientRect().right;
    return { before, x: edge - this.root.getBoundingClientRect().left };
  }

  private showColumnDrop(target: { x: number } | undefined): void {
    this.columnDrop.hidden = !target;
    if (target) this.columnDrop.style.transform = `translateX(${Math.round(target.x)}px)`;
  }

  /** The commits selected now, for a menu of theirs opened at a point. */
  private selectionAt(x: number, y: number): MenuPoint {
    return { x, y, about: this.rowsOf(this.selection) };
  }

  /**
   * Finds the rows on screen that show these commits, each time it is asked: a row shows other
   * commits once it scrolled away, or once the history changed.
   */
  private rowsOf(shas: readonly string[]): () => readonly Element[] {
    const wanted = new Set(shas);
    return () =>
      this.slots.flatMap(({ el, row, shownSha }) => (row >= 0 && wanted.has(shownSha) ? [el] : []));
  }

  /** These rows and the pill of a branch or tag, unless it is in one of them. */
  private withPill(rows: readonly Element[], ref: RefInfo): readonly Element[] {
    const pills = this.body.querySelectorAll(`[data-lf-key="${CSS.escape(ref.name)}"]`);
    return [...rows, ...[...pills].filter((pill) => !rows.some((row) => row.contains(pill)))];
  }

  private rowFromEvent(event: Event): number {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(`.${styles.row}`);
    const row = target?.dataset.row;
    return row === undefined ? -1 : Number(row);
  }

  private rowAtClientY(clientY: number): number {
    const rect = this.body.getBoundingClientRect();
    const row = Math.floor((clientY - rect.top + this.scrollTop) / this.rowHeight);
    return Math.max(0, Math.min((this.model?.rowCount ?? 1) - 1, row));
  }

  private onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || !this.model) return;
    if ((event.target as HTMLElement).closest(`.${styles.pill}`)) return;
    const row = this.rowFromEvent(event);
    if (row < 0) return;
    this.focus();
    const sha = this.model.sha(row);
    const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey;
    // The uncommitted changes, selected, can be dragged onto a commit to amend it.
    if (
      plain &&
      row === 0 &&
      this.model.hasWorkingTreeRow &&
      this.selected.has(sha) &&
      this.callbacks.onDrop
    ) {
      this.startPress({ kind: 'changes' }, event, row);
      return;
    }
    if (
      plain &&
      this.selected.has(sha) &&
      !(row === 0 && this.model.hasWorkingTreeRow) &&
      this.callbacks.onDrop
    ) {
      // Pressing a selected commit may start dragging the selection (a click selects just it).
      const model = this.model;
      const shas = [...this.selected.entries()]
        .filter(([, selectedRow]) => !(selectedRow === 0 && model.hasWorkingTreeRow))
        .sort((a, b) => a[1] - b[1])
        .map(([selectedSha]) => selectedSha);
      this.startPress({ kind: 'commits', shas }, event, row);
      return;
    }
    if (event.shiftKey && this.anchorRow >= 0) {
      this.selectRange(this.anchorRow, row, event.ctrlKey || event.metaKey);
    } else if (event.ctrlKey || event.metaKey) {
      this.toggle(row);
    } else {
      this.selectSingle(row);
      this.dragSelect = { pointerId: event.pointerId, startRow: row };
      this.rowsLayer.setPointerCapture(event.pointerId);
    }
  }

  private onPointerMove(event: PointerEvent): void {
    if (this.dragSelect && event.pointerId === this.dragSelect.pointerId) {
      const row = this.rowAtClientY(event.clientY);
      if (row !== this.focusRow) this.selectRange(this.dragSelect.startRow, row, false, false);
      // Auto-scroll when dragging past the edges.
      const rect = this.body.getBoundingClientRect();
      const edge = 28;
      this.autoScroll =
        event.clientY < rect.top + edge
          ? -Math.min(24, rect.top + edge - event.clientY)
          : event.clientY > rect.bottom - edge
            ? Math.min(24, event.clientY - (rect.bottom - edge))
            : 0;
      if (this.autoScroll) this.invalidate();
      return;
    }
    if (this.onCard) {
      // A press that began in the card, selecting its text: the rows wait until it ends.
      if (event.buttons) return;
      // On the rows, so off the card (whatever became of it).
      this.onCard = false;
    }
    const row = this.rowFromEvent(event);
    const element = this.cards ? (event.target as HTMLElement).closest(`.${styles.pill}`) : null;
    const pill = (element && this.pillTargets.get(element)) ?? undefined;
    this.setHover(row, pill || this.onCommit(row, event.clientX) ? event : undefined, pill);
  }

  /**
   * Whether `x` is where `row` shows its commit: on the graph, or on the words of its message. The
   * room beside the words and the other columns have no card, so there the pointer is left alone.
   */
  private onCommit(row: number, x: number): boolean {
    const slot = this.slots.find((candidate) => candidate.row === row && !candidate.el.hidden);
    if (!slot) return false;
    const graph = slot.graph.getBoundingClientRect();
    if (x >= graph.left && x < graph.right) return true;
    const { bottom } = slot.el.getBoundingClientRect();
    const words = (this.words ??= document.createRange());
    return [slot.subject, slot.description, ...slot.quotes.children].some((element) => {
      const box = element.getBoundingClientRect();
      // Not shown, or without room beside the subject (see .description).
      if (!box.width || box.top >= bottom - 1) return false;
      words.selectNodeContents(element);
      const text = words.getBoundingClientRect();
      const left = Math.max(text.left, box.left);
      const right = Math.min(text.right, box.right);
      return right > left && x >= left - WORDS_MARGIN && x < right + WORDS_MARGIN;
    });
  }

  private applyAutoScroll(): void {
    if (!this.dragSelect && !this.drag?.active) {
      this.autoScroll = 0;
      return;
    }
    this.scrollTo(this.scrollTarget + this.autoScroll, false);
  }

  private endDrag(event: PointerEvent): void {
    if (this.dragSelect?.pointerId === event.pointerId) {
      this.dragSelect = undefined;
      this.autoScroll = 0;
      if (this.rowsLayer.hasPointerCapture(event.pointerId))
        this.rowsLayer.releasePointerCapture(event.pointerId);
    }
  }

  private wirePill(pill: HTMLElement, ref: RefInfo): void {
    pill.dataset.lfOpener = '';
    // Pills are drawn anew with their row: an open menu finds its pill again by this.
    pill.dataset.lfKey = ref.name;
    pill.addEventListener('click', (event) => {
      if (this.suppressClick) {
        this.suppressClick = false;
        return;
      }
      this.forgetHover();
      this.callbacks.onRefClick?.([ref], event);
    });
    pill.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !this.callbacks.onDrop) return;
      this.startPress({ kind: 'ref', ref }, event, -1);
    });
    // A right click on a pill opens the branch's (or tag's) menu, not its commit's.
    pill.addEventListener('contextmenu', (event) => {
      if (!this.callbacks.onRefClick) return;
      event.preventDefault();
      event.stopPropagation();
      this.forgetHover();
      this.callbacks.onRefClick([ref], event);
    });
  }

  /** Makes the "+N" of commit `sha` open the menu of what it stands for. */
  private wireMore(more: HTMLElement, sha: string, pills: readonly PillTarget[]): void {
    more.dataset.lfOpener = '';
    more.dataset.lfKey = `more ${sha}`;
    const refs = pills.flatMap((pill) => (pill.kind === 'ref' ? [pill.ref] : []));
    const open = (event: MouseEvent) => {
      if (!this.callbacks.onRefClick) return;
      event.preventDefault();
      // Its own menu, not its commit's.
      event.stopPropagation();
      this.forgetHover();
      this.callbacks.onRefClick(refs, event);
    };
    more.addEventListener('click', open);
    more.addEventListener('contextmenu', open);
  }

  /** A press that becomes a drag once the pointer travels a few pixels. */
  private startPress(item: DragItem, event: PointerEvent, pressRow: number): void {
    this.drag?.stop();
    const move = (e: PointerEvent) => this.onDragMove(e);
    const up = (e: PointerEvent) => this.onDragEnd(e, false);
    const cancel = (e: PointerEvent) => this.onDragEnd(e, true);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.drag) {
        e.preventDefault();
        this.finishDrag(true);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, true);
    this.drag = {
      item,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      pressRow,
      active: false,
      stop: () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel);
        window.removeEventListener('keydown', key, true);
      },
    };
  }

  private onDragMove(event: PointerEvent): void {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) return;
      drag.active = true;
      drag.ghost = this.createGhost(drag.item);
      this.root.classList.add(styles.dragging!);
      this.forgetHover();
    }
    const rootRect = this.root.getBoundingClientRect();
    drag.ghost!.style.transform = `translate(${event.clientX - rootRect.left + 14}px, ${event.clientY - rootRect.top + 10}px)`;
    const body = this.body.getBoundingClientRect();
    const inside =
      event.clientX >= body.left &&
      event.clientX <= body.right &&
      event.clientY >= body.top &&
      event.clientY <= body.bottom;
    const row = inside ? this.rowAtClientY(event.clientY) : -1;
    if (row !== this.dropRow) {
      this.dropRow = row;
      this.invalidate();
    }
    const edge = 28;
    this.autoScroll =
      event.clientY < body.top + edge
        ? -Math.min(24, body.top + edge - event.clientY)
        : event.clientY > body.bottom - edge
          ? Math.min(24, event.clientY - (body.bottom - edge))
          : 0;
    if (this.autoScroll) this.invalidate();
  }

  private onDragEnd(event: PointerEvent, cancelled: boolean): void {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      // A press without movement: a click on a selected commit selects just that commit.
      this.finishDrag(true);
      if (drag.item.kind !== 'ref' && drag.pressRow >= 0 && !cancelled) this.selectSingle(drag.pressRow);
      return;
    }
    const target = this.dropRow;
    this.finishDrag(cancelled);
    if (drag.item.kind === 'ref') {
      // The pill receives a click right after this pointerup: it must not open the menu.
      this.suppressClick = true;
      setTimeout(() => (this.suppressClick = false), 0);
    }
    if (cancelled || target < 0 || !this.model) return;
    // The menu is about what was dropped (commits, uncommitted changes, a branch or tag) and the
    // commit it was dropped on.
    const { item } = drag;
    const dropped = item.kind === 'commits' ? item.shas : item.kind === 'changes' ? [this.model.sha(0)] : [];
    const rows = this.rowsOf([...dropped, this.model.sha(target)]);
    const about = item.kind === 'ref' ? () => this.withPill(rows(), item.ref) : rows;
    this.callbacks.onDrop?.(item, target, { x: event.clientX, y: event.clientY, about });
  }

  private finishDrag(_cancelled: boolean): void {
    const drag = this.drag;
    if (!drag) return;
    drag.stop();
    drag.ghost?.remove();
    this.drag = undefined;
    this.autoScroll = 0;
    this.root.classList.remove(styles.dragging!);
    if (this.dropRow !== -1) {
      this.dropRow = -1;
      this.invalidate();
    }
  }

  private createGhost(item: DragItem): HTMLElement {
    const ghost = el('div', styles.dragGhost!);
    if (item.kind === 'ref') {
      ghost.append(
        icon(item.ref.kind === 'tag' ? 'tag' : item.ref.kind === 'remote' ? 'cloud' : 'git-branch'),
      );
      const label = el('span', '');
      label.textContent = item.ref.short;
      ghost.append(label);
    } else if (item.kind === 'changes') {
      ghost.append(icon('diff-multiple'));
      const label = el('span', '');
      label.textContent = UNCOMMITTED;
      ghost.append(label);
    } else {
      ghost.append(icon('git-commit'));
      const label = el('span', '');
      const first = this.model?.metaOf(item.shas[0] ?? '')?.subject;
      label.textContent =
        item.shas.length === 1 ? (first ?? shortSha(item.shas[0] ?? '')) : `${item.shas.length} commits`;
      ghost.append(label);
    }
    this.root.append(ghost);
    return ghost;
  }

  /** The view shows cards by pills (see onPillHover). */
  private get cards(): boolean {
    return this.callbacks.onPillHover !== undefined;
  }

  /**
   * The pointer is on `row` (none: -1, it left the rows), `at` a place that has a card: the commit's
   * (see onCommit), or that of `pill`. The card shows once the pointer is still there, not while it
   * passes. Once the pointer has left what a card is about, the card goes in a moment, unless the
   * pointer is on it by then, or back.
   */
  private setHover(row: number, at?: { clientX: number; clientY: number }, pill?: PillTarget): void {
    if (row !== this.hoverRow) this.invalidate();
    this.hoverRow = row;
    if (row < 0 || !at) {
      this.stopResting();
      this.closeLater();
      return;
    }
    const key = pill && pillKey(pill);
    const { resting } = this;
    if (resting?.row === row && resting.pill === key) {
      // Its card shows, or was dismissed, or is about to show.
      if (this.hoverTimer === undefined) {
        clearTimeout(this.closeTimer);
        this.closeTimer = undefined;
        return;
      }
      if (Math.hypot(at.clientX - resting.x, at.clientY - resting.y) < REST_PX) return;
    }
    clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
    this.resting = { row, pill: key, x: at.clientX, y: at.clientY };
    // Back on what the card is about: it stays as it is.
    if (this.shown?.row === row && this.shown.pill === key) {
      clearTimeout(this.closeTimer);
      this.closeTimer = undefined;
      return;
    }
    this.closeLater();
    this.hoverTimer = setTimeout(() => this.showHover(), REST_MS);
  }

  /** The pointer is on nothing that has a card. */
  private stopResting(): void {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
    this.resting = undefined;
  }

  /** The pointer has rested on something: the view is asked for its card. */
  private showHover(): void {
    this.hoverTimer = undefined;
    const { resting } = this;
    if (!resting || this.dragSelect || this.drag?.active) return;
    const { row, pill, x, y } = resting;
    // Selected rows already show their details in the side pane.
    if (pill === undefined && this.model && this.selected.has(this.model.sha(row))) {
      this.closeCard();
      return;
    }
    const rect = this.rowRect(row);
    if (!rect) return this.forgetHover();
    this.shown = { row, pill, x, y: y - rect.top };
    this.placeHover();
  }

  /** Tells the view where the card that shows goes: by its pill, or where the pointer was. */
  private placeHover(): void {
    if (!this.shown) return;
    const { row, pill, x, y } = this.shown;
    const top = row * this.rowHeight - this.scrollTop;
    if (top >= this.viewportHeight || top + this.rowHeight <= 0 || !this.viewportHeight)
      return this.forgetHover();
    if (pill !== undefined) {
      const element = this.pillElement(row, pill);
      const target = element && this.pillTargets.get(element);
      if (!element || !target) return this.forgetHover();
      this.callbacks.onPillHover?.(target, row, element.getBoundingClientRect());
    } else {
      const rect = this.rowRect(row);
      if (!rect) return this.forgetHover();
      this.callbacks.onHover(row, new DOMRect(Math.min(x, rect.right), rect.top + y, 0, 0));
    }
  }

  /** The card goes in a moment, unless the pointer reaches it (or comes back to the rows). */
  private closeLater(): void {
    if (!this.shown || this.onCard || this.closeTimer) return;
    this.closeTimer = setTimeout(() => {
      this.closeTimer = undefined;
      if (!this.onCard) this.closeCard();
    }, CARD_GRACE_MS);
  }

  /** Takes the hover's card away now, and any about to show (a click, a menu). */
  dismissHover(): void {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = undefined;
    this.closeCard();
  }

  /**
   * {@link dismissHover}, the pointer's row forgotten too (a scroll, a drag: the rows move under
   * it). Its next move finds it again.
   */
  private forgetHover(): void {
    this.dismissHover();
    if (this.hoverRow >= 0) this.invalidate();
    this.hoverRow = -1;
    this.resting = undefined;
  }

  /** Takes away the card that shows, if one does. */
  private closeCard(): void {
    clearTimeout(this.closeTimer);
    this.closeTimer = undefined;
    if (this.onCard) this.invalidate();
    this.onCard = false;
    if (!this.shown) return;
    this.shown = undefined;
    this.callbacks.onHover(undefined, undefined);
  }

  /**
   * The pointer came onto the hover's card (`on`), or left it. While it is on the card, the card
   * stays (it is read, or its text selected); off it, the card goes as it does off the rows.
   */
  holdCard(on: boolean): void {
    if (on === this.onCard || (on && !this.shown)) return;
    this.onCard = on;
    this.invalidate();
    if (on) {
      clearTimeout(this.closeTimer);
      this.closeTimer = undefined;
    } else this.closeLater();
  }

  /** The pill `key` on `row` (see pillKey), as the row shows it now. */
  private pillElement(row: number, key: string): Element | undefined {
    const slot = this.slots.find((candidate) => candidate.row === row && !candidate.el.hidden);
    return [...(slot?.refs.children ?? [])].find((pill) => {
      const target = this.pillTargets.get(pill);
      return target !== undefined && pillKey(target) === key;
    });
  }

  private emitSelection(): void {
    const model = this.model;
    if (!model) return;
    const ordered = [...this.selected.entries()].sort((a, b) => a[1] - b[1]).map(([sha]) => sha);
    this.callbacks.onSelectionChange(
      ordered,
      this.focusRow < model.rowCount ? model.sha(this.focusRow) : undefined,
    );
    this.selectionVersion++;
    this.invalidate();
  }

  private selectSingle(row: number): void {
    if (!this.model) return;
    this.settleSelection();
    this.selected = new Map([[this.model.sha(row), row]]);
    this.anchorRow = this.focusRow = row;
    this.emitSelection();
  }

  private toggle(row: number): void {
    if (!this.model) return;
    this.settleSelection();
    const sha = this.model.sha(row);
    if (this.selected.has(sha)) this.selected.delete(sha);
    else this.selected.set(sha, row);
    this.anchorRow = this.focusRow = row;
    this.emitSelection();
  }

  private selectRange(from: number, to: number, additive: boolean, moveAnchor = false): void {
    if (!this.model) return;
    this.settleSelection();
    const next = additive ? new Map(this.selected) : new Map<string, number>();
    const [a, b] = from <= to ? [from, to] : [to, from];
    for (let row = a; row <= b; row++) next.set(this.model.sha(row), row);
    this.selected = next;
    this.focusRow = to;
    if (moveAnchor) this.anchorRow = to;
    this.emitSelection();
    this.revealRow(to);
  }

  private onKeyDown(event: KeyboardEvent): void {
    const model = this.model;
    // The headings have keys of their own (see onHeaderKeyDown).
    if (!model || model.rowCount === 0 || this.header.contains(event.target as Node)) return;
    const pageRows = Math.max(1, Math.floor(this.viewportHeight / this.rowHeight) - 1);
    const move = (row: number) => {
      const target = Math.max(0, Math.min(model.rowCount - 1, row));
      if (event.shiftKey)
        this.selectRange(this.anchorRow >= 0 ? this.anchorRow : this.focusRow, target, false);
      else if (event.ctrlKey || event.metaKey) {
        this.focusRow = target;
        this.revealRow(target);
        this.invalidate();
      } else {
        this.selectSingle(target);
        this.revealRow(target);
      }
    };
    switch (event.key) {
      case 'ArrowDown':
        move(this.focusRow + 1);
        break;
      case 'ArrowUp':
        move(this.focusRow - 1);
        break;
      case 'PageDown':
        move(this.focusRow + pageRows);
        break;
      case 'PageUp':
        move(this.focusRow - pageRows);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(model.rowCount - 1);
        break;
      case 'ArrowRight': {
        // To the first parent (older), as in the graph's downward flow.
        const parent =
          model.topology.parentCount(this.focusRow) > 0 ? model.topology.parentRow(this.focusRow, 0) : -1;
        if (parent >= 0) move(parent);
        break;
      }
      case 'ArrowLeft': {
        const children = model.childrenOf(this.focusRow);
        if (children.length > 0) move(children[children.length - 1]!);
        break;
      }
      case ' ':
        if (event.ctrlKey || event.metaKey) this.toggle(this.focusRow);
        else return;
        break;
      case 'Enter':
        this.callbacks.onOpen(this.focusRow);
        break;
      case 'Escape':
        this.settleSelection();
        if (this.selected.size === 0) return;
        this.selected.clear();
        this.emitSelection();
        break;
      case 'a':
        if (!(event.ctrlKey || event.metaKey)) return;
        return; // Select-all over a whole history is rarely useful; leave the default (no-op).
      case 'F10':
      case 'ContextMenu': {
        if (event.key === 'F10' && !event.shiftKey) return;
        const rect = this.rowRect(this.focusRow);
        if (rect) this.callbacks.onContextMenu(this.focusRow, this.selectionAt(rect.left + 48, rect.bottom));
        break;
      }
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  return element;
}

/** Room kept for the "+N" pill. */
/** Width of a "+N" pill. */
const MORE_PILL_WIDTH = 34;
/** Space between pills. */
const PILL_GAP = 4;
/** A pill's icon (12px) and its gap (3px), padding (4px and 6px) and border (1px each side). */
const PILL_CHROME = 27;
/** The widest a pill grows (as its CSS says). */
const PILL_MAX_WIDTH = 220;
/** A badge's gap before it (3px), margin (2px) and padding (4px each side). */
const BADGE_CHROME = 13;
/** A count of uncommitted changes: its padding (6px each side). */
const CHIP_CHROME = 12;
/** The least such a count is cut to: its number and the start of its word. */
const CHIP_LEAST = 40;
/** A status chip's icon (12px) and gap (3px), padding (4px and 6px). */
const MARK_CHROME = 25;
/** The message cell's padding (8px each side and 2px more) and the gap between pills and subject. */
const MESSAGE_PADDING = 24;
/** Room (px) the subject keeps beside the pills. */
const SUBJECT_ROOM = 120;
/** Room (px) kept past a short subject's measured width, so that it is not cut by a rounding. */
const SUBJECT_SLACK = 8;
/** Room (px) kept after a match in a cut subject, so that it is seen to go on. */
const SUBJECT_TAIL = 16;
/** Room (px) a quote after a subject has at least, unless that is too much of a narrow column. */
const QUOTE_ROOM = 190;
/** The gap between a subject and its quotes, and a quote's icon with the gap after it (px). */
const QUOTE_GAP = 6;
const QUOTE_CHROME = 18;
/** The type size of quotes, and of code in them (px). */
const QUOTE_SIZE = 12;
const CODE_SIZE = 11;
/** Rows past the screen whose matches are read ahead. */
const MATCHES_AHEAD = 10;

/** What the row of the uncommitted changes says. */
const UNCOMMITTED = 'Uncommitted changes';

/** How many stashes were made on a commit, in words. */
function stashWords(stashed: StashMark): string {
  return stashed.count === 1 ? 'stash' : `${stashed.count} stashes`;
}

/** The weight a pill's name is written in: the current branch's in bold. */
function pillWeight(pill: HTMLElement): number {
  return pill.classList.contains(styles.pillHead!) ? 600 : 400;
}

/** Remote names of the refs snapshots seen: their remote, when they have exactly one. */
const soleRemotes = new WeakMap<object, string | undefined>();

/** The repository's only remote, as its refs show it (none, or several: undefined). */
function soleRemote(model: LogModel): string | undefined {
  const snapshot = model.refs;
  if (soleRemotes.has(snapshot)) return soleRemotes.get(snapshot);
  const remotes = new Set<string>();
  for (const ref of snapshot.refs) if (ref.kind === 'remote' && ref.remote) remotes.add(ref.remote);
  const remote = remotes.size === 1 ? [...remotes][0] : undefined;
  soleRemotes.set(snapshot, remote);
  return remote;
}

/** The most of a panel `width` px wide the graph takes: 45% from 1200px, down to 22% at 600px. */
function graphCap(width: number): number {
  const share = 0.22 + 0.23 * Math.min(1, Math.max(0, (width - 600) / 600));
  return Math.max(72, width * share);
}

/** An ahead or behind mark in a pill: a small vector arrow and its count (none for a bare mark). */
function syncMark(direction: 'up' | 'down', count?: number): HTMLSpanElement {
  const mark = el('span', styles.pillSync!);
  mark.append(icon(direction === 'up' ? 'arrow-small-up' : 'arrow-small-down'));
  if (count !== undefined) mark.append(String(count));
  return mark;
}

/** Writes a text with the parts a search matched marked. */
function fillMarked(element: HTMLElement, text: string, marks: readonly Span[] = []): void {
  if (marks.length === 0) element.textContent = text;
  else element.replaceChildren(...markedNodes(text, marks));
}

/** A text's nodes, those of the parts that match being marks; from `from` on (between two parts). */
function markedNodes(text: string, marks: readonly Span[], from = 0): (string | HTMLElement)[] {
  return pieces(
    text.slice(from),
    marks.map(([start, end]) => [start - from, end - from] as const),
  ).map((piece) => {
    if (!piece.mark) return piece.text;
    const found = document.createElement('mark');
    found.textContent = piece.text;
    return found;
  });
}

function icon(name: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `codicon codicon-${name}`;
  span.setAttribute('aria-hidden', 'true');
  return span;
}
