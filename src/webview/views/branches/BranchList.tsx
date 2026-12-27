import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from 'react';
import type { BranchAuthor, BranchTips } from '../../../shared/branches';
import type { CommitStats, DateFormat } from '../../../shared/models';
import { AsWritten } from '../../components/AsWritten';
import { useColumnControls, type ColumnPull } from '../../components/useColumnControls';
import { Icon } from '../../components/Icon';
import { Marked, MarkedLine } from '../../components/Marked';
import { SyncCount } from '../../components/SyncCount';
import { COLUMN_WIDTHS, NAME_WIDTH, headingTitle } from '../../graph/columns';
import { ColumnText } from '../../graph/columnText';
import columnStyles from '../../graph/Column.module.css';
import type { StatsWant } from '../../graph/commitStats';
import {
  absoluteTime,
  filesChangedText,
  goneText,
  linesBarWidth,
  linesChangedText,
  relativeTime,
} from '../../graph/format';
import { useApp } from '../../state/store';
import { Avatar } from '../log/parts';
import type { BranchChanges, Uncounted } from './branchChanges';
import {
  BRANCH_COLUMN_NAMES,
  branchGrid,
  canResize,
  columnStarts,
  edgeAfter,
  fitBranchColumns,
  headingMenuEntries,
  isCommitColumn,
  setBranchColumns,
  setColumnWidth,
  widthWithin,
  type BranchColumn,
  type BranchColumns,
  type BranchFit,
} from './branchColumns';
import {
  authorOf,
  isBase,
  nameMarks,
  placeOnRemote,
  type BranchItem,
  type Line,
  type OpenDifference,
  type Sort,
  type SortKey,
  type Standing,
  type Unfetched,
} from './branchItems';
import { many, standingText, whereabouts } from './branchText';
import styles from './BranchesView.module.css';

/** Every row is this high (px; see `.row`): which ones are in sight follows from the scrolling. */
const ROW_HEIGHT = 26;
const HEAD_HEIGHT = 26;
/** Rows drawn beyond those in sight, and how far the list scrolls before others are drawn. */
const SPARE = 16;
const STEP = 8;
/** Author and date use --lf-text-sm in the branch list. */
const META_SIZE = 12;

export const rowId = (id: string) => `branch-item-${id}`;

/** Lines added or removed, over a bar that says how many at a glance; nothing for none. */
function LineCount({
  sign,
  count,
  label,
  className,
}: {
  sign: string;
  count: number;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={`${styles.count} ${className}`}
      style={{ '--lf-bar': `${linesBarWidth(count)}px` } as CSSProperties}
    >
      {count > 0 ? `${sign}${label}` : null}
    </span>
  );
}

