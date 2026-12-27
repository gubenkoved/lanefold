import { AnimatePresence } from 'motion/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { distinctRefName, FETCHED_LAST, type RefInfo, type ViewConfig } from '../../../shared/models';
import { IconButton } from '../../components/IconButton';
import { pointOf, type MenuEntry } from '../../components/Menu';
import { Splitter, usePersistentSize } from '../../components/Splitter';
import { toast } from '../../components/Toast';
import { isWorkingTreeSha } from '../../graph/format';
import { GraphPane } from '../../graph/GraphPane';
import type { EmptyNote, GraphView, Highlight } from '../../graph/GraphView';
import { useHost } from '../../hostContext';
import { useRemotes } from '../../state/remotes';
import { useCodeHosts } from '../../state/codeHosts';
import { useFavoriteRefs } from '../../state/favorites';
import { useShowFetched } from '../../state/fetched';
import { useOperations } from '../../state/operations';
import { operationMarks } from './marks';
import { requestReveal, takeReveal, useReveal } from '../../state/reveal';
import { startRewrite, useRewrite } from '../../state/rewrite';
import { showStash, useStashes } from '../../state/stashes';
import { tabTitles, type TabModel } from '../../state/tabs';
import { revealInAll, useApp } from '../../state/store';
import { usePalette } from '../../state/theme';
import { focusWhenShown, useFocusWhenShown } from '../../state/viewFocus';
import { HistoryEditor } from '../rewrite/HistoryEditor';
import { openStashesMenu } from '../stash/stashMenus';
import { stashesByCommit, stashMarks } from '../stash/stashText';
import { BranchesPane } from './BranchesPane';
import { DetailsPane } from './DetailsPane';
import { followed } from './followed';
import { useGraphHover } from './graphHover';
import { HoverCard } from './HoverCard';
import { LogDetails, useDetailsLayout } from './LogDetails';
import { LogToolbar, updateView } from './LogToolbar';
import {
  openCommitChanges,
  openCompareTab,
  openHistoryTab,
  openWorkingTreeChanges,
  showDropMenu,
  refMenuEntries,
  showRefMenu,
  showRowMenu,
  type MenuContext,
} from './logMenus';
import { ActionButton, copyWithToast, useCommitColor } from './parts';
import { editBlocker, editReach } from './reach';
import { PillCard } from './PillCard';
import { useLogModel } from './useLogModel';
import { useSearchFilter } from './searchMode';
import { useFilteredModel, useLogSearch, useMatchPlace } from './useLogSearch';
import { favoriteEntry, shownEntry } from './refDisplay';
import { showPillMenu } from './refLines';
import { refShown, withRef } from './viewRefs';
import styles from './LogView.module.css';

/**
 * In a view narrower than this the branches pane is closed until it is opened there: open in a wide
 * view, it does not take the graph's room in a narrow one.
 */
const BRANCHES_ASKED_BELOW = 900;
const BRANCHES_WIDTH = 230;
/**
 * The graph keeps at least this much room: the branches pane steps aside first. Where it fits
 * only without the details pane, the two take turns.
 */
const GRAPH_MIN = 440;

export function usePersistentFlag(key: string, initial: boolean): [boolean, (value: boolean) => void] {
  const [value, setValue] = useState(() => {
    try {
      const stored = localStorage.getItem(`lanefold.flag.${key}`);
      return stored === null ? initial : stored === '1';
    } catch {
      return initial;
    }
  });
  // The same function from render to render: an effect can depend on it.
  const set = useCallback(
    (next: boolean) => {
      setValue(next);
      try {
        localStorage.setItem(`lanefold.flag.${key}`, next ? '1' : '0');
      } catch {
        // Not persisted; fine.
      }
    },
    [key],
  );
  return [value, set];
}

