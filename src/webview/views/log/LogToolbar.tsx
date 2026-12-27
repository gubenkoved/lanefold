import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { followedPath, type RefScope, type ViewConfig } from '../../../shared/models';
import { queryColorMenu, useQuerySyntax } from './QuerySyntax';
import { useSearchHelp } from './SearchHelp';
import { Icon } from '../../components/Icon';
import { IconButton } from '../../components/IconButton';
import { openMenu, pointOf, type MenuEntry } from '../../components/Menu';
import { NAMES } from '../../components/names';
import { openPicker } from '../../components/Picker';
import { SCOPE_ICONS } from '../../components/TabStrip';
import type { ColumnFit } from '../../graph/columns';
import type { LogModel } from '../../graph/logModel';
import { CARD_GRACE_MS, CARD_REST_MS } from '../../hoverTiming';
import { placementEntries } from '../../state/detailsPlacement';
import { useApp } from '../../state/store';
import { scopeTitle, type TabModel } from '../../state/tabs';
import { customRefOrPattern, refPickerItems } from '../refItems';
import { everyViewEntries } from '../viewOptions';
import { useModelVersion } from './parts';
import type { SearchMatches } from './useLogSearch';
import { hiddenRefs, shortRefName, viewLabel, withoutHidden } from './viewRefs';
import { inlinePath, pathLabel } from '../../components/PathText';
import styles from './LogToolbar.module.css';

export function scopeLabel(scope: RefScope): string {
  return viewLabel({ scope });
}

/** The tab as it is now, for what outlives the render that had it (a menu that stays open). */
export function currentTab(tab: TabModel): TabModel {
  return useApp.getState().tabs.tabs.find((one) => one.id === tab.id) ?? tab;
}

/** Applies a view change to a tab, retitling it when it still has its automatic title. */
export function updateView(tab: TabModel, view: ViewConfig): void {
  const automatic = !tab.view || tab.title === scopeTitle(tab.view.scope);
  useApp.getState().updateTab(tab.id, { view, ...(automatic ? { title: scopeTitle(view.scope) } : {}) });
}

/** A search or a load that takes longer than this says that it is still running. */
const LASTING_MS = 600;

/** True once `active` has lasted `ms` without a break. */
function useLasting(active: boolean, ms: number): boolean {
  const [lasted, setLasted] = useState(false);
  useEffect(() => {
    if (!active) return;
    const timer = setTimeout(() => setLasted(true), ms);
    return () => {
      clearTimeout(timer);
      setLasted(false);
    };
  }, [active, ms]);
  return active && lasted;
}

/** Something is typed in the search box: what only a search needs shows from the first letter on. */
const isSearch = (text: string) => text.trim() !== '';

/** How many commits a view has (still loading: so far). */
function commitCount(model: LogModel | undefined): number {
  return model ? model.topology.rowCount - (model.hasWorkingTreeRow ? 1 : 0) : 0;
}

export interface SearchBoxProps {
  readonly inputRef: RefObject<HTMLInputElement | null>;
  readonly text: string;
  readonly onText: (text: string) => void;
  /** The words are regular expressions (the switch in the box). */
  readonly regex: boolean;
  readonly onRegex: (regex: boolean) => void;
  /** The query is being typed or run. */
  readonly pending: boolean;
  /** git is running the search: said in words once it has lasted a moment. */
  readonly searching: boolean;
  readonly error?: string;
  readonly matches?: SearchMatches;
  readonly matchCount: number;
  readonly matchIndex: number;
  readonly onStep: (delta: number) => void;
  readonly onEscape: () => void;
}