const BranchRow = memo(function BranchRow({
  item,
  index,
  count,
  words,
  author,
  subject,
  standing,
  base,
  isTheBase,
  prefix,
  columns,
  labels,
  widths,
  dates,
  said,
  changes,
  uncounted,
  chosen,
  focused,
  onPress,
  onOpen,
  onDifference,
  onMenu,
  onFetch,
}: {
  item: BranchItem;
  index: number;
  count: number;
  words: readonly string[];
  author: BranchAuthor | undefined;
  subject: string | undefined;
  standing: Standing | undefined;
  base: string;
  isTheBase: boolean;
  /** The remote's name, where branches of several are listed. */
  prefix: string | undefined;
  /** The columns on screen, and those switched on: a narrow list still says what it leaves out. */
  columns: readonly BranchColumn[];
  labels: ColumnText;
  widths: BranchFit['widths'];
  dates: DateFormat;
  said: readonly BranchColumn[];
  /** What it changes since it left the base, as far as it was counted; 'none': nothing to count. */
  changes: CommitStats | undefined;
  uncounted: Uncounted | 'none' | undefined;
  chosen: boolean;
  focused: boolean;
  onPress: (item: BranchItem, event: MouseEvent) => void;
  onOpen: (item: BranchItem) => void;
  onDifference: OpenDifference;
  onMenu: (item: BranchItem, event: MouseEvent<HTMLElement>) => void;
  onFetch: (item: BranchItem) => void;
}) {
  const { local, tracking, name } = item;
  // The keyboard equivalents live in the row's View menu. A listbox option
  // cannot contain independent buttons.
  const difference = (side: 'ahead' | 'behind', count: number) => (
    <span
      className={side === 'ahead' ? styles.own : undefined}
      title={`${count ? 'Show ' : ''}${many(count, 'commit')} ${side === 'ahead' ? 'ahead of' : 'behind'} ${base}`}
      data-difference={count ? side : undefined}
      onClick={
        count
          ? (event) => {
              event.stopPropagation();
              onDifference(item, side);
            }
          : undefined
      }
    >
      <Icon name={side === 'ahead' ? 'arrow-small-up' : 'arrow-small-down'} />
      {count.toLocaleString()}
    </span>
  );
  const shows = (column: BranchColumn) => columns.includes(column);
  const says = (column: BranchColumn) => said.includes(column);
  // Not a button: a row of a list box holds none. From the keyboard, Enter does it.
  const fetch = item.unfetched ? (
    <span
      className={styles.fetch}
      title={`Fetch it once: git fetch ${item.remote} ${name}`}
      onClick={(event) => {
        event.stopPropagation();
        onFetch(item);
      }}
    >
      <Icon name="repo-fetch" /> Fetch
    </span>
  ) : null;
  const since = `since it left ${base}`;
  const none =
    uncounted === 'apart'
      ? `It has no commit in common with ${base}`
      : uncounted === 'failed'
        ? 'Git could not count them'
        : undefined;
  const counted = changes?.lines;
  const person = author && shows('author') ? labels.person(author.name, widths.author!, META_SIZE) : '';
  const lineCount = (count: number) => labels.count('lines', count, widths.lines!);
  const files = changes && changes.added + changes.modified + changes.removed;
  const pushAndPull = (
    <>
      {local?.ahead ? (
        <SyncCount direction="up" count={local.ahead} title={`${many(local.ahead, 'commit')} to push`} />
      ) : null}
      {local?.behind ? (
        <SyncCount direction="down" count={local.behind} title={`${many(local.behind, 'commit')} to pull`} />
      ) : null}
    </>
  );
  const goneIcon = local?.gone ? (
    <Icon name="debug-disconnect" className={styles.both} title={`${local.upstream} ${goneText(local)}`} />
  ) : null;
  const place = placeOnRemote(item);
  const marks = nameMarks(item, words);
  // The remote's name: where branches of several are listed, or where the search matched it.
  const before = shows('remote') ? undefined : (prefix ?? (marks?.byRemote ? item.remote : undefined));
  const cells: Readonly<Record<BranchColumn, () => ReactNode>> = {
    name: () => (
      <span key="name" className={styles.name} title={prefix ? `${prefix}/${name}` : name}>
        <Icon
          name={local?.isHead ? 'check' : local ? 'git-branch' : 'cloud'}
          className={styles.kind}
          title={
            local?.isHead
              ? 'Checked out'
              : local
                ? 'Local'
                : item.unfetched
                  ? `On ${item.remote}, not fetched here`
                  : `Only on ${item.remote}`
          }
        />
        <span className={styles.nameText}>
          {before ? (
            <span className={styles.prefix}>
              <Marked text={before} marks={marks?.remote} />/
            </span>
          ) : null}
          <MarkedLine text={name} marks={marks?.name} />
        </span>
        {/* Where it is on a remote is said here until a column of its own says it. */}
        {shows('remote') ? null : (
          <>
            {local && tracking ? (
              <Icon name="cloud" className={styles.both} title={`Also on ${item.remote}`} />
            ) : null}
            {goneIcon}
            {pushAndPull}
          </>
        )}
        {shows('standing') ? null : fetch}
      </span>
    ),
    remote: () => (
      <span key="remote" className={styles.remote} title={whereabouts(item)}>
        {place === undefined ? (
          'Only here'
        ) : (
          <>
            {goneIcon ?? <Icon name="cloud" className={styles.both} />}
            <span className={styles.place}>
              <Marked text={place} marks={marks?.remote} />
            </span>
            {pushAndPull}
          </>
        )}
      </span>
    ),
    subject: () => (
      <span key="subject" className={styles.subject} title={subject}>
        {subject}
      </span>
    ),
    author: () => (
      <span key="author" className={styles.author} title={author && `${author.name} <${author.email}>`}>
        {author ? (
          <>
            <Avatar name={author.name} email={author.email} size={18} />
            <span className={styles.authorName}>
              {person}
              {author.email && labels.fitsEmail(author.name, author.email, widths.author!, META_SIZE) ? (
                <span className={styles.email}>{author.email}</span>
              ) : null}
            </span>
          </>
        ) : null}
      </span>
    ),
    date: () => (
      <span key="date" className={styles.date} title={item.date ? absoluteTime(item.date) : undefined}>
        {item.date ? labels.date(item.date, widths.date!, META_SIZE, dates) : null}
      </span>
    ),
    files: () => (
      <span
        key="files"
        className={styles.files}
        title={changes ? `${filesChangedText(changes)}, ${since}` : none}
        data-loading={(!changes && !uncounted) || undefined}
      >
        {files === undefined ? null : (
          <span className={files === 0 ? styles.countNone : undefined}>
            {labels.count('files', files, widths.files!)}
          </span>
        )}
      </span>
    ),
    lines: () => (
      <span
        key="lines"
        className={styles.lines}
        title={counted ? `${linesChangedText(counted)}, ${since}` : none}
        data-loading={(!counted && !uncounted) || undefined}
      >
        {!counted ? null : counted.added + counted.removed === 0 ? (
          <span className={`${styles.count} ${styles.countAdded} ${styles.countNone}`}>
            {counted.binary > 0 ? 'binary' : '0'}
          </span>
        ) : (
          <LineCount
            sign="+"
            count={counted.added}
            label={lineCount(counted.added)}
            className={styles.countAdded}
          />
        )}
        {counted ? (
          <LineCount
            sign={'\u2212'}
            count={counted.removed}
            label={lineCount(counted.removed)}
            className={styles.countRemoved}
          />
        ) : null}
      </span>
    ),
    standing: () => (
      <span key="standing" className={styles.standing}>
        {fetch ? (
          fetch
        ) : isTheBase || !standing ? null : standing.merged ? (
          <span className={styles.merged} title={`${base} has all its commits`}>
            <Icon name="git-merge" /> Merged
          </span>
        ) : standing.own === undefined ? null : (
          <>
            {difference('ahead', standing.own)}
            {difference('behind', standing.behind!)}
          </>
        )}
      </span>
    ),
    // (Not in the row's name: a hash read out for every branch says nothing.)
    sha: () => (
      <span key="sha" className={styles.sha} title={item.tip || undefined}>
        {labels.hash(item.tip, widths.sha!)}
      </span>
    ),
  };
  return (
    <div
      id={rowId(item.id)}
      role="option"
      // The icons and columns, in words.
      aria-label={[
        prefix ? `${prefix}/${name}` : name,
        whereabouts(item),
        says('subject') && subject,
        says('author') && author?.name,
        says('date') && item.date
          ? dates === 'absolute'
            ? absoluteTime(item.date)
            : relativeTime(item.date)
          : '',
        !says('standing')
          ? ''
          : isTheBase || standing?.own === undefined
            ? standing?.merged && `Merged into ${base}`
            : standingText(standing.own, standing.behind!, base),
        shows('files') && changes && filesChangedText(changes),
        shows('lines') && changes?.lines && linesChangedText(changes.lines),
      ]
        .filter(Boolean)
        .join(', ')}
      aria-selected={chosen}
      aria-setsize={count}
      aria-posinset={index + 1}
      className={styles.row}
      data-columns
      data-focused={focused || undefined}
      data-current={local?.isHead || undefined}
      data-unfetched={item.unfetched}
      style={{ top: index * ROW_HEIGHT }}
      onClick={(event) => onPress(item, event)}
      onDoubleClick={() => onOpen(item)}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(item, event);
      }}
    >
      {columns.map((column) => cells[column]())}
    </div>
  );
});

