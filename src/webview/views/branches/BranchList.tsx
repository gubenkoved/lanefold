import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react';
import type { BranchAuthor, BranchTips } from '../../../shared/branches';
import { Icon } from '../../components/Icon';
import { SyncCount } from '../../components/SyncCount';
import { absoluteTime, goneText, relativeTime } from '../../graph/format';
import { Avatar } from '../log/parts';
import type { BranchColumn } from './branchColumns';
import {
  authorOf,
  isBase,
  markedName,
  type BranchItem,
  type Line,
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

export const rowId = (id: string) => `branch-item-${id}`;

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
  hidden,
  chosen,
  focused,
  onPress,
  onOpen,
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
  hidden: readonly BranchColumn[];
  chosen: boolean;
  focused: boolean;
  onPress: (item: BranchItem, event: MouseEvent) => void;
  onOpen: (item: BranchItem) => void;
  onMenu: (item: BranchItem, event: MouseEvent<HTMLElement>) => void;
  onFetch: (item: BranchItem) => void;
}) {
  const { local, tracking, name } = item;
  const shows = (column: BranchColumn) => !hidden.includes(column);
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
  return (
    <div
      id={rowId(item.id)}
      role="option"
      // The icons and columns, in words.
      aria-label={[
        prefix ? `${prefix}/${name}` : name,
        whereabouts(item),
        shows('subject') && subject,
        shows('author') && author?.name,
        shows('date') && item.date ? relativeTime(item.date) : '',
        !shows('standing')
          ? ''
          : isTheBase || standing?.own === undefined
            ? standing?.merged && `Merged into ${base}`
            : standingText(standing.own, standing.behind!, base),
      ]
        .filter(Boolean)
        .join(', ')}
      aria-selected={chosen}
      aria-setsize={count}
      aria-posinset={index + 1}
      className={styles.row}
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
      <span className={styles.name} title={prefix ? `${prefix}/${name}` : name}>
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
          {prefix ? <span className={styles.prefix}>{prefix}/</span> : null}
          {markedName(name, words).map((part, at) =>
            part.hit ? <mark key={at}>{part.text}</mark> : <span key={at}>{part.text}</span>,
          )}
        </span>
        {local && tracking ? (
          <Icon name="cloud" className={styles.both} title={`Also on ${item.remote}`} />
        ) : null}
        {local?.gone ? (
          <Icon
            name="debug-disconnect"
            className={styles.both}
            title={`${local.upstream} ${goneText(local)}`}
          />
        ) : null}
        {local?.ahead ? (
          <SyncCount direction="up" count={local.ahead} title={`${many(local.ahead, 'commit')} to push`} />
        ) : null}
        {local?.behind ? (
          <SyncCount
            direction="down"
            count={local.behind}
            title={`${many(local.behind, 'commit')} to pull`}
          />
        ) : null}
        {shows('standing') ? null : fetch}
      </span>
      {shows('subject') ? (
        <span className={styles.subject} title={subject}>
          {subject}
        </span>
      ) : null}
      {shows('author') ? (
        <span className={styles.author} title={author && `${author.name} <${author.email}>`}>
          {author ? (
            <>
              <Avatar name={author.name} email={author.email} size={18} />
              <span className={styles.authorName}>{author.name}</span>
            </>
          ) : null}
        </span>
      ) : null}
      {shows('date') ? (
        <span className={styles.date} title={item.date ? absoluteTime(item.date) : undefined}>
          {item.date ? relativeTime(item.date) : null}
        </span>
      ) : null}
      {shows('standing') ? (
        <span className={styles.standing}>
          {fetch ? (
            fetch
          ) : isTheBase || !standing ? null : standing.merged ? (
            <span className={styles.merged} title={`${base} has all its commits`}>
              <Icon name="git-merge" /> Merged
            </span>
          ) : standing.own === undefined ? null : (
            <>
              <span className={styles.own} title={`${many(standing.own, 'commit')} of its own`}>
                <Icon name="arrow-small-up" />
                {standing.own.toLocaleString()}
              </span>
              <span title={`${many(standing.behind!, 'commit')} behind ${base}`}>
                <Icon name="arrow-small-down" />
                {standing.behind!.toLocaleString()}
              </span>
            </>
          )}
        </span>
      ) : null}
    </div>
  );
});