/** The search box. Empty, it says how many commits there are to search: the view's own count. */
export function SearchBox({
  model,
  inputRef,
  text,
  onText,
  regex,
  onRegex,
  pending,
  searching,
  error,
  matches,
  matchCount,
  matchIndex,
  onStep,
  onEscape,
}: SearchBoxProps & { readonly model: LogModel | undefined }) {
  useModelVersion(model);
  // Focus anywhere in the box or its tips: Tab moves from the input to the tips, which stay.
  const help = useSearchHelp(inputRef, model, text, onText, regex);
  const syntax = useQuerySyntax(inputRef, text, regex);
  const rail = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  // Measure the glyphs independently of the input's current width and scroll
  // position. The result also follows changes to the editor font and zoom.
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) rail.current?.style.setProperty('--query-width', entry.contentRect.width + 'px');
    });
    observer.observe(measure.current!);
    return () => observer.disconnect();
  }, []);
  const errorId = useId();
  const [explaining, setExplaining] = useState<'hover' | 'focus' | 'pressed'>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancel = () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  };
  const dismiss = () => {
    cancel();
    setExplaining(undefined);
  };
  useEffect(() => cancel, [text, error, pending]);
  const hasQuery = isSearch(text);
  // What git answers in a moment only spins the icon; a search of what commits changed takes longer.
  const lasting = useLasting(searching && hasQuery, LASTING_MS);
  const failed = hasQuery && !pending && !!error;
  const expanded = !!explaining && failed && !help.panel;
  if (explaining && !expanded) setExplaining(undefined);
  const leave = () => {
    cancel();
    if (explaining === 'hover') timer.current = setTimeout(dismiss, CARD_GRACE_MS);
  };
  useEffect(() => {
    if (!expanded) return;
    // The pointer can be over Error while focus is elsewhere in the view.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [expanded]);
  const count = commitCount(model);
  const commits = `${count.toLocaleString()} commit${count === 1 ? '' : 's'}`;
  const loading = model?.phase === 'opening' || model?.phase === 'streaming';
  const loadingLong = useLasting(loading, LASTING_MS);
  let status: string | undefined;
  let statusTitle: string | undefined;
  if (hasQuery && !pending) {
    if (matches) {
      const found = `${matchCount.toLocaleString()}${matches.truncated ? '+' : ''}`;
      status = matchCount === 0 ? 'No results' : `${matchIndex >= 0 ? `${matchIndex + 1} of ` : ''}${found}`;
      if (matchCount > 0) statusTitle = `${found} of ${commits} match`;
    }
  } else if (lasting) status = 'Searching…';
  return (
    <div
      className={styles.searchWrap}
      ref={rail}
      onFocus={help.focus}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          dismiss();
          help.blur();
        }
      }}
    >
      <span className={styles.measure} aria-hidden="true">
        <span ref={measure}>{text.slice(0, 4096)}</span>
      </span>
      <label
        className={styles.search}
        data-error={failed}
        title={
          !failed && model?.phase === 'ready' && count > 0
            ? `${commits} in this view, loaded in ${Math.round(model.loadMs)} ms`
            : undefined
        }
      >
        <Icon name={pending && hasQuery ? 'loading' : 'search'} spin={pending && hasQuery} />
        {syntax.layer}
        <input
          {...syntax.props}
          ref={inputRef}
          value={text}
          placeholder={count > 0 ? `Search ${commits}${loading ? '…' : ''}` : 'Search commits'}
          aria-label="Search commits: text, @author, #hash, file:path, changed:text, authored:date, committed:date"
          aria-controls={help.controls}
          aria-keyshortcuts="Control+Space"
          aria-invalid={failed || undefined}
          aria-describedby={failed ? errorId : undefined}
          spellCheck={false}
          onSelect={(event) => help.move(event.currentTarget.selectionStart ?? text.length)}
          onChange={(event) => {
            dismiss();
            help.type(event.target.selectionStart ?? event.target.value.length, event.target.value);
            onText(event.target.value);
          }}
          onKeyDown={(event) => {
            // Keys that drive an input method's composition are not commands.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (help.keyDown(event)) {
              event.preventDefault();
              event.stopPropagation();
              return;
            }
            if (event.key === 'Enter' || event.key === 'F3') onStep(event.shiftKey ? -1 : 1);
            else if (event.key === 'Escape') onEscape();
            else if (event.key === 'ArrowDown') onStep(1);
            else if (event.key === 'ArrowUp') onStep(-1);
            else return;
            event.preventDefault();
          }}
        />
        {failed ? (
          <button
            type="button"
            className={styles.errorButton}
            aria-label="Search error details"
            aria-expanded={expanded}
            aria-controls={errorId}
            aria-describedby={errorId}
            data-search-status=""
            // Validation can put the button under a parked pointer. Wait for actual movement.
            onPointerMove={(event) => {
              if (expanded || timer.current !== undefined || event.pointerType === 'touch' || event.buttons)
                return;
              timer.current = setTimeout(() => {
                help.close();
                setExplaining('hover');
              }, CARD_REST_MS);
            }}
            onPointerEnter={cancel}
            onPointerLeave={leave}
            onFocus={() => {
              cancel();
              help.close();
              setExplaining('focus');
            }}
            onBlur={dismiss}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              cancel();
              help.close();
              inputRef.current?.focus({ preventScroll: true });
              setExplaining(explaining === 'pressed' ? undefined : 'pressed');
            }}
          >
            <Icon name="error" />
            Error
          </button>
        ) : status ? (
          <span
            className={styles.status}
            title={statusTitle ?? status}
            data-search-status=""
            data-empty={!pending && matchCount === 0}
          >
            {status}
          </span>
        ) : loadingLong && count > 0 && !hasQuery ? (
          <Icon name="loading" spin />
        ) : null}
        <button
          type="button"
          className={`${styles.miniButton} ${styles.toggle}`}
          aria-label="Search options"
          aria-haspopup="menu"
          aria-pressed={regex}
          title={regex ? 'Search options (regular expressions on)' : 'Search options and operator help'}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(event) => {
            help.close();
            openMenu(event.currentTarget, [
              {
                id: 'regex',
                label: 'Use regular expressions',
                checked: regex,
                icon: 'regex',
                hint: 'Use patterns for text, messages, authors, committers and changed text',
                onSelect: () => {
                  onRegex(!regex);
                  inputRef.current?.focus();
                },
              },
              {
                id: 'operators',
                label: 'Search help',
                icon: 'question',
                shortcut: 'Ctrl+Space',
                onSelect: help.show,
              },
              queryColorMenu(),
            ]);
          }}
        >
          <Icon name={regex ? 'regex' : 'ellipsis'} />
        </button>
        {hasQuery ? (
          <span className={styles.searchActions}>
            <button
              type="button"
              className={styles.miniButton}
              aria-label="Previous match"
              title="Previous match (Shift+Enter)"
              disabled={matchCount === 0}
              onClick={() => onStep(-1)}
            >
              <Icon name="arrow-up" />
            </button>
            <button
              type="button"
              className={styles.miniButton}
              aria-label="Next match"
              title="Next match (Enter)"
              disabled={matchCount === 0}
              onClick={() => onStep(1)}
            >
              <Icon name="arrow-down" />
            </button>
            <button
              type="button"
              className={styles.miniButton}
              aria-label="Clear search"
              title="Clear (Escape)"
              onClick={() => onEscape()}
            >
              <Icon name="close" />
            </button>
          </span>
        ) : null}
      </label>
      {failed ? (
        <div
          id={errorId}
          className={styles.searchError}
          role="note"
          hidden={!expanded}
          onPointerEnter={cancel}
          onPointerLeave={leave}
        >
          {error}
        </div>
      ) : null}
      {help.panel}
    </div>
  );
}

