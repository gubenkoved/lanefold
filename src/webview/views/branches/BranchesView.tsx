import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import { COUNT_LIMIT, type BranchStandings } from '../../../shared/branches';
import { searchTerm } from '../../../shared/historyFilter';
import { distinctRefName } from '../../../shared/models';
import { errorText } from '../../bridge/errorText';
import { EmptyState } from '../../components/EmptyState';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/IconButton';
import { LoadingState } from '../../components/LoadingState';
import { openMenu, pointOf, type MenuAnchor, type MenuEntry } from '../../components/Menu';
import { openPicker, type PickerItem } from '../../components/Picker';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { usePanelSize } from '../../components/usePanelSize';
import type { StatsWant } from '../../graph/commitStats';
import { LogModel } from '../../graph/logModel';
import { useHost } from '../../hostContext';
import { fitPane, useStacked } from '../../state/detailsPlacement';
import { useFavoriteRefs } from '../../state/favorites';
import { useBranchesSearch } from '../../state/branchesSearch';
import { chooseFetched, fetchFromNowOn, fetchOnce } from '../../state/fetchChoice';
import { useQuery, useRepoVersion } from '../../state/queries';
import { useNarrowedRemotes, useRemotes } from '../../state/remotes';
import { showInLog, useApp } from '../../state/store';
import { revLabel, type TabModel } from '../../state/tabs';
import { useFocusWhenShown } from '../../state/viewFocus';
import { openRefsTab, showRefMenu } from '../log/logMenus';
import { DetailsButton } from '../log/LogToolbar';
import { useElementWidth, usePersistentFlag } from '../log/LogView';
import { ActionButton, ErrorLine } from '../log/parts';
import { favoriteEntry } from '../log/refDisplay';
import { deleteRefsEntries, fetchEntries, refsEntries, type RefsContext } from '../log/refsMenu';
import { customRevision, refPickerItems } from '../refItems';
import { allSettingsEntry, lookEntries, placementMenu } from '../viewOptions';
import { agesOf, isOfAge, USUAL_AGES, type Age } from './ages';
import {
  OneBranch,
  Overview,
  SeveralBranches,
  SeveralUnfetched,
  UnfetchedBranch,
  type DetailsContext,
} from './BranchDetails';
import {
  authorOf,
  branchItems,
  branchSources,
  byRemote,
  extendedTo,
  findBranches,
  findUnfetched,
  idsBetween,
  isBase,
  justSource,
  limitsWhere,
  linesOf,
  listsRemote,
  mainBranch,
  nextSort,
  NO_FILTER,
  refOfItem,
  refsOfItem,
  sameKind,
  standingsOf,
  stopsAt,
  toggleOnly,
  toggleSource,
  unfetchedItems,
  type BranchFilter,
  type BranchItem,
  type Line,
  type Merged,
  type OpenDifference,
  type Sort,
  type Unfetched,
  type Where,
} from './branchItems';
import { BranchChanges } from './branchChanges';
import { branchColumnsMenu, useBranchColumns } from './branchColumns';
import { BranchList, rowId, type BranchListHandle } from './BranchList';
import { authorsText, branches, MERGED_TEXT, sourceName, whereText } from './branchText';
import { unfetchedEntries, type FetchActions } from './unfetchedMenu';
import styles from './BranchesView.module.css';

const LIST_WIDTH = 420;
const LIST_HEIGHT = 130;
const MIN_WIDTH = 260;
const MIN_HEIGHT = 140;
/** Narrower than this, the author and merged filters share a button; then all filters do. */
const FOLD_SOME = 1040;
const FOLD_ALL = 740;

/** Nothing counted yet: one object, so that what depends on it stays as it is. */
const NO_COUNTS: BranchStandings['counts'] = {};

// Without a branch to compare with there is nothing to follow.
const NEVER = () => () => undefined;
const ZERO = () => 0;

export interface BranchesViewProps {
  readonly tab: TabModel;
  readonly repoId: string;
  readonly active: boolean;
}

/** What a remote said of the branches it has. */
interface Answer {
  readonly state: 'asking' | 'known' | 'failed';
  readonly names?: readonly string[];
  readonly error?: string;
}