function Heading({
  label,
  column,
  sort,
  auto,
  onSort,
  note,
  title,
}: {
  label: string;
  column?: SortKey;
  sort: Sort | undefined;
  /** The list is in this column's order without having been asked to. */
  auto?: boolean;
  onSort: (key: SortKey) => void;
  note?: string;
  title?: string;
}) {
  if (!column)
    return (
      <span className={styles.heading} title={title}>
        <span className={styles.headingText}>{label}</span>
      </span>
    );
  const on = sort?.key === column || (!sort && auto);
  const reverse = sort?.key === column && sort.reverse;
  return (
    <button
      type="button"
      className={styles.heading}
      aria-pressed={on}
      aria-label={`Sort by ${label.toLowerCase()}${on ? (reverse ? ' (now the other way round)' : ' (now)') : ''}`}
      title={title ?? `Sort by ${label.toLowerCase()}`}
      onClick={() => onSort(column)}
    >
      <span className={styles.headingText}>{label}</span>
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
}: {
  unfetched: Unfetched;
  index: number;
  count: number;
  focused: boolean;
  onLook: (remote: string) => void;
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
      {state === 'known' ? <Icon name="refresh" className={styles.again} /> : null}
    </div>
  );
}

export interface BranchListHandle {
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
  /** The columns left out. */
  readonly hidden: readonly BranchColumn[];
  /** A right-click on the headings. */
  readonly onHeadMenu: (at: { x: number; y: number }) => void;
  readonly sort: Sort | undefined;
  /** Whether they can be sorted by where they stand (git counts for all of them). */
  readonly canSortByStanding: boolean;
  readonly onSort: (key: SortKey) => void;
  readonly chosen: ReadonlySet<string>;
  readonly focused: string | undefined;
  readonly onPress: (item: BranchItem, event: MouseEvent) => void;
  readonly onOpen: (item: BranchItem) => void;
  /** Fetches a branch that is not here; asks a remote for all it has. */
  readonly onFetch: (item: BranchItem) => void;
  readonly onLook: (remote: string) => void;
  readonly onMenu: (item: BranchItem, event: MouseEvent<HTMLElement>) => void;
  /** A key pressed in the list; true when it did something. `page`: rows in sight. */
  readonly onKey: (event: KeyboardEvent<HTMLElement>, page: number) => boolean;
  /** The commits of the branches in sight, when they change (counted for on demand). */
  readonly onVisible?: (tips: readonly string[]) => void;
  readonly empty: ReactNode;
  readonly children?: ReactNode;
  readonly ref: Ref<BranchListHandle>;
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
  hidden,
  onHeadMenu,
  sort,
  canSortByStanding,
  onSort,
  chosen,
  focused,
  onPress,
  onOpen,
  onFetch,
  onLook,
  onMenu,
  onKey,
  onVisible,
  empty,
  children,
  ref,
}: BranchListProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [first, setFirst] = useState(0);
  const [height, setHeight] = useState(0);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => list.current?.focus({ preventScroll: true }),
      toTop: () => scroller.current?.scrollTo({ top: 0 }),
    }),
    [],
  );
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry!.contentRect.height > 0) setHeight(entry!.contentRect.height);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const shows = (column: BranchColumn) => !hidden.includes(column);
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

  return (
    <div
      ref={scroller}
      className={styles.scroller}
      data-hidden={hidden.join(' ')}
      onScroll={(event) => {
        const row = Math.floor(event.currentTarget.scrollTop / ROW_HEIGHT);
        setFirst(row - (row % STEP));
      }}
    >
      <div
        className={styles.head}
        role="group"
        aria-label="Sort branches"
        onContextMenu={(event) => {
          event.preventDefault();
          onHeadMenu({ x: event.clientX, y: event.clientY });
        }}
      >
        <Heading
          label="Branch"
          column="name"
          sort={sort}
          onSort={onSort}
          note={words.length > 0 && !sort ? 'best match first' : undefined}
        />
        {shows('subject') ? (
          <span className={styles.headSubject}>
            <Heading label="Latest commit" sort={sort} onSort={onSort} />
          </span>
        ) : null}
        {shows('author') ? (
          <span className={styles.headAuthor}>
            <Heading label="Author" column="author" sort={sort} onSort={onSort} />
          </span>
        ) : null}
        {shows('date') ? (
          <Heading label="Date" column="date" sort={sort} auto={words.length === 0} onSort={onSort} />
        ) : null}
        {shows('standing') ? (
          <span className={styles.headStanding}>
            <Heading
              label={base === undefined ? 'Compared' : `Vs. ${baseLabel}`}
              column={canSortByStanding ? 'standing' : undefined}
              sort={sort}
              onSort={onSort}
              title={base === undefined ? undefined : `Commits of its own, and commits of ${base} it lacks`}
            />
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
          </span>
        ) : null}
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
                hidden={hidden}
                chosen={chosen.has(item.id)}
                focused={item.id === focused}
                onPress={onPress}
                onOpen={onOpen}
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