/** What a heading says and does: sorting, for a column that can be sorted by. */
function Heading({
  labels,
  width,
  resizable,
  label,
  name,
  column,
  sort,
  auto,
  note,
  title,
  tabIndex,
  onSort,
  onClick,
  onFocus,
  onKeyDown,
  onPointerDown,
}: {
  labels: ColumnText;
  width: number;
  resizable: boolean;
  label: string;
  /** A branch's name after it, in its own spelling. */
  name?: string;
  /** Undefined for one that cannot be sorted by. */
  column?: SortKey;
  sort: Sort | undefined;
  /** The list is in this column's order without having been asked to. */
  auto?: boolean;
  note?: string;
  title?: string;
  /** The one heading the Tab key stops at: arrows go to the others. */
  tabIndex: number;
  onSort: (key: SortKey, event: MouseEvent) => void;
  /** Opens the column's menu. */
  onClick: (event: MouseEvent) => void;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
}) {
  const on = column !== undefined && (sort?.key === column || (!sort && !!auto));
  const reverse = on && sort?.reverse;
  const icon = column && labels.headingIcon(column, label, width, on);
  const shared = {
    type: 'button',
    className: columnStyles.heading,
    tabIndex,
    'aria-keyshortcuts': resizable
      ? 'Alt+ArrowLeft Alt+ArrowRight Shift+ArrowLeft Shift+ArrowRight'
      : 'Alt+ArrowLeft Alt+ArrowRight',
    'aria-description': resizable ? `${width} pixels. Shift+Left or Shift+Right to resize.` : undefined,
    onFocus,
    onKeyDown,
    onPointerDown,
  } as const;
  const named = (words: string) => (name === undefined ? words : `${words} ${name}`);
  const spoken = named(label.toLowerCase());
  const text = (
    <span className={columnStyles.headingText}>
      <AsWritten text={named(label)} name={name} />
    </span>
  );
  const about = title ?? (column ? `Sort by ${spoken}` : named(label));
  const help = headingTitle(about, resizable);
  if (!column)
    return (
      <button
        {...shared}
        aria-label={named(label)}
        aria-haspopup="menu"
        title={help}
        // From the keyboard: there is nothing to sort by.
        onClick={(event) => event.detail === 0 && onClick(event)}
      >
        {text}
      </button>
    );
  return (
    <button
      {...shared}
      aria-pressed={on}
      data-icon={icon || undefined}
      aria-label={`Sort by ${spoken}${on ? (reverse ? ' (now the other way round)' : ' (now)') : ''}`}
      title={help}
      onClick={(event) => onSort(column, event)}
    >
      {icon ? <Icon name={icon} className={columnStyles.headingIcon} /> : text}
      {on ? <Icon name={reverse ? 'chevron-up' : 'chevron-down'} /> : null}
      {note ? <span className={styles.headingNote}>{note}</span> : null}
    </button>
  );
}