/** Every branch, here and on the remotes: to find some of them, and act on one or on many. */
export function BranchesView({ tab, repoId, active }: BranchesViewProps) {
  const { rpc } = useHost();
  const version = useRepoVersion(rpc, repoId, ['refs', 'head', 'config']);
  const refsQuery = useQuery(active ? `${repoId}:${version}` : undefined, () =>
    rpc.call('repo.refs', { repoId }),
  );
  const [lastSnapshot, setLastSnapshot] = useState(refsQuery.data);
  if (refsQuery.data && refsQuery.data !== lastSnapshot) setLastSnapshot(refsQuery.data);
  const snapshot = refsQuery.data ?? lastSnapshot;
  const configured = useRemotes(repoId);
  const remotes = useMemo(() => (configured ?? []).map((remote) => remote.name), [configured]);
  const favorites = useFavoriteRefs(repoId);
  const tipsQuery = useQuery(active && snapshot ? `${repoId}:${version}` : undefined, (signal) =>
    rpc.call('branches.tips', { repoId }, { signal }),
  );
  const [tips, setTips] = useState(tipsQuery.data);
  if (tipsQuery.data && tipsQuery.data !== tips) setTips(tipsQuery.data);

  /** The button that asked for the list of authors before they were known: it opens once they are. */
  const authorsAt = useRef<MenuAnchor>(undefined);
  useEffect(() => {
    const button = authorsAt.current;
    if (!tips || !button) return;
    authorsAt.current = undefined;
    // Not over what somebody went on to meanwhile.
    if (button instanceof HTMLElement && button === document.activeElement) button.click();
  }, [tips]);

  const all = useMemo(() => (snapshot ? branchItems(snapshot.refs, remotes) : []), [snapshot, remotes]);
  const sources = useMemo(() => branchSources(all, remotes), [all, remotes]);
  const sourceIds = useMemo(() => sources.map(({ source }) => source), [sources]);
  /** When the list was read: ages are counted from it, all from the same moment. */
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => Math.floor(Date.now() / 1000), [snapshot]);

  // ---- compared with ------------------------------------------------------------------------

  const main = useMemo(() => {
    const ref = snapshot && mainBranch(snapshot);
    return ref && distinctRefName(ref, snapshot.refs);
  }, [snapshot]);
  const base = tab.branches?.base ?? main;
  const baseLabel = useMemo(() => {
    if (base === undefined) return '';
    const names = all.filter((item) => isBase(item, base)).map((item) => item.name);
    const name = names[0];
    // By its name alone, unless another remote has one of that name.
    return name !== undefined && all.filter((item) => item.name === name).length === 1
      ? name
      : revLabel(base);
  }, [all, base]);
  const standingsQuery = useQuery(
    active && snapshot && base !== undefined ? `${repoId}:${version}:${base}` : undefined,
    (signal) =>
      rpc.call('branches.standings', { repoId, base: base! }, { signal }).then((data) => ({ base, data })),
  );
  const [known, setKnown] = useState(standingsQuery.data);
  if (standingsQuery.data && standingsQuery.data !== known) setKnown(standingsQuery.data);
  const standings = known?.base === base ? known?.data : undefined;
  // Git before 2.41 does not count for all branches at once: only for those in sight.
  const [counted, setCounted] = useState<{ base?: string; counts: BranchStandings['counts'] }>({
    counts: NO_COUNTS,
  });
  const counts = standings && counted.base === standings.base ? counted.counts : NO_COUNTS;
  const standing = useMemo(() => standingsOf(standings, counts), [standings, counts]);
  const asked = useRef<{ base?: string; tips: Set<string> }>({ tips: new Set() });
  const countInSight = useCallback(
    (inSight: readonly string[]) => {
      if (!standings?.merged || base === undefined) return;
      if (asked.current.base !== standings.base) asked.current = { base: standings.base, tips: new Set() };
      const { tips: before } = asked.current;
      const missing = [...new Set(inSight)].filter((tip) => !before.has(tip)).slice(0, COUNT_LIMIT);
      if (missing.length === 0) return;
      for (const tip of missing) before.add(tip);
      rpc.call('branches.count', { repoId, base, tips: missing }).then(
        (more) =>
          setCounted((last) => ({
            base: standings.base,
            counts: last.base === standings.base ? { ...last.counts, ...more } : more,
          })),
        // Asked for again the next time they are in sight.
        () => missing.forEach((tip) => before.delete(tip)),
      );
    },
    [rpc, repoId, base, standings],
  );
  // What each changes since it left the base: read for those in sight, while its columns show.
  const changes = useMemo(
    () => (base === undefined ? undefined : new BranchChanges(rpc, repoId)),
    [rpc, repoId, base],
  );
  useSyncExternalStore(changes?.subscribe ?? NEVER, changes?.snapshot ?? ZERO);
  useEffect(() => () => changes?.stop(), [changes]);
  const comparedWith = standings?.base;
  const openDifference = useCallback<OpenDifference>(
    (item, side) => {
      if (!snapshot || !comparedWith || !base) return;
      const ref = refOfItem(item);
      const title = `${ref.short} ${side} ${baseLabel}`;
      const other = snapshot.refs.find(
        (r) => r.kind !== 'tag' && r.target === comparedWith && (r.name === base || r.short === base),
      );
      if (!other) {
        // Tags, HEAD and arbitrary revisions have no branch predicate. Use the exact
        // objects compared, even for revisions that would be unsafe in a search.
        const [include, exclude] = side === 'ahead' ? [item.tip, comparedWith] : [comparedWith, item.tip];
        openRefsTab([include, '^' + exclude], title);
        return;
      }
      const [include, exclude] = side === 'ahead' ? [ref, other] : [other, ref];
      useApp.getState().addTab({
        kind: 'log',
        title,
        view: { scope: { type: 'all' } },
        search: searchTerm('branch', include.name) + ' ' + searchTerm('exclude', exclude.name),
        searchFilter: true,
      });
    },
    [snapshot, comparedWith, base, baseLabel],
  );
  const wantChanges = useCallback(
    (tips: readonly string[], near: number, want: StatsWant) => {
      if (comparedWith === undefined) return;
      changes?.want(comparedWith, active ? tips : [], near, active ? want : 'none');
    },
    [changes, comparedWith, active],
  );
  const chooseBase = (anchor: MenuAnchor) => {
    if (!snapshot) return;
    const items: PickerItem[] = refPickerItems(snapshot, { includeHead: true });
    openPicker(anchor, {
      title: 'Compare the branches with',
      placeholder: 'Branch, tag or commit hash',
      items:
        main === undefined
          ? items
          : [
              { value: '', label: main, description: 'the main branch', icon: 'home', group: 'Default' },
              ...items,
            ],
      custom: customRevision,
      onPick: ([picked]) =>
        picked !== undefined &&
        useApp.getState().updateTab(tab.id, { branches: { base: picked || undefined } }),
    });
  };

  // ---- finding ------------------------------------------------------------------------------

  const [filter, setFilter] = useState<BranchFilter>(NO_FILTER);
  const [sort, setSort] = useState<Sort>();
  const deferred = useDeferredValue(filter);
  const columns = useBranchColumns((state) => state.columns);
  // Not by what the list does not show, nor by what git could not count for all of them.
  const order =
    sort && (columns.hidden.includes(sort.key) || (sort.key === 'standing' && standings?.merged))
      ? undefined
      : sort;
  const found = useMemo(
    () => findBranches(all, deferred, order, { tips, standing, base, now }),
    [all, deferred, order, tips, standing, base, now],
  );
  const { items } = found;
  // What the remotes have beyond what is fetched: looked for by name, when someone asks.
  const narrowed = useNarrowedRemotes(repoId, remotes, active);
  const [askedOf, setAskedOf] = useState<Readonly<Record<string, Answer>>>({});
  const look = useCallback(
    (remote: string) => {
      const answer = (value: Answer) =>
        setAskedOf((last) => ({
          ...last,
          // (Asked again: what it said before stays in sight meanwhile.)
          [remote]: value.state === 'known' ? value : { ...last[remote], ...value },
        }));
      answer({ state: 'asking' });
      rpc.call('remote.branches', { repoId, remote }).then(
        (names) => answer({ state: 'known', names }),
        (error: unknown) => answer({ state: 'failed', error: errorText(error) }),
      );
    },
    [rpc, repoId],
  );
  const { text: searched, unchecked, only, age: aged, authors: by, merged: state } = deferred;
  const byName = searched.trim() !== '' && aged === undefined && by.length === 0 && state === undefined;
  const unfetched = useMemo(
    () =>
      (byName ? narrowed : [])
        .filter((remote) => listsRemote({ unchecked, only }, remote))
        .map((remote): Unfetched => {
          const answer = askedOf[remote];
          const known = unfetchedItems(remote, answer?.names ?? [], all);
          return {
            remote,
            state: answer?.state ?? 'ask',
            error: answer?.error,
            items: findUnfetched(known, searched),
          };
        }),
    [byName, narrowed, unchecked, only, askedOf, all, searched],
  );
  const lines = useMemo(() => linesOf(items, unfetched), [items, unfetched]);
  const away = useMemo(() => unfetched.flatMap((group) => group.items), [unfetched]);
  const filtered =
    deferred.text.trim() !== '' ||
    limitsWhere(deferred, sourceIds) ||
    deferred.age !== undefined ||
    deferred.authors.length > 0 ||
    deferred.merged !== undefined;
  const list = useRef<BranchListHandle>(null);
  const search = useRef<HTMLInputElement>(null);
  // Opened with a search in place (the branches pane lists only so many).
  const sought = useBranchesSearch((state) => state.asked);
  const [taken, setTaken] = useState<typeof sought>();
  if (sought && sought !== taken) {
    setTaken(sought);
    setFilter({
      ...CLEARED,
      text: sought.text,
      unchecked: sought.here ? sourceIds.filter((source) => source !== 'local') : [],
    });
  }
  useEffect(() => {
    if (sought) useBranchesSearch.setState({ asked: undefined });
  }, [sought]);
  const change = (next: Partial<BranchFilter>) => {
    setFilter((last) => ({ ...last, ...next }));
    list.current?.toTop();
  };

  // ---- choosing -----------------------------------------------------------------------------

  const [chosenIds, setChosenIds] = useState<ReadonlySet<string>>(new Set());
  const [focusedId, setFocusedId] = useState<string>();
  const [anchorId, setAnchorId] = useState<string>();
  /** All of them are being fetched: those that came stay chosen, without any that did not. */
  const [bringing, setBringing] = useState(false);
  // What is chosen is always in the list: what a filter hides, no action reaches. And it is of one
  // kind: once some of it is fetched, the others are what is left to act on.
  const chosenItems = useMemo(() => {
    if (chosenIds.size === 0) return [];
    const [here, others] = [items, away].map((some) => some.filter((item) => chosenIds.has(item.id)));
    return here!.length > 0 && (bringing || others!.length === 0) ? here! : others!;
  }, [items, away, chosenIds, bringing]);
  const chosen = useMemo(() => new Set(chosenItems.map((item) => item.id)), [chosenItems]);
  const choose = (ids: Iterable<string>, focus?: string, anchor = focus) => {
    setChosenIds(new Set(ids));
    setBringing(false);
    if (focus !== undefined) setFocusedId(focus);
    setAnchorId(anchor);
  };
  /** What is chosen, if this can be chosen with it: else a new selection starts. */
  const chosenLike = (item: BranchItem) =>
    chosenItems[0] && sameKind(chosenItems[0], item) ? chosenItems.map(({ id }) => id) : [];
  const extendTo = (item: BranchItem, keep: boolean) => {
    const those = item.unfetched ? away : items;
    const from = those.some(({ id }) => id === anchorId) ? anchorId : undefined;
    choose(
      [...(keep ? chosenLike(item) : []), ...idsBetween(those, from, item.id)],
      item.id,
      from ?? item.id,
    );
  };
  const toggle = (item: BranchItem) => {
    const next = new Set(chosenLike(item));
    if (!next.delete(item.id)) next.add(item.id);
    choose(next, item.id);
  };
  const press = (item: BranchItem, event: MouseEvent) => {
    const add = event.ctrlKey || event.metaKey;
    if (event.shiftKey) extendTo(item, add);
    else if (add) toggle(item);
    else choose([item.id], item.id);
    list.current?.focus();
  };
  /** Chooses all of these; the first of them is in sight, unless one that is has the focus. */
  const chooseAll = (some: readonly BranchItem[]) => {
    const focused = some.some(({ id }) => id === focusedId) ? focusedId : some[0]?.id;
    choose(
      some.map(({ id }) => id),
      focused,
    );
    list.current?.focus();
  };

  // ---- what can be done ---------------------------------------------------------------------

  const model = useMemo(() => {
    const made = new LogModel(rpc, repoId, { scope: { type: 'all' } }, { stream: false });
    if (snapshot) made.setRefs(snapshot);
    return made;
  }, [rpc, repoId, snapshot]);
  const fetching: FetchActions = {
    once: (some) => {
      setBringing(true);
      fetchOnce(repoId, byRemote(some), look);
    },
    fromNowOn: (group) => {
      setBringing(group.names.length === chosenItems.length);
      fetchFromNowOn(repoId, group, askedOf[group.remote]?.names);
    },
  };
  const openItemsMenu = (
    some: readonly BranchItem[],
    event: Parameters<typeof showRefMenu>[2] & { readonly clientX: number; readonly clientY: number },
  ) => {
    const item = some[0];
    if (!item || !snapshot) return;
    if (item.unfetched) return openMenu(pointOf(event), unfetchedEntries(repoId, some, fetching));
    const refs: RefsContext = {
      repoId,
      all: snapshot.refs,
      head: snapshot.head,
      favorites,
      remotes,
      fetchOnly: true,
    };
    if (some.length === 1) {
      const ref = refOfItem(item);
      const fetching = fetchEntries(refs, item.tracking ? [item.tracking] : []);
      const counts = isBase(item, base) ? undefined : standing(item.tip);
      const differences: MenuEntry[] = [];
      if (counts?.own)
        differences.push({
          id: 'show-ahead',
          label: `Show commits ahead of ${baseLabel}`,
          count: counts.own,
          icon: 'arrow-small-up',
          onSelect: () => openDifference(item, 'ahead'),
        });
      if (counts?.behind)
        differences.push({
          id: 'show-behind',
          label: `Show commits behind ${baseLabel}`,
          count: counts.behind,
          icon: 'arrow-small-down',
          onSelect: () => openDifference(item, 'behind'),
        });
      showRefMenu({ rpc, repoId, model, remotes: configured }, ref, event, [
        ...differences,
        favoriteEntry(repoId, ref, favorites),
        // (A remote branch's own menu has the first of them already.)
        ...(item.local ? fetching : fetching.slice(1)),
      ]);
      return;
    }
    openMenu(
      pointOf(event),
      refsEntries(refs, some.map(refOfItem), undefined, { remove: 'Delete' }, some.flatMap(refsOfItem)),
    );
  };
  const onMenu = (item: BranchItem, event: MouseEvent<HTMLElement>) => {
    const some = chosen.has(item.id) ? chosenItems : [item];
    if (!chosen.has(item.id)) choose([item.id], item.id);
    openItemsMenu(some, event);
  };
  const remove = (anchor: MenuAnchor) => {
    const entries = deleteRefsEntries(chosenItems.flatMap(refsOfItem), remotes);
    if (entries.length === 1 && !entries[0]!.disabled) entries[0]!.onSelect();
    else if (entries.length > 0) openMenu(anchor, entries);
  };
  const open = (item: BranchItem) => {
    if (item.unfetched) fetching.once(chosen.has(item.id) ? chosenItems : [item]);
    else showInLog(repoId, item.tip);
  };
  /** All of the kind that is chosen, or in focus; else those that are here, if there are any. */
  const kindAt = (line: Line | undefined) => {
    const like = chosenItems[0] ?? (line && 'item' in line ? line.item : undefined);
    const isAway = like ? like.unfetched : line && away.length > 0;
    return isAway || items.length === 0 ? away : items;
  };
  const onKey = (event: KeyboardEvent<HTMLElement>, page: number): boolean => {
    const at = lines.findIndex((line) => line.id === focusedId);
    const line = lines[at];
    const item = line && 'item' in line ? line.item : undefined;
    const row = () => {
      const element = document.getElementById(rowId(focusedId ?? ''));
      const rect = (element ?? event.currentTarget).getBoundingClientRect();
      return { x: rect.left + 24, y: rect.bottom, about: element ?? undefined };
    };
    const move = (to: number, back = to < at) => {
      const target = Math.max(0, Math.min(lines.length - 1, to));
      if (event.shiftKey && item) {
        const end = extendedTo(lines, at, target);
        if (end) extendTo(end, false);
        return;
      }
      // Past a line that is only waiting, further on (or back, at the end of the list).
      const next =
        (back ? lines.slice(0, target + 1).findLast(stopsAt) : lines.slice(target).find(stopsAt)) ??
        lines.slice(0, target).findLast(stopsAt);
      if (!next) return;
      choose('item' in next ? [next.id] : [], next.id);
    };
    switch (event.key) {
      case 'ArrowDown':
        move(at + 1);
        return true;
      case 'ArrowUp':
        move(at < 0 ? 0 : at - 1);
        return true;
      case 'PageDown':
        move(at + page);
        return true;
      case 'PageUp':
        move(at - page);
        return true;
      case 'Home':
        move(0);
        return true;
      case 'End':
        move(lines.length - 1, true);
        return true;
      case 'Enter':
        if (line && 'unfetched' in line) look(line.unfetched.remote);
        else if (item) open(item);
        return true;
      case ' ':
        if (line && 'unfetched' in line) look(line.unfetched.remote);
        else if (item) toggle(item);
        return true;
      case 'a':
      case 'A':
        if (!event.ctrlKey && !event.metaKey) return false;
        chooseAll(kindAt(line));
        return true;
      case 'Escape':
        if (chosen.size === 0) return false;
        choose([]);
        return true;
      case 'Delete':
        remove(row());
        return true;
      case 'F10':
      case 'ContextMenu': {
        if (event.key === 'F10' && !event.shiftKey) return false;
        const { x, y, about } = row();
        const some = chosenItems.length > 0 ? chosenItems : item ? [item] : [];
        openItemsMenu(some, {
          type: 'contextmenu',
          currentTarget: about ?? null,
          clientX: x,
          clientY: y,
        });
        return true;
      }
      default:
        return false;
    }
  };
  const selectAway = (remote: string) => chooseAll(away.filter((item) => item.remote === remote));
  // The rows are drawn again only when they change: what they call stays the same function.
  const handlers = useRef({ press, onMenu });
  useLayoutEffect(() => {
    handlers.current = { press, onMenu };
  });
  const onPress = useCallback(
    (item: BranchItem, event: MouseEvent) => handlers.current.press(item, event),
    [],
  );
  const onRowMenu = useCallback(
    (item: BranchItem, event: MouseEvent<HTMLElement>) => handlers.current.onMenu(item, event),
    [],
  );
  const onOpen = useCallback(
    (item: BranchItem) => {
      if (!item.unfetched) showInLog(repoId, item.tip);
    },
    [repoId],
  );
  const onFetch = useCallback(
    (item: BranchItem) => fetchOnce(repoId, byRemote([item]), look),
    [repoId, look],
  );

  // ---- layout -------------------------------------------------------------------------------

  const [detailsOpen, setDetailsOpen] = usePersistentFlag('branches.details', true);
  const [width, setWidth] = usePersistentSize('branches.details', 352);
  const [height, setHeight] = usePersistentSize('branches.details.height', 220);
  const [rootRef, rootWidth] = useElementWidth<HTMLDivElement>();
  const [bodyRef, body] = usePanelSize();
  const stacked = useStacked(
    rootWidth,
    LIST_WIDTH + MIN_WIDTH + 1,
    body.height,
    LIST_HEIGHT + MIN_HEIGHT + 1,
  );
  const pane = stacked
    ? fitPane(height, MIN_HEIGHT, 900, body.height, LIST_HEIGHT)
    : fitPane(width, MIN_WIDTH, 640, body.width, LIST_WIDTH);
  useFocusWhenShown('branches', active && !!snapshot, () => {
    if (!search.current) return false;
    search.current.focus();
    return true;
  });

  if (!snapshot)
    return refsQuery.error ? (
      <ErrorLine error={refsQuery.error} />
    ) : (
      <LoadingState text="Reading the branches…" />
    );

  // ---- filters ------------------------------------------------------------------------------

  const whereSet = limitsWhere(filter, sourceIds);
  /** What to list branches from, checked off one after another: the menu stays open. */
  const whereEntries = (): (() => MenuEntry[]) => {
    // (As the menu has it: the view's own state follows a moment later.)
    let where: Where = { unchecked: filter.unchecked, only: filter.only };
    const set = (next: Where) => () => {
      where = next;
      change(next);
    };
    const onlyEntry = (only: 'local' | 'remote', label: string): MenuEntry => ({
      id: `only-${only}`,
      label,
      checked: where.only === only,
      stays: true,
      onSelect: set(toggleOnly(where, only, sourceIds)),
    });
    return () => {
      const left = sourceIds.filter((source) => !where.unchecked.includes(source));
      return [
        { kind: 'header', label: 'Show branches from' },
        ...sources.map((one): MenuEntry => {
          const checked = left.includes(one.source);
          return {
            id: `source-${one.source}`,
            label: sourceName(one),
            checked,
            count: one.count,
            stays: true,
            disabled: checked && left.length === 1,
            reason: 'One of them stays checked',
            hint: `A branch in two places shows while either is checked. Ctrl+Enter checks only ${sourceName(one)}.`,
            // (Nothing to leave out when it is the only one.)
            aside:
              checked && left.length === 1
                ? undefined
                : {
                    label: 'Only',
                    title: `Only ${sourceName(one)}`,
                    onSelect: set(justSource(one.source, sourceIds)),
                  },
            onSelect: set(toggleSource(where, one.source, sourceIds)),
          };
        }),
        { kind: 'separator' },
        onlyEntry('local', 'Local only, on no remote'),
        onlyEntry('remote', 'Remote only, with no local branch'),
      ];
    };
  };
  const pickAge = (anchor: MenuAnchor) => {
    const count = (age?: Age) => found.dates.filter(isOfAge(age, now)).length;
    const listed = new Map<string, Age>();
    const item = (age: Age): PickerItem => {
      listed.set(age.label, age);
      return { value: age.label, label: age.label, count: count(age) };
    };
    // One of your own stays in the list while it is set.
    const own = filter.age && !USUAL_AGES.flat().some(({ label }) => label === filter.age!.label);
    const offered = [...(own ? [[filter.age!]] : []), ...USUAL_AGES];
    openPicker(anchor, {
      title: 'Latest commit',
      placeholder: '6 months, 2y, 2024, Mar 2025',
      icon: 'history',
      items: [
        { value: '', label: 'Any age', count: count() },
        ...offered.flatMap((part) => part.map((age, index) => ({ ...item(age), apart: index === 0 }))),
      ],
      selected: [filter.age?.label ?? ''],
      suggest: (text) => agesOf(text, now).map(item),
      empty: 'Try 6 months, over 2 years, 2024, Mar 2025 or 3 to 6 months.',
      onPick: ([label = '']) => change({ age: listed.get(label) }),
    });
  };
  const pickAuthors = (anchor: MenuAnchor) => {
    if (!tips) {
      authorsAt.current = anchor;
      return;
    }
    const total = new Map<string, number>(filter.authors.map((name) => [name, 0]));
    for (const item of all) {
      const name = authorOf(item, tips)?.name;
      if (name !== undefined) total.set(name, (total.get(name) ?? 0) + 1);
    }
    const mine = tips?.authors.find((author) => author.email === tips.self)?.name;
    const count = (name: string) => found.authors.get(name) ?? 0;
    // Those checked first, then you, then those with the most of what the other filters find.
    const order = (name: string) => (filter.authors.includes(name) ? 0 : name === mine ? 1 : 2);
    const authors = [...total].toSorted(
      ([a, m], [b, n]) => order(a) - order(b) || count(b) - count(a) || n - m || a.localeCompare(b),
    );
    openPicker(anchor, {
      title: 'Latest commit by',
      placeholder: 'Name',
      items: [
        { value: '', label: 'Any author', icon: 'organization', none: true },
        ...authors.map(([name]) => ({
          value: name,
          label: name,
          description: name === mine ? 'you' : undefined,
          icon: 'account',
          count: count(name),
        })),
      ],
      multi: 'live',
      selected: filter.authors,
      except: { label: 'Everyone but these', on: !!filter.exceptAuthors },
      empty: 'No such author',
      onPick: (names, except) => change({ authors: names, exceptAuthors: except }),
    });
  };
  const mergedEntries = (anchor: Element): MenuEntry[] => {
    if (base === undefined) return [];
    const option = (id: string, label: string, state: Merged | undefined): MenuEntry => ({
      id,
      label,
      checked: filter.merged === state,
      count: found.merged[state ?? 'any'],
      onSelect: () => change({ merged: state }),
    });
    return [
      { kind: 'header', label: `Compared with ${baseLabel}`, name: baseLabel },
      option('merged-any', 'Any status', undefined),
      option('merged', MERGED_TEXT.merged, 'merged'),
      option('own', MERGED_TEXT.own, 'own'),
      { kind: 'separator' },
      compareEntry(anchor),
    ];
  };
  const compareEntry = (anchor: Element, hint?: string): MenuEntry => ({
    id: 'compare-with',
    label: 'Compare with another branch…',
    icon: 'git-compare',
    hint,
    onSelect: () => chooseBase(anchor),
  });
  const button = (
    label: string,
    set: boolean,
    name: string,
    open: (anchor: Element) => void,
    popup: 'menu' | 'dialog' = 'menu',
  ) => (
    <button
      type="button"
      className={styles.filter}
      data-set={set}
      aria-haspopup={popup}
      aria-label={label.startsWith(name) ? label : `${name}: ${label}`}
      title={label.startsWith(name) ? label : `${name}: ${label}`}
      onClick={(event) => open(event.currentTarget)}
    >
      <span>{label}</span>
      <Icon name="chevron-down" />
    </button>
  );
  const foldAll = rootWidth > 0 && rootWidth < FOLD_ALL;
  const foldSome = rootWidth > 0 && rootWidth < FOLD_SOME;
  const folded =
    Number(filter.authors.length > 0) +
    Number(filter.merged !== undefined) +
    (foldAll ? Number(whereSet) + Number(filter.age !== undefined) : 0);
  const openFolded = (anchor: Element) => {
    const where = whereEntries();
    openMenu(anchor, () => [
      ...(foldAll
        ? [
            ...(remotes.length > 0 ? where() : []),
            { kind: 'header', label: 'Latest commit' } as const,
            {
              id: 'age',
              label: 'Age…',
              icon: 'history',
              value: filter.age?.label,
              onSelect: () => pickAge(anchor),
            },
          ]
        : []),
      {
        id: 'author',
        label: 'Author…',
        icon: 'account',
        value: filter.authors.length > 0 ? authorsText(filter) : undefined,
        onSelect: () => pickAuthors(anchor),
      },
      ...mergedEntries(anchor),
      ...(filtered
        ? [
            { kind: 'separator' } as const,
            {
              id: 'clear',
              label: 'Clear all filters',
              icon: 'clear-all',
              onSelect: () => change(CLEARED),
            },
          ]
        : []),
    ]);
  };
  const viewOptions = (anchor: Element) =>
    openMenu(anchor, () => [
      { kind: 'header', label: 'Ahead and behind' },
      compareEntry(anchor, base === undefined ? undefined : `Now with ${baseLabel}`),
      { kind: 'separator' },
      branchColumnsMenu(list.current?.fit),
      placementMenu('list'),
      { kind: 'separator' },
      ...lookEntries('dateFormat'),
      { kind: 'separator' },
      allSettingsEntry(),
    ]);

  const chooseRemote = (anchor: MenuAnchor) => {
    if (remotes.length === 1) chooseFetched(repoId, remotes[0]!);
    else
      openMenu(anchor, [
        { kind: 'header', label: 'Choose what to fetch from' },
        ...remotes.map((remote) => ({
          id: remote,
          label: `${remote}…`,
          icon: 'cloud',
          onSelect: () => chooseFetched(repoId, remote),
        })),
      ]);
  };

  // ---- side pane ----------------------------------------------------------------------------

  const context: DetailsContext = {
    repoId,
    refs: snapshot.refs,
    remotes,
    tips,
    standing,
    comparedWith,
    openDifference,
    base,
    baseLabel,
    baseError: standingsQuery.error,
    narrowed,
    now,
  };
  const clear = () => {
    choose([]);
    list.current?.focus();
  };
  const details =
    chosenItems.length === 0 ? (
      <Overview
        context={context}
        found={found}
        total={all.length}
        filtered={filtered}
        filter={filter}
        away={away}
        onFilter={change}
        onSelectAll={chooseAll}
      />
    ) : chosenItems.length === 1 ? (
      chosenItems[0]!.unfetched ? (
        <UnfetchedBranch repoId={repoId} item={chosenItems[0]!} fetching={fetching} />
      ) : (
        <OneBranch key={chosenItems[0]!.id} context={context} item={chosenItems[0]!} />
      )
    ) : chosenItems[0]!.unfetched ? (
      <SeveralUnfetched items={chosenItems} fetching={fetching} onClear={clear} />
    ) : (
      <SeveralBranches
        context={context}
        items={chosenItems}
        total={(remote) => all.filter((item) => item.remote === remote).length}
        onClear={clear}
      />
    );

  return (
    <div ref={rootRef} className={styles.root}>
      <div
        className={styles.toolbar}
        data-folded={foldAll ? 'all' : foldSome ? 'some' : undefined}
        role="toolbar"
        aria-label="Find branches"
      >
        {foldAll ? null : (
          <span className={styles.title}>
            <Icon name="list-tree" />
            Branches
          </span>
        )}
        <div className={styles.search}>
          <Icon name="search" />
          <input
            ref={search}
            type="text"
            value={filter.text}
            placeholder={`Search ${branches(all.length)}`}
            aria-label="Search the branches by name"
            spellCheck={false}
            onChange={(event) => change({ text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && filter.text !== '') change({ text: '' });
              else if (event.key === 'ArrowDown' || event.key === 'Enter') {
                const first = lines.find(stopsAt);
                if (!first) return;
                choose('item' in first ? [first.id] : [], first.id);
                list.current?.focus();
              } else return;
              event.preventDefault();
            }}
          />
          {filtered ? (
            <span className={styles.found} role="status">
              {(items.length + away.length).toLocaleString()}
              <span className="visually-hidden"> found</span>
            </span>
          ) : null}
          {filter.text === '' ? null : (
            <button
              type="button"
              className={styles.clear}
              aria-label="Clear the search"
              title="Clear the search (Escape)"
              onClick={() => {
                change({ text: '' });
                search.current?.focus();
              }}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
        {foldAll ? null : (
          <>
            {remotes.length > 0
              ? button(whereText(filter, sources), whereSet, 'Where', (anchor) =>
                  openMenu(anchor, whereEntries()),
                )
              : null}
            {button(filter.age?.label ?? 'Any age', !!filter.age, 'Latest commit', pickAge, 'dialog')}
          </>
        )}
        {foldSome || foldAll ? (
          button(
            folded > 0 ? `Filters: ${folded}` : foldAll ? 'Filters' : 'More filters',
            folded > 0,
            'Filters',
            openFolded,
          )
        ) : (
          <>
            {button(authorsText(filter), filter.authors.length > 0, 'Author', pickAuthors, 'dialog')}
            {base === undefined
              ? null
              : button(
                  filter.merged ? MERGED_TEXT[filter.merged] : 'Any status',
                  filter.merged !== undefined,
                  `Status compared with ${baseLabel}`,
                  (anchor) => openMenu(anchor, mergedEntries(anchor)),
                )}
          </>
        )}
        <span className={styles.spacer} />
        {remotes.length > 0 ? (
          <span className={styles.choose}>
            <ActionButton
              icon="repo-fetch"
              label="Choose what to fetch…"
              title="Choose which branches of a remote this repository keeps a copy of"
              onClick={(event) => chooseRemote(event.currentTarget)}
            />
          </span>
        ) : null}
        <IconButton
          icon="settings"
          label="View options"
          onClick={(event) => viewOptions(event.currentTarget)}
        />
        <DetailsButton
          open={detailsOpen}
          below={stacked}
          of="list"
          onToggle={() => setDetailsOpen(!detailsOpen)}
        />
      </div>
      <div ref={bodyRef} className={styles.body} data-stacked={stacked}>
        <BranchList
          ref={list}
          lines={lines}
          words={found.words}
          tips={tips}
          standing={standing}
          base={base}
          baseLabel={baseLabel}
          comparing={base !== undefined && !standings && !standingsQuery.error}
          onChooseBase={chooseBase}
          showRemotes={sources.length > 2}
          columns={columns}
          sort={order}
          canSortByStanding={!!standings && !standings.merged}
          onSort={(key) => setSort((last) => nextSort(last, key))}
          chosen={chosen}
          focused={focusedId}
          onPress={onPress}
          onOpen={onOpen}
          onDifference={openDifference}
          onFetch={onFetch}
          onLook={look}
          onSelectAway={selectAway}
          onMenu={onRowMenu}
          onKey={onKey}
          onVisible={standings?.merged ? countInSight : undefined}
          changes={changes}
          onWant={wantChanges}
          empty={
            all.length === 0 ? (
              <EmptyState
                icon="git-branch"
                title="No branches yet"
                description="The first commit makes the first branch."
              />
            ) : (
              <div className={styles.none}>
                <span>No branch fits.</span>
                <ActionButton icon="clear-all" label="Clear all filters" onClick={() => change(CLEARED)} />
              </div>
            )
          }
        />
        {detailsOpen ? (
          <>
            <Splitter
              orientation={stacked ? 'horizontal' : 'vertical'}
              size={pane.size}
              min={pane.min}
              max={pane.max}
              onResize={stacked ? setHeight : setWidth}
              defaultSize={stacked ? 220 : 352}
              label="Resize the branch details"
            />
            <aside
              className={styles.side}
              aria-label="Branch details"
              style={stacked ? { height: pane.size } : { width: pane.size }}
            >
              {details}
            </aside>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** Every filter taken back (each named: a filter left out of a change stays as it is). */
const CLEARED: BranchFilter = {
  ...NO_FILTER,
  only: undefined,
  age: undefined,
  exceptAuthors: undefined,
  merged: undefined,
};