/** The element's width; a hidden tab (width 0) keeps its last one, so its panes stay as they were. */
export function useWidth(ref: { current: HTMLElement | null }): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry!.contentRect.width > 0) setWidth(entry!.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/**
 * The same for an element that may mount after the first render (a view that shows a loading
 * line first): pass the returned callback as its `ref`.
 */
export function useElementWidth<T extends HTMLElement>(): [(element: T | null) => void, number] {
  const [element, setElement] = useState<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry!.contentRect.width > 0) setWidth(entry!.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return [setElement, width];
}

export interface LogViewProps {
  readonly tab: TabModel;
  readonly repoId: string;
  /** The tab is in front (hidden tabs stay mounted but defer reloads). */
  readonly active: boolean;
}

/** A log tab: toolbar with search, the commit graph and the details pane. */
export function LogView({ tab, repoId, active }: LogViewProps) {
  const host = useHost();
  const remotes = useRemotes(repoId);
  const favorites = useFavoriteRefs(repoId);
  const view = tab.view!;
  const graphRef = useRef<GraphView | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const loaded = useLogModel(repoId, view, active, () => graphRef.current?.topRow ?? 0);
  const source = loaded?.model;
  // Read for the menus, which offer links to the code host as they open.
  useCodeHosts(repoId);
  const search = useLogSearch(repoId, view, source, undefined, tab.search, !!tab.searchRegex);
  // A tab opened on a search (an author's commits) keeps it, as it changes, until it is cleared.
  // (What the last fetch brought only takes its place for a while.)
  useEffect(() => {
    if (tab.search === undefined || search.query === tab.search || search.query === FETCHED_LAST) return;
    useApp.getState().updateTab(tab.id, { search: search.query || undefined });
  }, [search.query, tab.search, tab.id]);
  const [globalFilter, setGlobalFilter] = useSearchFilter();
  const filterMode = tab.searchFilter ?? globalFilter;
  const setLocalFilter = useCallback(
    (searchFilter: boolean) => useApp.getState().updateTab(tab.id, { searchFilter }),
    [tab.id],
  );
  const setFilterMode = tab.searchFilter === undefined ? setGlobalFilter : setLocalFilter;
  const filtered = useFilteredModel(source, search.matches, filterMode);
  const model = filtered ?? source;

  const [{ shas: selection, review }, setSelection] = useState<{ shas: readonly string[]; review?: boolean }>(
    { shas: [] },
  );
  const hover = useGraphHover(graphRef);
  const [pinned, setPinned] = useState<{ shas: readonly string[]; label: string }>();
  const [matchIndex, goToMatch] = useMatchPlace(model, search.matches, search.query);

  const [detailsOpen, setDetailsOpen] = usePersistentFlag('details', true);
  const layout = useDetailsLayout(detailsOpen, selection);
  const { bodyRef, width, stacked, expanded, setShowFull } = layout;
  const inWide = usePersistentFlag('branches', true);
  const inNarrow = usePersistentFlag('branches.narrow', false);
  const [branchesOpen, setBranchesOpen] = width < BRANCHES_ASKED_BELOW ? inNarrow : inWide;
  const [savedWidth, setBranchesWidth] = usePersistentSize('branches.width', BRANCHES_WIDTH);
  // Made wide in a wide view, it is no wider here than the graph can spare.
  const branchesWidth = Math.min(savedWidth, Math.max(BRANCHES_WIDTH, width - GRAPH_MIN));
  const besideDetails = detailsOpen && !stacked ? layout.size : 0;
  const branchesRoom = width - branchesWidth >= GRAPH_MIN;
  const branchesFit = branchesRoom && width - besideDetails - branchesWidth >= GRAPH_MIN;
  const toggleBranches = () => {
    if (branchesOpen && branchesFit) {
      setBranchesOpen(false);
      return;
    }
    if (!branchesFit) setDetailsOpen(false);
    setBranchesOpen(true);
  };

  // While bisecting, the commits still suspected stand out (then the one found).
  const bisect = useOperations((state) =>
    state.opState?.kind === 'bisect' ? state.opState.bisect : undefined,
  );
  // What an operation in progress is doing to which commits, as chips on their rows.
  const opState = useOperations((state) => state.opState);
  const marks = useMemo(() => operationMarks(opState), [opState]);
  // The stash list (read once, when it changes): a section of the branches pane, and a pill on
  // each commit a stash was made on.
  const stashes = useStashes(repoId);
  const stashesAt = useMemo(() => stashesByCommit(stashes), [stashes]);
  const stashPills = useMemo(() => stashMarks(stashesAt), [stashesAt]);
  const highlight = useMemo<Highlight | undefined>(() => {
    if (pinned) return { shas: new Set(pinned.shas), mode: 'highlight' };
    if (search.matches && !filterMode) return { shas: search.matches.shas, mode: 'highlight' };
    if (bisect?.firstBad) return { shas: new Set([bisect.firstBad]), mode: 'highlight' };
    if (bisect && bisect.suspects.length > 0) return { shas: new Set(bisect.suspects), mode: 'highlight' };
    return undefined;
  }, [pinned, search.matches, filterMode, bisect]);

  // Filtering, every row is a match: all of them count (not only those laid out so far).
  const matchCount = filterMode ? (filtered?.topology.rowCount ?? 0) : (search.matches?.shas.size ?? 0);

  // History edit mode: the editor covers this tab while a session belongs to it.
  const rewrite = useRewrite((state) =>
    state.session?.tabId === tab.id && state.session.repoId === repoId ? state.session : undefined,
  );
  const palette = usePalette();
  const branchColor = useCommitColor(source, source?.refs.head.sha ?? '') ?? palette.css[0]!;

  // A single match is where the user wants to go (e.g. a pasted hash): select it. Only for a new
  // query: refreshed results (the history reloaded) leave the view where the person is.
  const jumpedFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!search.query) jumpedFor.current = undefined;
    const graph = graphRef.current;
    if (!graph || !search.matches || !model) return;
    const key = `${search.query}\0${filterMode}\0${search.timesShown}`;
    if (jumpedFor.current === key) return;
    const rows = filterMode ? [0] : graph.highlightedRows;
    if (rows.length === 0) return;
    jumpedFor.current = key;
    if (search.matches.shas.size === 1 && rows.length === 1) graph.selectRow(rows[0]!);
    else graph.showRow(rows[0]!);
  }, [search.matches, search.query, search.timesShown, model, filterMode]);

  useShowFetched(tab.id, active, () => {
    setShowFull(false);
    setPinned(undefined);
    search.showFetched();
    // Enter and the arrows go through them there, Escape ends it.
    requestAnimationFrame(() => searchRef.current?.focus());
  });

  // A repository without commits yet: its uncommitted changes are all there is to look at, so
  // they are selected (once: clearing the selection keeps it clear).
  const autoSelected = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!model) return;
    const select = () => {
      const graph = graphRef.current;
      if (autoSelected.current === repoId || !graph || graph.selection.length > 0) return;
      // Once loaded: a row still streaming in cannot be laid out, so not selected yet either.
      if (!model.refs.head.unborn || !model.hasWorkingTreeRow || model.phase !== 'ready') return;
      graph.selectRow(0, 'nearest');
      if (graph.selection.length > 0) autoSelected.current = repoId;
    };
    select();
    return model.subscribe(select);
  }, [model, repoId]);

  /** What a branch's menu has besides, opened in the graph. */
  const extraOf = (ref: RefInfo): MenuEntry[] => {
    // A tag's menu lists these itself instead of in a group: left to the branches pane.
    if (ref.kind === 'tag') return [];
    const setView = (next: ViewConfig) => {
      if (next !== view) updateView(tab, next);
    };
    return [favoriteEntry(repoId, ref, favorites), shownEntry(view, ref, source?.refs.refs ?? [], setView)];
  };

  const context = (): MenuContext | undefined =>
    graphRef.current && model
      ? { rpc: host.rpc, repoId, model, graph: graphRef.current, remotes }
      : undefined;

  const stepMatch = (delta: number) => {
    const graph = graphRef.current;
    if (!graph || !model || (filterMode && !filtered)) return;
    const rows = filterMode
      ? Array.from({ length: model.topology.rowCount }, (_, i) => i)
      : graph.highlightedRows;
    if (rows.length === 0) return;
    const next =
      matchIndex < 0 ? (delta > 0 ? 0 : rows.length - 1) : (matchIndex + delta + rows.length) % rows.length;
    goToMatch(model.topology.oidHex(rows[next]!));
    graph.selectRow(rows[next]!);
  };

  const clearSearch = () => {
    search.end();
    graphRef.current?.focus();
  };

  // Filtering down to nothing: say so, and offer the ways back.
  const emptyNote: EmptyNote | undefined =
    filterMode && search.query
      ? {
          title: `No commits match ‘${search.query}’`,
          detail: 'Nothing this view shows matches the search.',
          actions: [
            { label: 'Clear search', run: clearSearch },
            { label: 'Switch to Highlight', run: () => setFilterMode(false) },
          ],
        }
      : undefined;

  // Ctrl/Cmd+F and "/" focus the search box; Ctrl/Cmd+C copies the selected hashes.
  useEffect(() => {
    if (!active || rewrite) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      const inInput = (event.target as HTMLElement | null)?.closest('input, textarea');
      if ((mod && event.key.toLowerCase() === 'f') || (event.key === '/' && !inInput && !mod)) {
        event.preventDefault();
        const focusSearch = () => {
          searchRef.current?.focus();
          searchRef.current?.select();
        };
        if (expanded) {
          setShowFull(false);
          requestAnimationFrame(focusSearch);
        } else focusSearch();
      } else if (event.key === 'F3') {
        event.preventDefault();
        setShowFull(false);
        stepMatch(event.shiftKey ? -1 : 1);
      } else if (event.key === 'F2' && !inInput && graphRef.current?.root.contains(document.activeElement)) {
        // Reword the selected commit (in the history editor, message ready to type).
        const shas = graphRef.current.selection;
        const sha = shas.length === 1 ? shas[0]! : undefined;
        const reach = sha && model ? editReach(model, sha) : undefined;
        if (sha && reach) {
          event.preventDefault();
          void startRewrite({
            base: reach.base,
            arrange: (entries) =>
              entries.map((entry) => (entry.sha === sha ? { sha, action: 'reword' } : entry)),
            select: [sha],
            editMessage: sha,
          });
        } else if (sha && model && !isWorkingTreeSha(sha)) {
          // Out of the history editor's reach: say why rather than nothing.
          event.preventDefault();
          const reason = editBlocker(model, sha);
          if (reason) toast(reason);
        }
      } else if (mod && event.key.toLowerCase() === 'c' && !inInput && !window.getSelection()?.toString()) {
        const graph = graphRef.current;
        const shas = graph?.selection.filter((sha) => !isWorkingTreeSha(sha)) ?? [];
        if (shas.length > 0 && graph?.root.contains(document.activeElement)) {
          event.preventDefault();
          void copyWithToast(shas.join('\n'), shas.length > 1 ? 'hashes' : 'hash');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const [navigation, setNavigation] = useState<{ sha: string; backTo?: string; missing: boolean }>();
  const backTo = navigation?.backTo;
  const backLabel = useApp((state) => {
    if (!backTo) return undefined;
    const tabs = state.tabs.tabs;
    const previous = tabs.find((t) => t.id === backTo);
    if (!previous) return undefined;
    const title = tabTitles(tabs, state.heads[repoId]?.branch).get(previous.id);
    return `Back to ${title}${previous.view?.paths?.length ? ' history' : ''}`;
  });
  if (!active && navigation) setNavigation(undefined);
  useFocusWhenShown('log', active, () => {
    graphRef.current?.focus();
    return !!graphRef.current;
  });
  const limited =
    view.scope.type !== 'all' ||
    !!filtered ||
    !!(view.paths?.length || view.lines || view.hidden?.length || view.firstParent || view.noMerges);
  const waitingForFilter = filterMode && search.pending;
  // A commit the host asked to show (from a blame hover or the status bar), or the app itself
  // (the uncommitted changes of a commit being split).
  const revealRequest = useReveal((state) =>
    active && state.request?.repoId === repoId ? state.request : undefined,
  );
  useEffect(() => {
    const reveal = revealRequest;
    if (!reveal || !model || (reveal.show === 'blame' && waitingForFilter)) return;
    // A live search is local to the mounted tab. If the proposed All tab is also
    // filtered, use a fresh one without clearing either search.
    if (reveal.backTo && limited) {
      if (useReveal.getState().request?.id === reveal.id) revealInAll(repoId, reveal.sha, reveal.backTo);
      return;
    }
    const attempt = () => {
      if (useReveal.getState().request?.id !== reveal.id) return true;
      const graph = graphRef.current;
      if (graph?.goTo(reveal.sha)) {
        takeReveal(reveal.id);
        setNavigation(reveal.backTo ? { sha: reveal.sha, backTo: reveal.backTo, missing: false } : undefined);
        // Its details were asked for too: the pane opens for them (where both do not fit beside
        // the graph, the branches pane steps aside).
        if (reveal.show !== 'row' && reveal.show !== 'ifHere') setDetailsOpen(true);
        // The commit box takes the cursor once it is there (see below).
        setShowFull(['details', 'commitBox', 'conflicts', 'stopped'].includes(reveal.show));
        if (reveal.show === 'commitBox') focusWhenShown('commitBox');
        else if (reveal.show === 'conflicts' || reveal.show === 'stopped') {
          const active = document.activeElement;
          if (reveal.show === 'conflicts' || !active || active === document.body) focusWhenShown('conflicts');
        } else graph.focus();
        return true;
      }
      // Not there yet: a reload may bring it, or the search, which then runs again for a filter.
      if (model.settled && !waitingForFilter) {
        if (isWorkingTreeSha(reveal.sha)) {
          // Filtered out by the search, which keeps matching commits only: say so, with the way
          // to them.
          if (model.source?.hasWorkingTreeRow) {
            takeReveal(reveal.id);
            if (reveal.show === 'stopped') return true;
            toast('The uncommitted changes are not in this view', {
              detail: 'The search shows only the commits that match.',
              action: {
                label: 'Switch to Highlight',
                run: () => {
                  setFilterMode(false);
                  requestReveal(reveal.repoId, reveal.sha, reveal.show);
                },
              },
            });
            return true;
          }
          // Uncommitted changes appear once the view reloads after the operation that made them
          // (splitting a commit): watch for them a little while, without a word.
          if (Date.now() - reveal.time < 5000) return false;
          takeReveal(reveal.id);
          return true;
        }
        takeReveal(reveal.id);
        if (reveal.show === 'ifHere') return true;
        if (reveal.show === 'blame') {
          // Wait for streaming to finish before leaving the user's log. A miss in All can
          // still be a commit that no current branch reaches. Offer its own history there.
          if (limited) revealInAll(repoId, reveal.sha);
          else setNavigation({ sha: reveal.sha, backTo: reveal.backTo, missing: true });
          return true;
        }
        toast('That commit is not in this view', {
          detail: reveal.sha.slice(0, 12),
          action: {
            label: 'Show its history',
            run: () => openHistoryTab(reveal.sha, reveal.sha.slice(0, 8)),
          },
        });
        return true;
      }
      return false;
    };
    if (attempt()) return;
    // Still streaming: try again as rows arrive.
    return model.subscribe(() => void attempt());
  }, [revealRequest, model, limited, waitingForFilter, repoId, setDetailsOpen, setFilterMode, setShowFull]);
  // This view's own commit box: a log tab kept behind this one may have one too.
  useFocusWhenShown('commitBox', active, () => {
    const box = rootRef.current?.querySelector<HTMLElement>('form[aria-label="Commit"] textarea');
    box?.focus();
    return !!box;
  });

  const onOpen = (row: number) => {
    const ctx = context();
    if (!ctx) return;
    const sha = ctx.model.sha(row);
    if (isWorkingTreeSha(sha)) void openWorkingTreeChanges(ctx);
    else void openCommitChanges(ctx, sha, followed(ctx.model));
  };

  const reveal = (sha: string) => {
    setShowFull(false);
    graphRef.current?.goToOnceLoaded(sha, () =>
      toast('That commit is not in this view', { detail: sha.slice(0, 12) }),
    );
  };

  /** A branch or tag picked in the branches pane whose commit this view does not have. */
  const missing = (ref: RefInfo) => {
    const history = {
      label: 'Show its history',
      run: () => openHistoryTab(source ? distinctRefName(ref, source.refs.refs) : ref.name),
    };
    // Hidden here, or never part of it: the view can take it in.
    const shown = refShown(view, ref);
    const here = shown.shown || shown.fixed ? undefined : withRef(view, ref, true, source?.refs.refs ?? []);
    toast(`${ref.short} is not in this view`, {
      detail: here ? 'This view does not show it.' : 'Its commits are not part of what this view shows.',
      action: here ? { label: 'Show it here', run: () => updateView(tab, here) } : history,
      secondary: here ? history : undefined,
    });
  };

  const details =
    detailsOpen && model ? (
      <LogDetails
        layout={layout}
        model={model}
        selection={selection}
        onBack={() => graphRef.current?.focus()}
      >
        <DetailsPane
          graphRef={graphRef}
          repoId={repoId}
          model={model}
          selection={selection}
          search={search.found}
          reviewSelection={review}
          compact={layout.hint}
          onReveal={reveal}
          onHighlight={(shas) =>
            setPinned(
              shas
                ? {
                    shas,
                    label: `Highlighting ${shas.length.toLocaleString()} commit${shas.length === 1 ? '' : 's'}`,
                  }
                : undefined,
            )
          }
          onOpenCompare={(a, b, mode) => openCompareTab(a, b, mode)}
        />
      </LogDetails>
    ) : null;

  return (
    <div ref={rootRef} className={styles.root} data-expanded={expanded || undefined}>
      <LogToolbar
        tab={tab}
        source={source}
        search={{
          inputRef: searchRef,
          text: search.text,
          onText: search.setText,
          regex: !!tab.searchRegex,
          onRegex: (regex) => useApp.getState().updateTab(tab.id, { searchRegex: regex || undefined }),
          pending: search.pending,
          searching: search.searching,
          error: search.error,
          matches: search.matches,
          matchCount,
          matchIndex,
          onStep: stepMatch,
          onEscape: clearSearch,
        }}
        filterMode={filterMode}
        onFilterMode={setFilterMode}
        pinned={pinned ? { label: pinned.label, onClear: () => setPinned(undefined) } : undefined}
        detailsOpen={detailsOpen}
        onToggleDetails={() => setDetailsOpen(!detailsOpen)}
        detailsBelow={stacked}
        branchesOpen={branchesRoom ? branchesOpen && branchesFit : undefined}
        onToggleBranches={toggleBranches}
        columnFit={() => graphRef.current?.columnFit}
      />
      {navigation && (navigation.missing || backLabel) && !expanded && (
        <div
          className={styles.navigation}
          data-missing={navigation.missing || undefined}
          role="region"
          aria-label="Commit navigation"
        >
          <span aria-live="polite">
            {navigation.missing
              ? `${navigation.sha.slice(0, 8)} could not be shown in All.`
              : `Showing ${navigation.sha.slice(0, 8)} in All.`}
          </span>
          {navigation.missing && (
            <ActionButton
              label="Show its history"
              onClick={() => openHistoryTab(navigation.sha, navigation.sha.slice(0, 8))}
            />
          )}
          {backTo && backLabel && (
            <ActionButton
              label={backLabel}
              onClick={() => {
                useApp.getState().activateTab(backTo);
                focusWhenShown('log');
              }}
            />
          )}
          <IconButton
            icon="close"
            label="Dismiss navigation"
            small
            onClick={() => {
              setNavigation(undefined);
              graphRef.current?.focus();
            }}
          />
        </div>
      )}
      <div className={styles.body} ref={bodyRef} data-stacked={stacked}>
        <div className={styles.main}>
          {branchesFit && branchesOpen ? (
            <>
              <aside className={styles.branches} style={{ width: branchesWidth }} aria-label="Branches">
                <BranchesPane
                  repoId={repoId}
                  tab={tab}
                  model={source}
                  stashes={stashes}
                  selection={selection}
                  onRevealCommit={reveal}
                  onReveal={(ref) => graphRef.current?.goToOnceLoaded(ref.target, () => missing(ref))}
                  onMenu={(ref, event, extra, more) => {
                    hover.dismiss();
                    const ctx = context();
                    if (ctx) showRefMenu(ctx, ref, event, extra, more);
                  }}
                />
              </aside>
              <Splitter
                orientation="vertical"
                before
                gripAfter
                size={branchesWidth}
                min={160}
                max={Math.min(Math.max(200, Math.round(width * 0.35)), width - besideDetails - GRAPH_MIN)}
                defaultSize={BRANCHES_WIDTH}
                onResize={setBranchesWidth}
                label="Resize branches"
              />
            </>
          ) : null}
          <GraphPane
            className={styles.graph}
            model={model}
            animate
            highlight={highlight}
            search={search.found}
            marks={marks}
            stashes={stashPills}
            emptyNote={emptyNote}
            graphRef={graphRef}
            label={`${tab.title} history`}
            onSelectionChange={(shas) => {
              setSelection({ shas });
              setNavigation(undefined);
              setPinned(undefined);
              hover.dismiss();
            }}
            onContextMenu={(row, at) => {
              hover.dismiss();
              const ctx = context();
              if (ctx)
                showRowMenu(
                  ctx,
                  row,
                  at,
                  (shas) => {
                    setSelection({ shas, review: true });
                    setPinned(undefined);
                    setDetailsOpen(true);
                    setShowFull(true);
                  },
                  extraOf,
                );
            }}
            onOpen={onOpen}
            onHover={hover.onHover}
            onPillHover={hover.onPillHover}
            onRefClick={(refs, event) => {
              hover.dismiss();
              const ctx = context();
              if (ctx)
                showPillMenu(refs, event, (ref, anchor) => refMenuEntries(ctx, ref, anchor, extraOf(ref)));
            }}
            onStashClick={(sha, event) => {
              hover.dismiss();
              const there = stashesAt?.get(sha);
              if (!there?.length) return;
              // A click opens the newest of them in the Stashes tab; a right click, their menu.
              if (event.type === 'contextmenu') openStashesMenu(pointOf(event), there, source?.refs.head.sha);
              else showStash(there[0]!);
            }}
            onDrop={(item, row, at) => {
              const ctx = context();
              if (ctx) showDropMenu(ctx, item, row, at);
            }}
          />
        </div>
        {details}
      </div>
      {hover.target && model && active && !rewrite ? (
        hover.target.pill ? (
          <PillCard
            pill={hover.target.pill}
            rect={hover.target.rect}
            hold={hover.hold}
            refs={model.refs.refs}
            repoIdOf={() => repoId}
          />
        ) : (
          <HoverCard
            repoId={repoId}
            model={model}
            target={hover.target}
            search={search.found}
            hold={hover.hold}
          />
        )
      ) : null}
      <AnimatePresence>
        {rewrite ? (
          <HistoryEditor key={rewrite.id} session={rewrite} model={source} color={branchColor} />
        ) : null}
      </AnimatePresence>
    </div>
  );
}