/** Before the branches of a remote that are not fetched: how many, or the way to find out. */
function UnfetchedLine({
  unfetched: { remote, state, items, error },
  index,
  count,
  focused,
  onLook,
  onSelectAll,
}: {
  unfetched: Unfetched;
  index: number;
  count: number;
  focused: boolean;
  onLook: (remote: string) => void;
  onSelectAll: (remote: string) => void;
}) {
  const canLook = state !== 'asking';
  return (
    <div
      id={rowId(`unfetched:${remote}`)}
      role="option"
      aria-selected={false}
      aria-disabled={!canLook}
      aria-setsize={count}
      aria-posinset={index + 1}
      className={styles.unfetched}
      data-focused={focused || undefined}
      data-asks={state === 'ask' || state === 'failed' || undefined}
      style={{ top: index * ROW_HEIGHT }}
      title={
        canLook
          ? (error ?? `${state === 'known' ? 'Ask again: ' : ''}git ls-remote --heads ${remote}`)
          : undefined
      }
      onClick={() => canLook && onLook(remote)}
    >
      <Icon
        name={
          state === 'asking'
            ? 'loading'
            : state === 'failed'
              ? 'warning'
              : state === 'ask'
                ? 'search'
                : 'cloud'
        }
        spin={state === 'asking'}
      />
      <span>
        {state === 'ask'
          ? `Look among the branches of ${remote} that are not fetched here`
          : state === 'asking'
            ? `Asking ${remote} for its branches…`
            : state === 'failed'
              ? `Could not ask ${remote} for its branches. Try again`
              : items.length === 0
                ? `No branch that ${remote} has beyond these fits`
                : `${many(items.length, 'branch', 'branches')} on ${remote}, not fetched here`}
      </span>
      {/* Not a button, nor in the line's name: from the keyboard, Ctrl+A does it. */}
      {items.length > 1 ? (
        <span
          className={styles.selectAll}
          title="Select them (Ctrl+A)"
          aria-hidden="true"
          onClick={(event) => {
            event.stopPropagation();
            onSelectAll(remote);
          }}
        >
          <Icon name="check-all" /> Select all {items.length.toLocaleString()}
        </span>
      ) : null}
      {state === 'known' ? <Icon name="refresh" className={styles.again} /> : null}
    </div>
  );
}