/** Reserve the same space in both modes, even before typing, so the controls stay put. */
export function SearchModes({
  text,
  filterMode,
  onFilterMode,
}: {
  /** What is in the search box. */
  readonly text: string;
  readonly filterMode: boolean;
  readonly onFilterMode: (filter: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={styles.mode + (isSearch(text) ? '' : ' ' + styles.asleep)}
      aria-label={'Search results: ' + (filterMode ? 'Filter' : 'Highlight')}
      aria-haspopup="menu"
      title={filterMode ? 'Filter to matching commits' : 'Highlight matching commits'}
      onClick={(event) =>
        openMenu(event.currentTarget, [
          {
            id: 'highlight',
            icon: 'eye',
            label: 'Highlight',
            hint: 'Dim commits that don’t match',
            checked: !filterMode,
            onSelect: () => onFilterMode(false),
          },
          {
            id: 'filter',
            icon: 'filter',
            label: 'Filter',
            hint: 'Show only matching commits and keep the graph connected',
            checked: filterMode,
            onSelect: () => onFilterMode(true),
          },
        ])
      }
    >
      <Icon name={filterMode ? 'filter' : 'eye'} />
      <span className={styles.chipLabel}>{filterMode ? 'Filter' : 'Highlight'}</span>
      <Icon name="chevron-down" className={styles.chevron} />
    </button>
  );
}

/** What a file, folder or line history view is limited to, with a button to lift the limit. */
function LimitChip({ tab, model }: { tab: TabModel; model: LogModel | undefined }) {
  useModelVersion(model);
  const view = tab.view!;
  const lines = view.lines;
  const paths = view.paths ?? [];
  if (!lines && paths.length === 0) return null;
  // A file's history goes on under the names the file had before it was renamed.
  const names = lines ? [] : (model?.earlierNames ?? []);
  const looking = !lines && !!model?.namesPending;
  const label = lines
    ? `${lines.path}:${lines.start === lines.end ? lines.start : `${lines.start}–${lines.end}`}`
    : paths.length === 1
      ? paths[0]!
      : `${paths[0]} +${paths.length - 1}`;
  const note = names.length > 0 ? `and ${names.length} earlier name${names.length === 1 ? '' : 's'}` : '';
  const command = `git log -- ${[...paths, ...names].join(' ')}`;
  const title = lines
    ? `Commits that changed these lines (git log -L${lines.start},${lines.end}:${lines.path})`
    : names.length > 0
      ? `Commits that touch ${paths[0]}, also under the names it had before: ${names.join(', ')} (${command})`
      : `Commits that touch ${paths.join(', ')} (${command})${looking ? '. Looking for the names it had before…' : ''}`;
  return (
    <span className={styles.limit} title={pathLabel(title)}>
      <Icon name={looking ? 'loading' : lines ? 'list-selection' : 'history'} spin={looking} />
      <span className={styles.chipLabel}>{inlinePath(label)}</span>
      {note ? <span className={styles.limitNote}>{note}</span> : null}
      <button
        type="button"
        className={styles.limitClear}
        aria-label={lines ? 'Show the whole history instead of these lines' : 'Show the whole history'}
        title="Show the whole history"
        onClick={() => updateView(tab, { ...view, lines: undefined, paths: undefined })}
      >
        <Icon name="close" />
      </button>
    </span>
  );
}

export interface LogToolbarProps {
  readonly tab: TabModel;
  readonly source: LogModel | undefined;
  readonly search: SearchBoxProps;
  readonly filterMode: boolean;
  readonly onFilterMode: (filter: boolean) => void;
  readonly pinned?: { readonly label: string; readonly onClear: () => void };
  readonly detailsOpen: boolean;
  readonly onToggleDetails: () => void;
  /** The details pane sits under the graph (else beside it). */
  readonly detailsBelow?: boolean;
  /** The branches pane: shown, or undefined when the view is too narrow for it. */
  readonly branchesOpen?: boolean;
  readonly onToggleBranches?: () => void;
  /** Which columns the graph has no room for now, or shortens. */
  readonly columnFit?: () => ColumnFit | undefined;
}

export function LogToolbar({
  tab,
  source,
  search,
  filterMode,
  onFilterMode,
  pinned,
  detailsOpen,
  onToggleDetails,
  detailsBelow,
  branchesOpen,
  onToggleBranches,
  columnFit,
}: LogToolbarProps) {
  const view = tab.view!;
  const usualOrder = useApp((state) => state.settings.logOrder);
  const refs = source?.refs.refs;
  const shownBranches = viewLabel(view, refs);

  const scopeMenu = (anchor: Element) => {
    // Refs added to a view belong to its old scope (choosing that again resets it).
    const setScope = (scope: RefScope) => updateView(tab, { ...view, scope, extra: undefined });
    // What the view shows now, as the picker names refs.
    const chosen =
      view.scope.type === 'refs'
        ? view.scope.refs
        : view.scope.type === 'head'
          ? ['HEAD', ...(view.extra ?? []).map(shortRefName)]
          : [];
    const hidden = hiddenRefs(view, refs ?? []);
    const entries: MenuEntry[] = [
      { kind: 'header', label: 'Show commits from' },
      {
        id: 'all',
        label: 'All branches',
        icon: 'source-control',
        hint: '--branches --remotes --tags HEAD',
        checked: view.scope.type === 'all',
        onSelect: () => setScope({ type: 'all' }),
      },
      {
        id: 'head',
        label: 'Current branch',
        icon: 'target',
        hint: 'HEAD',
        checked: view.scope.type === 'head',
        onSelect: () => setScope({ type: 'head' }),
      },
      {
        id: 'local',
        label: 'Local branches',
        icon: 'repo',
        hint: '--branches HEAD',
        checked: view.scope.type === 'local',
        onSelect: () => setScope({ type: 'local' }),
      },
      { kind: 'separator' },
      {
        id: 'choose',
        ...NAMES.chooseBranches,
        checked: view.scope.type === 'refs',
        onSelect: () => {
          if (!source) return;
          openPicker(anchor, {
            title: 'Branches to show',
            placeholder: 'Filter branches and tags, or type a glob (feature/*)',
            items: refPickerItems(source.refs, { includeHead: true }),
            multi: true,
            selected: chosen,
            custom: customRefOrPattern,
            applyLabel: 'Show',
            onPick: (refs) => refs.length > 0 && setScope({ type: 'refs', refs }),
          });
        },
      },
      // What was hidden one by one, or a folder at a time, comes back in one go.
      ...(hidden.length > 0
        ? ([
            { kind: 'separator' },
            {
              id: 'show-hidden',
              label:
                hidden.length === 1
                  ? `Show ${hidden[0]!.short} again`
                  : `Show the ${hidden.length.toLocaleString()} hidden again`,
              icon: 'eye',
              onSelect: () => updateView(tab, withoutHidden(view)),
            },
          ] satisfies MenuEntry[])
        : []),
    ];
    openMenu(anchor, entries);
  };

  // The menu stays open from tick to tick: each time it says how the view is then.
  const optionsEntries = (): MenuEntry[] => {
    const now = currentTab(tab);
    const view = now.view!;
    const set = (patch: Partial<ViewConfig>) => updateView(now, { ...view, ...patch });
    const order = view.order ?? usualOrder;
    const file = followedPath(view);
    const opened = source && source.phase !== 'opening' && followedPath(source.view) === file;
    const folder = opened && source.earlierNames === undefined;
    return [
      { kind: 'header', label: 'Order' },
      {
        id: 'topo',
        label: 'Keep branches together',
        hint: '--topo-order',
        checked: order === 'topo',
        stays: true,
        onSelect: () => set({ order: 'topo' }),
      },
      {
        id: 'date',
        label: 'By commit date',
        hint: '--date-order',
        checked: order === 'date',
        stays: true,
        onSelect: () => set({ order: 'date' }),
      },
      { kind: 'separator' },
      {
        id: 'first-parent',
        label: 'First parent only',
        hint: '--first-parent',
        checked: !!view.firstParent,
        stays: true,
        onSelect: () => set({ firstParent: !view.firstParent }),
      },
      {
        id: 'no-merges',
        label: 'Hide merge commits',
        hint: '--no-merges',
        checked: !!view.noMerges,
        stays: true,
        onSelect: () => set({ noMerges: !view.noMerges }),
      },
      // One file's history only: left out once the host said that the path is a folder.
      ...(file !== undefined && !folder
        ? [
            {
              id: 'follow',
              label: 'Follow renames',
              hint: 'The history goes on under the names the file had before',
              checked: view.follow !== false,
              stays: true,
              onSelect: () => set({ follow: view.follow === false ? undefined : false }),
            } satisfies MenuEntry,
          ]
        : []),
      ...everyViewEntries(columnFit?.()),
    ];
  };

  // Set out of the ordinary: the usual order chosen by hand is not.
  const optionsActive = !!(
    view.firstParent ||
    view.noMerges ||
    (view.order && view.order !== usualOrder) ||
    view.follow === false
  );

  return (
    <div className={styles.toolbar} data-simple={!pinned && !view.lines && !view.paths?.length}>
      {branchesOpen !== undefined && onToggleBranches ? (
        <IconButton
          icon={branchesOpen ? 'layout-sidebar-left' : 'layout-sidebar-left-off'}
          label={branchesOpen ? 'Hide branches' : 'Show branches'}
          open={branchesOpen}
          onClick={onToggleBranches}
        />
      ) : null}
      <SearchBox {...search} model={source} />
      <SearchModes text={search.text} filterMode={filterMode} onFilterMode={onFilterMode} />
      <div className={styles.spacer} />
      {pinned ? (
        <span className={styles.pinned}>
          <Icon name="symbol-color" />
          {pinned.label}
          <button
            type="button"
            className={styles.miniButton}
            aria-label="Clear highlight"
            onClick={pinned.onClear}
          >
            <Icon name="close" />
          </button>
        </span>
      ) : null}
      <button
        type="button"
        className={styles.chip}
        onClick={(event) => scopeMenu(event.currentTarget)}
        title={`Branches this view shows: ${shownBranches}`}
      >
        <Icon name={SCOPE_ICONS[view.scope.type]} />
        <span className={styles.chipLabel}>{shownBranches}</span>
        <Icon name="chevron-down" className={styles.chevron} />
      </button>
      <LimitChip tab={tab} model={source} />
      <IconButton
        icon="settings"
        label="View options"
        pressed={optionsActive}
        onClick={(event) => openMenu(event.currentTarget, optionsEntries)}
      />
      <DetailsButton open={detailsOpen} below={detailsBelow} onToggle={onToggleDetails} />
    </div>
  );
}

/** Shows or hides the details pane; its right-click menu says where the pane goes. */
export function DetailsButton({
  open,
  below,
  of,
  onToggle,
}: {
  readonly open: boolean;
  /** The pane sits under the graph now (else beside it). */
  readonly below?: boolean;
  /** What it has the details of: a graph, when not said. */
  readonly of?: 'graph' | 'list';
  readonly onToggle: () => void;
}) {
  const icon = below ? 'layout-panel' : 'layout-sidebar-right';
  return (
    <IconButton
      icon={open ? icon : `${icon}-off`}
      label={`${open ? 'Hide details' : 'Show details'} (right-click: beside or below)`}
      open={open}
      onClick={onToggle}
      onContextMenu={(event) => {
        event.preventDefault();
        openMenu(pointOf(event), () => [
          { kind: 'header', label: 'Details pane' },
          ...placementEntries(undefined, of),
        ]);
      }}
    />
  );
}