export interface BranchListHandle {
  readonly fit: BranchFit;
  /** Takes keyboard focus. */
  focus(): void;
  /** Goes back to the top (another search). */
  toTop(): void;
}

export interface BranchListProps {
  readonly lines: readonly Line[];
  readonly words: readonly string[];
  readonly tips: BranchTips | undefined;
  readonly standing: (tip: string) => Standing | undefined;
  /** The branch the others are compared with: its ref's name, and what it is called. */
  readonly base: string | undefined;
  readonly baseLabel: string;
  /** Branches are being compared with it. */
  readonly comparing: boolean;
  readonly onChooseBase: (anchor: Element) => void;
  /** Branches of several remotes are listed: each says which one has it. */
  readonly showRemotes: boolean;
  readonly columns: BranchColumns;
  readonly sort: Sort | undefined;
  /** Whether they can be sorted by where they stand (git counts for all of them). */
  readonly canSortByStanding: boolean;
  readonly onSort: (key: SortKey) => void;
  readonly chosen: ReadonlySet<string>;
  readonly focused: string | undefined;
  readonly onPress: (item: BranchItem, event: MouseEvent) => void;
  readonly onOpen: (item: BranchItem) => void;
  readonly onDifference: OpenDifference;
  /** Fetches a branch that is not here; asks a remote for all it has. */
  readonly onFetch: (item: BranchItem) => void;
  readonly onLook: (remote: string) => void;
  /** Selects the branches of a remote that are listed and not fetched. */
  readonly onSelectAway: (remote: string) => void;
  readonly onMenu: (item: BranchItem, event: MouseEvent<HTMLElement>) => void;
  /** A key pressed in the list; true when it did something. `page`: rows in sight. */
  readonly onKey: (event: KeyboardEvent<HTMLElement>, page: number) => boolean;
  /** The commits of the branches in sight, when they change (counted for on demand). */
  readonly onVisible?: (tips: readonly string[]) => void;
  /** What branches change since they left the base, as far as it was counted. */
  readonly changes: BranchChanges | undefined;
  /**
   * The branches (by their commits) whose changes are wanted, when they change: nearest first, the
   * first `near` of them in sight. Nothing is wanted while neither the files nor the lines show.
   */
  readonly onWant: (tips: readonly string[], near: number, want: StatsWant) => void;
  readonly empty: ReactNode;
  readonly children?: ReactNode;
  readonly ref: Ref<BranchListHandle>;
}

/** The same list as long as it holds the same: what is given it is not drawn again. */
function useSame(columns: readonly BranchColumn[]): readonly BranchColumn[] {
  const [kept, setKept] = useState(columns);
  if (kept === columns || kept.join() === columns.join()) return kept;
  setKept(columns);
  return columns;
}

/** The branches, one a row, with only those in sight in the page: there can be thousands. */
export function BranchList({
  lines,
  words,
  tips,
  standing,
  base,
  baseLabel,
  comparing,
  onChooseBase,
  showRemotes,
  columns: chosenColumns,
  sort,
  canSortByStanding,
  onSort,
  chosen,
  focused,
  onPress,
  onOpen,
  onDifference,
  onFetch,
  onLook,
  onSelectAway,
  onMenu,
  onKey,
  onVisible,
  changes,
  onWant,
  empty,
  children,
  ref,
}: BranchListProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(0);
  const [height, setHeight] = useState(0);
  const [width, setWidth] = useState(0);
  const [labels] = useState(() => new ColumnText(document.body));
  const dates = useApp((state) => state.settings.dateFormat);
  // (Before it is drawn first: the columns depend on the room there is.)
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => {
      // Hidden, it keeps what it had.
      if (element.clientWidth === 0) return;
      setHeight(element.clientHeight);
      setWidth(element.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const page = Math.max(1, Math.floor((height - HEAD_HEIGHT) / ROW_HEIGHT));

  // The one in focus is in sight: from the keyboard, or when the list is sorted another way.
  const focusIndex = focused === undefined ? -1 : lines.findIndex((line) => line.id === focused);
  const reveal = useCallback((index: number) => {
    const element = scroller.current;
    if (!element || index < 0) return;
    const top = index * ROW_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight - HEAD_HEIGHT)
      element.scrollTop = top + ROW_HEIGHT - element.clientHeight + HEAD_HEIGHT;
  }, []);
  useEffect(() => reveal(focusIndex), [reveal, focusIndex, focused]);

  const from = Math.max(0, Math.min(first, lines.length) - SPARE);
  const to = Math.min(lines.length, first + page + STEP + SPARE);
  const shown = lines.slice(from, to);
  const inSight = shown.flatMap((line) => ('item' in line && line.item.tip) || []).join(' ');
  useEffect(() => {
    if (inSight) onVisible?.(inSight.split(' '));
  }, [inSight, onVisible]);

  // ---- columns ------------------------------------------------------------------------------

  const [pull, setPull] = useState<ColumnPull<BranchColumn>>();
  const fit = useMemo(
    () =>
      fitBranchColumns(
        pull
          ? { ...chosenColumns, widths: { ...chosenColumns.widths, [pull.column]: pull.width } }
          : chosenColumns,
        width,
        dates,
      ),
    [chosenColumns, pull, width, dates],
  );
  useImperativeHandle(
    ref,
    () => ({
      fit,
      focus: () => list.current?.focus({ preventScroll: true }),
      toTop: () => scroller.current?.scrollTo({ top: 0 }),
    }),
    [fit],
  );
  // The flexible tracks can resize without drawing the rows again. Only these change their text.
  const { author, date, sha, files, lines: lineWidth } = fit.widths;
  const widths = useMemo(
    () => ({ author, date, sha, files, lines: lineWidth }),
    [author, date, sha, files, lineWidth],
  );
  const columns = useSame(fit.shown);
  const said = useSame(chosenColumns.order.filter((column) => !chosenColumns.hidden.includes(column)));
  const starts = columnStarts(fit);
  const fitToText = (column: BranchColumn) => {
    const element = scroller.current;
    if (!element || !canResize(fit, column)) return;
    // Measure the full values, even when the cells currently hold icons or abbreviations.
    if (isCommitColumn(column)) {
      let widest = column === 'author' ? NAME_WIDTH : COLUMN_WIDTHS[column];
      const start = Math.floor(element.scrollTop / ROW_HEIGHT);
      const end = Math.ceil((element.scrollTop + element.clientHeight - HEAD_HEIGHT) / ROW_HEIGHT);
      for (const line of lines.slice(start, end)) {
        if (!('item' in line)) continue;
        const { item } = line;
        if (column === 'author') {
          const person = authorOf(item, tips);
          if (person) widest = Math.max(widest, labels.personWidth(person.name, META_SIZE));
        } else if (column === 'date') {
          if (item.date) widest = Math.max(widest, labels.dateWidth(item.date, META_SIZE));
        } else if (column === 'sha') {
          widest = Math.max(widest, labels.hashWidth(item.tip));
        } else {
          const stats = changes?.of(item.tip);
          if (stats) widest = Math.max(widest, labels.countWidth(column, stats));
        }
      }
      setColumnWidth(column, widthWithin(fit, column, Math.ceil(widest)));
      return;
    }
    // The branch-specific cells keep their full contents. Measure their natural grid tracks.
    const grid = element.style.getPropertyValue('--lf-columns');
    element.style.setProperty('--lf-columns', branchGrid(fit, column));
    const cells = element.querySelectorAll(`[data-columns] > :nth-child(${fit.shown.indexOf(column) + 1})`);
    const widest = Math.max(...[...cells].map((cell) => cell.getBoundingClientRect().width));
    element.style.setProperty('--lf-columns', grid);
    setColumnWidth(column, widthWithin(fit, column, Math.ceil(widest)));
  };

  const controls = useColumnControls<BranchColumn>({
    columns,
    order: chosenColumns.order,
    widths: fit.widths,
    starts,
    width,
    height,
    list,
    pull,
    setPull,
    setWidth: setColumnWidth,
    setOrder: (order) => setBranchColumns({ ...chosenColumns, order }),
    widthWithin: (column, to) => widthWithin(fit, column, to),
    edgeAfter: (column) => edgeAfter(fit, column),
    canResize: (column) => canResize(fit, column),
    fitToText,
    menu: (column) => headingMenuEntries(fit, column, fitToText),
    names: BRANCH_COLUMN_NAMES,
  });
  // ---- what branches change -----------------------------------------------------------------

  const want: StatsWant = columns.includes('lines') ? 'lines' : columns.includes('files') ? 'files' : 'none';
  /** Why a branch has no counts, for those that will have none; 'none': there is nothing to count. */
  const uncountedOf = (item: BranchItem): Uncounted | 'none' | undefined => {
    if (want === 'none' || !changes || item.unfetched || isBase(item, base)) return 'none';
    const stands = standing(item.tip);
    if (stands?.merged) return 'none';
    return stands || comparing ? changes.uncounted(item.tip) : 'none';
  };
  const wantedOf = (some: readonly Line[]) =>
    want === 'none'
      ? []
      : some.flatMap((line) =>
          'item' in line && line.item.tip && uncountedOf(line.item) !== 'none' ? [line.item.tip] : [],
        );
  // Those in sight first, then the ones below and above them.
  const near = wantedOf(lines.slice(first, first + page + STEP));
  const wanted = [
    ...near,
    ...wantedOf(lines.slice(first + page + STEP, to)),
    ...wantedOf(lines.slice(from, first)),
  ].join(' ');
  const nearCount = near.length;
  useEffect(
    () => onWant(wanted ? wanted.split(' ') : [], nearCount, want),
    [onWant, wanted, nearCount, want],
  );

  // ---- headings -----------------------------------------------------------------------------

  const sinceLeft = base === undefined ? '' : ` since a branch left ${baseLabel}`;
  const headings: Readonly<
    Record<
      BranchColumn,
      { label: string; name?: string; sort?: SortKey; auto?: boolean; note?: string; title?: string }
    >
  > = {
    name: {
      label: 'Branch',
      sort: 'name',
      note: words.length > 0 && !sort ? 'best match first' : undefined,
    },
    remote: { label: 'Remote', sort: 'remote' },
    subject: { label: 'Latest commit' },
    author: { label: 'Author', sort: 'author' },
    date: { label: 'Date', sort: 'date', auto: words.length === 0 },
    files: { label: 'Files', title: `Files changed${sinceLeft}` },
    lines: { label: 'Lines', title: `Lines added and removed${sinceLeft}` },
    standing: {
      label: base === undefined ? 'Compared' : 'Vs.',
      name: base === undefined ? undefined : baseLabel,
      sort: canSortByStanding ? 'standing' : undefined,
      title: base === undefined ? undefined : `Commits of its own, and commits of ${base} it lacks`,
    },
    sha: { label: 'Commit', title: 'The latest commit’s hash' },
  };
  return (
    <div
      ref={scroller}
      className={`${styles.scroller} ${columnStyles.surface}`}
      data-avatars={fit.avatars || undefined}
      data-dragging={controls.dragging}
      style={{ '--lf-columns': branchGrid(fit) } as CSSProperties}
      onScroll={(event) => {
        const row = Math.floor(event.currentTarget.scrollTop / ROW_HEIGHT);
        setFirst(row - (row % STEP));
      }}
    >
      <div {...controls.toolbar} className={`${styles.head} ${columnStyles.head}`} data-columns>
        {columns.map((column) => {
          const { label, sort: key, ...rest } = headings[column];
          const heading = controls.heading(column);
          return (
            <div key={column} {...controls.cell(column)}>
              <Heading
                {...rest}
                labels={labels}
                width={fit.widths[column]!}
                resizable={canResize(fit, column)}
                label={label}
                column={key}
                sort={sort}
                {...heading}
                onSort={(by, { detail }) => {
                  if (detail === 0 || !controls.dragged.current) onSort(by);
                }}
              />
              {column === 'standing' ? (
                <button
                  type="button"
                  className={styles.headAction}
                  aria-label={
                    base === undefined
                      ? 'Compare the branches with one of them'
                      : `Compared with ${base}. Compare with another branch`
                  }
                  title="Compare with another branch…"
                  aria-haspopup="dialog"
                  onClick={(event) => onChooseBase(event.currentTarget)}
                >
                  <Icon name={comparing ? 'loading' : 'git-compare'} spin={comparing} />
                </button>
              ) : null}
              {controls.edge(column)}
            </div>
          );
        })}
        {controls.guide}
      </div>
      {lines.length === 0 ? (
        empty
      ) : (
        <div
          ref={list}
          className={styles.rows}
          role="listbox"
          aria-label="Branches"
          aria-multiselectable="true"
          tabIndex={0}
          aria-activedescendant={
            focusIndex >= from && focusIndex < to ? rowId(lines[focusIndex]!.id) : undefined
          }
          style={{ height: lines.length * ROW_HEIGHT }}
          onKeyDown={(event) => {
            if (onKey(event, page)) event.preventDefault();
          }}
        >
          {shown.map((line, at) => {
            if ('unfetched' in line)
              return (
                <UnfetchedLine
                  key={line.id}
                  unfetched={line.unfetched}
                  index={from + at}
                  count={lines.length}
                  focused={line.id === focused}
                  onLook={onLook}
                  onSelectAll={onSelectAway}
                />
              );
            const { item } = line;
            return (
              <BranchRow
                key={item.id}
                item={item}
                index={from + at}
                count={lines.length}
                words={words}
                author={authorOf(item, tips)}
                subject={tips?.commits[item.tip]?.[1]}
                standing={standing(item.tip)}
                base={baseLabel}
                isTheBase={isBase(item, base)}
                prefix={showRemotes && !item.local ? item.remote : undefined}
                columns={columns}
                labels={labels}
                widths={widths}
                dates={dates}
                said={said}
                changes={want === 'none' ? undefined : changes?.of(item.tip)}
                uncounted={uncountedOf(item)}
                chosen={chosen.has(item.id)}
                focused={item.id === focused}
                onPress={onPress}
                onOpen={onOpen}
                onDifference={onDifference}
                onMenu={onMenu}
                onFetch={onFetch}
              />
            );
          })}
        </div>
      )}
      {children}
    </div>
  );
}
