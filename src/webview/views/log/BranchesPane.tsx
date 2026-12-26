import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
} from 'react';
import type { RefInfo, RemoteInfo, StashEntry, ViewConfig, WorktreeInfo } from '../../../shared/models';
import { tagOnlyHere } from '../../../shared/tagMarks';
import { absoluteTime, relativeTime } from '../../../shared/time';
import { errorText } from '../../bridge/errorText';
import { Count } from '../../components/Count';
import { Icon } from '../../components/Icon';
import { Marked, MarkedLine } from '../../components/Marked';
import {
  NOWHERE,
  openMenu,
  pointOf,
  type MenuAnchor,
  type MenuEntry,
  type MenuPoint,
} from '../../components/Menu';
import { ScrollArea } from '../../components/ScrollArea';
import { SyncCount } from '../../components/SyncCount';
import { toast } from '../../components/Toast';
import type { LogModel } from '../../graph/logModel';
import { useHost } from '../../hostContext';
import { turnFolders, useTurnedFolders } from '../../state/branchFolders';
import { toggleFavorite, useFavoriteRefs } from '../../state/favorites';
import { fetchTitle } from '../../state/fetchText';
import { runOperation, useOperations } from '../../state/operations';
import { useQuery, useRepoVersion } from '../../state/queries';
import { findInBranches } from '../../state/branchesSearch';
import { addRemote, useNarrowedRemotes, useRemotes } from '../../state/remotes';
import { showStash } from '../../state/stashes';
import { showStashes } from '../../state/store';
import type { TabModel } from '../../state/tabs';
import { dropStash, openStashMenu } from '../stash/stashMenus';
import { restoresIndex, stashSummary, stashTitle } from '../stash/stashText';
import {
  foldersOf,
  foldersTo,
  folderOfOne,
  indexOfRow,
  joinedIn,
  namesBetween,
  refsOf,
  STASHES,
  visibleRows,
  type Row,
  type Section,
} from './branchRows';
import { FetchStatus, useFetchUntilListed } from './FetchRow';
import { updateView } from './LogToolbar';
import { useMeantClicks } from './meantClicks';
import { copyWithToast, useModelVersion } from './parts';
import {
  deleteGoneEntries,
  fetchRemote,
  fetchTags,
  removeRemote,
  renameRemote,
  showRemoteMenu,
} from './remoteMenu';
import { openLinkedRepository } from './submodules';
import { SubmodulesSection } from './SubmodulesSection';
import { favoriteEntry, shownEntry } from './refDisplay';
import { FolderRow, RefRow, type EyeState, type FolderEye } from './RefRow';
import { deleteRefsEntries, newBranchInEntry, showRefsMenu } from './refsMenu';
import { TagCard, useTagHover } from './TagCard';
import { remoteOfName } from './upstreams';
import { refsShown, shownByScope, shownIn, withRefs } from './viewRefs';
import { treeIndent } from './treeIndent';
import styles from './BranchesPane.module.css';

const COLLAPSED_KEY = 'lanefold.branches.collapsed';
/** Kept with what is folded once the Stashes section is known: until then, it starts folded. */
const STASHES_KNOWN = 'known:stashes';
const NONE: ReadonlySet<string> = new Set();

function loadCollapsed(): Set<string> {
  try {
    const stored = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? 'null') as unknown;
    if (Array.isArray(stored)) {
      const collapsed = new Set(stored.filter((item): item is string => typeof item === 'string'));
      // Saved before there was a Stashes section: it starts folded, as it does the first time.
      if (!collapsed.has(STASHES_KNOWN)) collapsed.add(STASHES);
      return collapsed;
    }
  } catch {
    // Defaults below.
  }
  return new Set(['tags', STASHES]);
}

function saveCollapsed(collapsed: ReadonlySet<string>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...new Set([...collapsed, STASHES_KNOWN])]));
  } catch {
    // Not persisted; fine.
  }
}

/**
 * The remote a remote branch belongs to: the longest remote name it starts with (a name may hold
 * "/"), else what precedes its first "/".
 */
function remoteOf(ref: RefInfo, remotes: readonly string[]): string {
  return remoteOfName(ref.short, remotes) ?? ref.remote ?? '';
}

/** A stash's row: its message, the branch it was made on and its age. */
function StashRow({
  row,
  focused,
  chosen,
  atSelection,
  onClick,
  onOpen,
  onMenu,
}: {
  row: Extract<Row, { type: 'stash' }>;
  focused: boolean;
  chosen: boolean;
  /** The commit it was made on is selected in the graph. */
  atSelection: boolean;
  onClick: () => void;
  onOpen: () => void;
  onMenu: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { stash, found } = row;
  return (
    <div
      id={`branch-row-${row.id}`}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-selected={chosen}
      className={styles.row}
      data-focused={focused}
      data-at-selection={atSelection || undefined}
      style={{ paddingLeft: treeIndent(row.depth * 12, 6) }}
      title={stashSummary(stash)}
      onClick={onClick}
      onDoubleClick={onOpen}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event);
      }}
    >
      <Icon name="git-stash" className={styles.refIcon} />
      <span className={styles.name}>
        <MarkedLine text={found?.title.text ?? stashTitle(stash)} marks={found?.title.marks} />
      </span>
      {found?.ref ? (
        <span className={styles.stashBranch}>
          <Marked {...found.ref} />
        </span>
      ) : null}
      {/* git's own message names the branch already ("WIP on main"). */}
      {stash.branch && !stash.generated ? (
        <span className={styles.stashBranch}>
          <MarkedLine text={stash.branch} marks={found?.branch} />
        </span>
      ) : null}
      <span className={styles.stashAge} title={absoluteTime(stash.time)}>
        {relativeTime(stash.time)}
      </span>
    </div>
  );
}

export interface BranchesPaneProps {
  readonly repoId: string;
  readonly tab: TabModel;
  readonly model: LogModel | undefined;
  /** The stash list (newest first), for its section; undefined until it is read. */
  readonly stashes?: readonly StashEntry[];
  /** Commits selected in the graph (their refs are marked). */
  readonly selection: readonly string[];
  readonly onReveal: (ref: RefInfo) => void;
  /** Goes to a commit in the graph (the one a stash was made on). */
  readonly onRevealCommit: (sha: string) => void;
  /** Opens a ref's menu, with entries for this pane: `extra` about the view, `more` on their own. */
  readonly onMenu: (
    ref: RefInfo,
    event: { currentTarget: EventTarget | null; clientX: number; clientY: number },
    extra: readonly MenuEntry[],
    more: readonly MenuEntry[],
  ) => void;
}

/** Branches, remote branches and tags of the repository, beside the graph. */
function folderName(path: string): string {
  return path.replace(/[\\/]+$/, '').replace(/^.*[\\/]/, '');
}

function worktreeMenu(repoId: string, tree: WorktreeInfo, at: MenuPoint, open: () => void): void {
  openMenu(at, [
    { kind: 'title', label: tree.branch ? `Worktree of ${tree.branch}` : 'Worktree' },
    {
      id: 'open',
      label: 'Open in New Window',
      icon: 'multiple-windows',
      disabled: tree.current,
      reason: 'It is the worktree open here',
      onSelect: open,
    },
    {
      id: 'lanefold',
      label: 'Open in Lanefold',
      icon: 'repo',
      hint: 'Switch to it here',
      disabled: tree.current || !!tree.prunable,
      reason: tree.current ? 'It is the worktree open here' : 'Its folder is gone',
      onSelect: () => void openLinkedRepository(repoId, tree.path),
    },
    { id: 'copy', label: 'Copy path', icon: 'copy', onSelect: () => void copyWithToast(tree.path, 'path') },
    { kind: 'separator' },
    tree.prunable
      ? {
          id: 'forget',
          label: 'Forget this worktree…',
          icon: 'trash',
          hint: 'Only this missing worktree',
          onSelect: () => void runOperation({ kind: 'removeWorktree', path: tree.path, missing: true }),
        }
      : {
          id: 'remove',
          label: 'Remove worktree…',
          icon: 'trash',
          hint: `git worktree remove ${tree.path}`,
          danger: true,
          disabled: tree.main || tree.current,
          reason: tree.main
            ? 'The main worktree holds the repository: it stays'
            : 'It is the worktree open here',
          onSelect: () => void runOperation({ kind: 'removeWorktree', path: tree.path }),
        },
  ]);
}

export function BranchesPane({
  repoId,
  tab,
  model,
  stashes,
  selection,
  onReveal,
  onRevealCommit,
  onMenu,
}: BranchesPaneProps) {
  useModelVersion(model);
  const host = useHost();
  const version = useRepoVersion(host.rpc, repoId);
  const worktrees = useQuery(`${repoId}:worktrees:${version}`, () =>
    host.rpc.call('worktree.list', { repoId }),
  ).data;
  const openFolder = (path: string) =>
    void host.rpc.call('host.command', { command: 'openFolder', args: { path } }).catch(() => undefined);
  const configuredRemotes = useRemotes(repoId);
  const view = tab.view!;
  const refs = useMemo(() => model?.refs.refs ?? [], [model?.refs]);
  const head = model?.refs.head;
  const trunk = model?.refs.trunk;
  const favorites = useFavoriteRefs(repoId);
  const [collapsed, setCollapsed] = useState(loadCollapsed);
  const turned = useTurnedFolders(repoId);
  const [filter, setFilter] = useState('');
  const [focus, setFocus] = useState<string>();
  /**
   * What menus and keys act on: refs by their full names (a favorite is listed twice), or one
   * stash by its commit. Whether the view shows them is another matter: that is the eye's.
   */
  const [chosen, setChosen] = useState(NONE);
  /** The row a range of chosen ones starts from. */
  const [anchor, setAnchor] = useState<string>();
  const fetching = useFetchUntilListed(repoId, model?.refs);
  /** An operation is running: another would not start. */
  const operating = useOperations((state) => !!state.starting || !!state.running);
  const busy = operating || !!fetching;
  const treeRef = useRef<HTMLDivElement>(null);
  const tagHover = useTagHover();
  const meantClicks = useMeantClicks(refs);
  const [treeFocused, setTreeFocused] = useState(false);

  const shownOf = useMemo(() => shownIn(view), [view]);
  const chosenRefs = useMemo(
    () => (chosen.size > 0 ? refs.filter((ref) => chosen.has(ref.name)) : []),
    [refs, chosen],
  );
  const selected = useMemo(() => new Set(selection), [selection]);

  const sections = useMemo<Section[]>(() => {
    const byName = (a: RefInfo, b: RefInfo) => a.short.localeCompare(b.short);
    const favoriteSet = new Set(favorites);
    const list: Section[] = [];
    const favs = refs.filter((ref) => favoriteSet.has(ref.name)).sort(byName);
    if (favs.length > 0)
      list.push({
        id: 'favorites',
        label: 'Favorites',
        icon: 'star-empty',
        refs: favs,
        labelOf: (r) => r.short,
        folders: false,
      });
    const local = refs.filter((ref) => ref.kind === 'branch').sort(byName);
    const current = local.filter((ref) => ref.isHead);
    list.push({
      id: 'local',
      label: 'Branches',
      icon: 'git-branch',
      refs: local,
      labelOf: (r) => r.short,
      // Where you are, then the main branch: the one to go back to.
      first: [...current, ...local.filter((ref) => ref.short === trunk && !ref.isHead)],
      folders: true,
    });
    // One section per remote, fetched or not, and per remote whose branches outlived it.
    const configured = (configuredRemotes ?? []).map((remote) => remote.name);
    const owner = (ref: RefInfo) => remoteOf(ref, configured);
    const remoteRefs = refs.filter((ref) => ref.kind === 'remote' && !ref.short.endsWith('/HEAD'));
    const remotes = [...new Set([...configured, ...remoteRefs.map(owner)])].sort();
    for (const remote of remotes) {
      const prefix = `${remote}/`;
      list.push({
        // ":" ends the name (no ref name holds one): remote "team"'s folder "ci" is not remote "team/ci".
        id: `remote:${remote}:`,
        label: remote || 'Remote',
        icon: 'cloud',
        refs: remoteRefs.filter((ref) => owner(ref) === remote).sort(byName),
        labelOf: (r) => (r.short.startsWith(prefix) ? r.short.slice(prefix.length) : r.short),
        folders: true,
        remote,
      });
    }
    const tags = refs.filter((ref) => ref.kind === 'tag');
    if (tags.length > 0)
      list.push({
        id: 'tags',
        label: 'Tags',
        icon: 'tag',
        // Newest first: the latest releases are the interesting ones.
        refs: tags.sort((a, b) => (b.date ?? 0) - (a.date ?? 0) || b.short.localeCompare(a.short)),
        labelOf: (r) => r.short,
        folders: false,
      });
    return list;
  }, [refs, trunk, favorites, configuredRemotes]);

  const rows = useMemo(
    () => visibleRows(sections, collapsed, filter, stashes ?? [], turned),
    [sections, collapsed, filter, stashes, turned],
  );
  // With nothing found, the Branches view may know more: it can ask remotes for what is not fetched.
  const nothingFound = rows.length === 0 && filter.trim() !== '';
  const allRemotes = useMemo(
    () => (configuredRemotes ?? []).map((remote) => remote.name),
    [configuredRemotes],
  );
  const narrowed = useNarrowedRemotes(repoId, allRemotes, nothingFound);
  const checkedOutElsewhere = useMemo(
    () =>
      new Map(
        (worktrees ?? []).flatMap((tree) =>
          tree.branch && !tree.current ? [[tree.branch, tree.path] as const] : [],
        ),
      ),
    [worktrees],
  );
  // Tags made here and not pushed, for the Tags section's heading (as a branch's ↑ counts commits).
  const tagsOnlyHere = useMemo(
    () => refs.filter((ref) => ref.kind === 'tag' && tagOnlyHere(ref)).length,
    [refs],
  );
  const remoteNames = useMemo(
    () =>
      [...new Set(refs.flatMap((ref) => (ref.kind === 'remote' && ref.remote ? [ref.remote] : [])))].sort(),
    [refs],
  );
  const focusIndex = Math.max(0, indexOfRow(rows, focus));
  // Until the remotes are known, every remote section counts as configured.
  const isConfigured = (remote: string) =>
    !configuredRemotes || configuredRemotes.some((candidate) => candidate.name === remote);
  const isFetched = (remote: string) =>
    !!fetching && isConfigured(remote) && (fetching.remote === undefined || fetching.remote === remote);
  const remoteTitle = (remote: string) => {
    if (!configuredRemotes) return undefined;
    const info = configuredRemotes.find((candidate) => candidate.name === remote);
    if (!info)
      return `${remote}: its remote branches remain, but it is no longer a remote of this repository`;
    const push = info.pushUrls?.join(' · ') ?? info.pushUrl;
    return [remote, info.url ?? 'no URL', push ? `pushes to ${push}` : ''].filter(Boolean).join(' · ');
  };
  /** For a menu that depends on the remotes: opened before they are known, it asks for them first. */
  const withRemotes = (open: (remotes: readonly RemoteInfo[]) => void) => {
    if (configuredRemotes) open(configuredRemotes);
    else
      void host.rpc
        .call('repo.remotes', { repoId })
        .then(open, (error: unknown) =>
          toast('Could not read the remotes', { kind: 'error', detail: errorText(error) }),
        );
  };
  /** Folding and unfolding the folders of a section, those in folders too: nothing where it has none. */
  const foldEntries = (id: string): MenuEntry[] => {
    const section = sections.find((other) => other.id === id);
    if (!section || !visibleRows([section], NONE, '', []).some((row) => row.type === 'folder')) return [];
    const foldAll = (open: boolean) => () => {
      reveal(id);
      setOpen(foldersOf(section), open, section.remote);
      if (open && collapsed.has(id)) toggle(id);
    };
    return [
      { kind: 'separator' },
      { id: 'fold-all', label: 'Fold all folders', icon: 'collapse-all', onSelect: foldAll(false) },
      { id: 'unfold-all', label: 'Unfold all folders', icon: 'expand-all', onSelect: foldAll(true) },
    ];
  };
  const remoteMenu = (remote: string, anchor: MenuAnchor) =>
    withRemotes((remotes) =>
      showRemoteMenu(anchor, repoId, remote, remotes, refs, foldEntries(`remote:${remote}:`)),
    );
  /** The Branches section's: a new branch, and deleting the branches whose upstream is gone. */
  const branchesMenu = (anchor: MenuAnchor) =>
    openMenu(anchor, [
      { kind: 'title', label: 'Branches' },
      {
        id: 'new-branch',
        label: 'New branch…',
        icon: 'git-branch-create',
        hint: 'git switch -c <name>',
        disabled: !head || head.unborn,
        reason: 'There is no commit to start it at yet',
        onSelect: () => void runOperation({ kind: 'createBranch', name: '', at: 'HEAD', checkout: true }),
      },
      ...deleteGoneEntries(
        refs,
        (configuredRemotes ?? []).map((remote) => remote.name),
      ),
      ...foldEntries('local'),
    ]);

  /** The Tags section's: every tag of the remotes, and every tag here to a remote. */
  const tagsMenu = (anchor: MenuAnchor) =>
    withRemotes((known) => {
      const remotes = known.map((remote) => remote.name);
      const pushTo = remotes.includes('origin') ? 'origin' : remotes[0];
      openMenu(anchor, [
        { kind: 'title', label: 'Tags' },
        {
          id: 'fetch-tags',
          label: remotes.length === 1 ? `Fetch tags from ${remotes[0]}` : 'Fetch tags',
          icon: 'repo-fetch',
          hint: `git fetch --tags ${remotes.length === 1 ? remotes[0] : '--all'}`,
          disabled: remotes.length === 0,
          reason: 'This repository has no remote to fetch from',
          onSelect: () => fetchTags(),
        },
        {
          id: 'push-tags',
          label: pushTo ? `Push all tags to ${pushTo}…` : 'Push all tags…',
          icon: 'cloud-upload',
          hint: `git push ${pushTo ?? '<remote>'} --tags`,
          disabled: !pushTo,
          reason: 'This repository has no remote to push to',
          onSelect: () => void runOperation({ kind: 'pushTag', remote: pushTo }, { review: true }),
        },
      ]);
    });

  /**
   * Scrolls a row into sight. A heading stays at the top while its branches go by (`.section` is
   * sticky): it is in sight where it belongs, over them.
   */
  const reveal = (id: string) => {
    const element = document.getElementById(`branch-row-${id}`);
    if (!element) return;
    element.style.position = 'relative';
    element.scrollIntoView({ block: 'nearest' });
    element.style.position = '';
  };

  const toggle = (id: string) => {
    // Before its branches go: a heading at the top would otherwise scroll away with them.
    reveal(id);
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setCollapsed(next);
    saveCollapsed(next);
  };

  /** Opens or folds folders, all of a remote (which start folded) or all of the local branches. */
  const setOpen = (ids: readonly string[], open: boolean, remote: string | undefined) =>
    turnFolders(repoId, ids, open === (remote !== undefined));
  const toggleFolder = (row: Extract<Row, { type: 'folder' }>) => {
    reveal(row.id);
    setOpen(joinedIn(row), !row.expanded, row.remote);
  };

  /** Where the list comes back with its folds: a row to have in sight in it, else a folder it is in. */
  const comingBack = useRef<readonly string[]>([]);
  useLayoutEffect(() => {
    const id = comingBack.current.find((one) => document.getElementById(`branch-row-${one}`));
    comingBack.current = [];
    if (id !== undefined) reveal(id);
  }, [rows]);
  const changeFilter = (text: string) => {
    // What was found and chosen stays in sight: what it is in opens.
    const row = filter.trim() && !text.trim() ? rows.find((other) => other.id === anchor) : undefined;
    if (row && (row.type === 'stash' ? chosen.has(row.stash.sha) : isChosen(row))) {
      const section = sections.find((other) => row.id.startsWith(`${other.id}:refs/`));
      const folders = section?.folders && row.type === 'ref' ? foldersTo(section, row.ref) : [];
      if (folders.length > 0) setOpen(folders, true, section?.remote);
      const heading = section?.id ?? STASHES;
      if (collapsed.has(heading)) toggle(heading);
      comingBack.current = [row.id, ...folders.reverse()];
    }
    setFilter(text);
  };

  const setView = (next: ViewConfig) => {
    if (next !== view) updateView(tab, next);
  };

  /** The refs a row's menu, eye and keys act on: every one chosen when it is among them, else its own. */
  const actsOn = (row: Row): readonly RefInfo[] => {
    const own = refsOf(row);
    return own.length < chosenRefs.length && own.every((ref) => chosen.has(ref.name)) ? chosenRefs : own;
  };
  const isChosen = (row: Row): boolean => {
    const own = refsOf(row);
    return own.length > 0 && own.every((ref) => chosen.has(ref.name));
  };
  const choose = (row: Row) => {
    setChosen(new Set(row.type === 'stash' ? [row.stash.sha] : refsOf(row).map((ref) => ref.name)));
    setAnchor(row.id);
  };
  /** Chooses from the range's first row (else the one in focus) to `row`; `add`: besides those chosen. */
  const chooseTo = (row: Row, add = false) => {
    const from = anchor ?? focus;
    const names = namesBetween(rows, from, row.id);
    setChosen(new Set(add ? [...chosen, ...names] : names));
    if (anchor === undefined) setAnchor(from ?? row.id);
  };
  const chooseToo = (row: Row) => {
    const next = new Set(chosenRefs.map((ref) => ref.name));
    const names = refsOf(row).map((ref) => ref.name);
    const out = names.every((name) => next.has(name));
    for (const name of names) {
      if (out) next.delete(name);
      else next.add(name);
    }
    setChosen(next);
    setAnchor(row.id);
  };
  /** A click on a branch or folder: with Shift or Ctrl (Cmd) it chooses several, and goes nowhere. */
  const press = (row: Extract<Row, { type: 'ref' | 'folder' }>, event: MouseEvent) => {
    setFocus(row.id);
    const mod = event.ctrlKey || event.metaKey;
    if (event.shiftKey) chooseTo(row, mod);
    else if (mod) chooseToo(row);
    else if (row.type === 'folder') toggleFolder(row);
    else {
      choose(row);
      onReveal(row.ref);
    }
  };

  /** Hides what the row acts on in the view, or shows it: as the row's own eye says. */
  const toggleShown = (row: Extract<Row, { type: 'ref' | 'folder' }>) => {
    const eye = row.type === 'ref' ? eyeOf(row) : folderEyeOf(row);
    if (!eye.fixed) setView(withRefs(view, actsOn(row), !eye.shown, refs));
  };
  const chosenShown = useMemo(() => refsShown(view, chosenRefs), [view, chosenRefs]);
  /** How many a row's eye shows or hides, and why it cannot, when it acts on every one chosen. */
  const eyeOfChosen = (shown: boolean) => ({
    count: chosenShown.shown.length + chosenShown.left.length,
    fixed: (shown ? chosenShown.shown : chosenShown.left).length > 0 ? undefined : chosenShown.fixed,
  });
  const eyeOf = (row: Extract<Row, { type: 'ref' }>): EyeState => {
    const state = shownOf(row.ref);
    return {
      count: 1,
      ...state,
      stays: !state.fixed && state.shown !== shownByScope(view, row.ref),
      ...(actsOn(row) === chosenRefs ? eyeOfChosen(state.shown) : {}),
    };
  };
  const folderEyeOf = (row: Extract<Row, { type: 'folder' }>): FolderEye => {
    let showing = 0;
    let free = 0;
    let freeShowing = 0;
    let apart = 0;
    let fixed: string | undefined;
    for (const ref of row.refs) {
      const state = shownOf(ref);
      if (state.shown) showing++;
      if (state.fixed) fixed ??= state.fixed;
      else {
        free++;
        if (state.shown) freeShowing++;
        if (state.shown !== shownByScope(view, ref)) apart++;
      }
    }
    const shown = free > 0 ? freeShowing > 0 : showing > 0;
    return {
      shown,
      count: free,
      fixed: free > 0 ? undefined : fixed,
      stays: free > 0 && apart === free,
      ...(actsOn(row) === chosenRefs ? eyeOfChosen(shown) : {}),
      showing,
      apart,
    };
  };

  const refsContext = {
    repoId,
    shown: { view, setView },
    all: refs,
    head,
    favorites,
    remotes: (configuredRemotes ?? []).map((remote) => remote.name),
  };
  /**
   * A row's menu: of every branch chosen when it is one of them, else of the row alone, which is
   * then the one chosen.
   */
  const rowMenu = (
    row: Extract<Row, { type: 'ref' | 'folder' }>,
    at: { currentTarget: EventTarget | null; clientX: number; clientY: number },
    fromKeyboard = false,
  ) => {
    const place = fromKeyboard ? rowElement(row) : null;
    const where = place ?? pointOf(at);
    const targets = actsOn(row);
    setFocus(row.id);
    tagHover.leave();
    if (targets === chosenRefs)
      return showRefsMenu(where, refsContext, targets, undefined, {
        [(row.type === 'ref' ? eyeOf(row) : folderEyeOf(row)).shown ? 'hide' : 'show']: 'Space',
        remove: 'Delete',
      });
    choose(row);
    if (row.type === 'folder') showRefsMenu(where, refsContext, targets, row);
    else {
      // Alone in its folder, it has the folder's row too: what that offered is here.
      const folder = folderOfOne(row.ref, refs);
      onMenu(row.ref, at, extraEntries(row.ref), folder ? [newBranchInEntry(folder, head)] : []);
    }
  };

  const extraEntries = (ref: RefInfo): MenuEntry[] => [
    favoriteEntry(repoId, ref, favorites),
    shownEntry(view, ref, refs, setView, 'Space'),
  ];

  /** The branches the pane has no room for, in the view that lists them all. */
  const showAll = (row: Extract<Row, { type: 'more' }>) => {
    if (row.all === undefined) return;
    setFocus(row.id);
    findInBranches({ text: row.within ?? filter.trim(), here: row.here });
  };

  const rowElement = (row: Row) => document.getElementById(`branch-row-${row.id}`);

  /** A stash's menu, as it is everywhere, with the way to the Stashes tab. */
  const stashMenu = (stash: StashEntry, anchor: MenuAnchor) =>
    openStashMenu(anchor, stash, { index: restoresIndex(stash, head?.sha), where: 'branches' });

  const moveFocus = (index: number, choosing = false) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))];
    if (!row) return;
    setFocus(row.id);
    if (choosing) chooseTo(row);
    else setAnchor(row.id);
    reveal(row.id);
  };

  const onTreeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const row = rows[focusIndex];
    if (!row) return;
    const expandable = row.type === 'section' || row.type === 'folder';
    const fold = (one: Extract<Row, { type: 'section' | 'folder' }>) =>
      one.type === 'folder' ? toggleFolder(one) : toggle(one.id);
    const menuKey = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    const choosing = event.shiftKey;
    // A tag's card goes on Escape (it comes back when focus next rests on a tag).
    if (event.key === 'Escape' && tagHover.target) tagHover.leave();
    else if (event.key === 'Escape' && chosen.size > 0) setChosen(NONE);
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a')
      setChosen(new Set(rows.flatMap((other) => (other.type === 'ref' ? [other.ref.name] : []))));
    else if (event.key === 'ArrowDown') moveFocus(focusIndex + 1, choosing);
    else if (event.key === 'ArrowUp') moveFocus(focusIndex - 1, choosing);
    else if (event.key === 'Home') moveFocus(0, choosing);
    else if (event.key === 'End') moveFocus(rows.length - 1, choosing);
    else if (event.key === 'PageDown') moveFocus(focusIndex + 10, choosing);
    else if (event.key === 'PageUp') moveFocus(focusIndex - 10, choosing);
    else if (event.key === 'ArrowRight') {
      if (expandable && !row.expanded) fold(row);
      else moveFocus(focusIndex + 1);
    } else if (event.key === 'ArrowLeft') {
      if (expandable && row.expanded) fold(row);
      else {
        // To the enclosing folder or section.
        const depth = row.type === 'section' ? 0 : row.depth;
        for (let i = focusIndex - 1; i >= 0; i--) {
          const above = rows[i]!;
          const aboveDepth = above.type === 'section' ? 0 : above.depth;
          if ((above.type === 'section' || above.type === 'folder') && aboveDepth < depth) {
            moveFocus(i);
            break;
          }
        }
      }
    } else if (event.key === ' ' && row.type === 'ref') toggleShown(row);
    else if (event.key === 'Enter' || event.key === ' ') {
      if (row.type === 'ref') {
        choose(row);
        onReveal(row.ref);
      } else if (row.type === 'stash') {
        choose(row);
        onRevealCommit(row.stash.base);
      } else if (row.type === 'unfetched') {
        if (!busy && !isFetched(row.remote)) fetchRemote(row.remote);
      } else if (row.type === 'addRemote') addRemote(configuredRemotes);
      else if (row.type === 'more') showAll(row);
      else if (expandable) fold(row);
    } else if ((row.type === 'ref' || row.type === 'folder') && menuKey) {
      const element = rowElement(row);
      const rect = element?.getBoundingClientRect();
      rowMenu(row, { currentTarget: element, clientX: rect?.left ?? 0, clientY: rect?.bottom ?? 0 }, true);
    } else if (row.type === 'stash' && menuKey) {
      // From the keyboard, at the row (its first entry active).
      stashMenu(row.stash, rowElement(row) ?? NOWHERE);
    } else if (row.type === 'stash' && event.key === 'Delete') {
      dropStash(row.stash);
    } else if (row.type === 'ref' && event.key === 'F2' && row.ref.kind === 'branch') {
      void runOperation({ kind: 'renameBranch', from: row.ref.short, to: row.ref.short });
    } else if (row.type === 'ref' && event.key === 'Delete' && actsOn(row) === chosenRefs) {
      // Of one kind, they are reviewed at once; of several, the menu says which would go.
      const entries = deleteRefsEntries(chosenRefs, refsContext.remotes);
      if (entries.length === 1 && !entries[0]!.disabled) entries[0]!.onSelect();
      else rowMenu(row, { currentTarget: null, clientX: 0, clientY: 0 }, true);
    } else if (row.type === 'ref' && event.key === 'Delete' && !row.ref.isHead) {
      void runOperation(
        row.ref.kind === 'tag'
          ? { kind: 'deleteTag', name: row.ref.short }
          : row.ref.kind === 'remote'
            ? { kind: 'deleteRemoteBranch', name: row.ref.short }
            : { kind: 'deleteBranch', name: row.ref.short },
        // From a remote, always reviewed: Undo cannot bring it back.
        { review: row.ref.kind === 'remote' },
      );
    } else if (
      row.type === 'section' &&
      (row.remote !== undefined || row.id === 'local' || row.id === 'tags') &&
      menuKey
    ) {
      // From the keyboard, at the row (its first entry active).
      const anchor = rowElement(row) ?? NOWHERE;
      if (row.remote !== undefined) remoteMenu(row.remote, anchor);
      else if (row.id === 'tags') tagsMenu(anchor);
      else branchesMenu(anchor);
    } else if (
      row.type === 'section' &&
      row.remote !== undefined &&
      isConfigured(row.remote) &&
      (event.key === 'F2' || event.key === 'Delete')
    ) {
      if (event.key === 'F2') renameRemote(row.remote);
      else removeRemote(row.remote);
    } else return;
    event.preventDefault();
  };

  const focused = rows[focusIndex];
  // From the keyboard too: the card of the tag the tree's focus rests on.
  const focusedTag =
    treeFocused && focus !== undefined && focused?.type === 'ref' && focused.ref.kind === 'tag'
      ? focused
      : undefined;
  const { rest: restOnTag, leave: leaveTag } = tagHover;
  useEffect(() => {
    if (!focusedTag) return;
    restOnTag(focusedTag.ref, document.getElementById(`branch-row-${focusedTag.id}`));
    return leaveTag;
  }, [focusedTag, restOnTag, leaveTag]);
  return (
    <div className={styles.root}>
      <div className={styles.search}>
        <Icon name="filter" className={styles.searchIcon} />
        <input
          className={styles.searchInput}
          value={filter}
          placeholder="Filter branches and tags"
          aria-label="Filter branches and tags"
          spellCheck={false}
          onChange={(event) => changeFilter(event.target.value)}
          onKeyDown={(event) => {
            // Keys that drive an input method's composition are not commands.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Escape' && filter) {
              event.preventDefault();
              event.stopPropagation();
              changeFilter('');
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              treeRef.current?.focus();
              const first = rows.find((row) => row.type === 'ref' || row.type === 'stash');
              if (first) {
                setFocus(first.id);
                setAnchor(first.id);
              }
            } else if (event.key === 'Enter') {
              const first = rows.find((row) => row.type === 'ref' || row.type === 'stash');
              if (first) choose(first);
              if (first?.type === 'ref') onReveal(first.ref);
              else if (first?.type === 'stash') onRevealCommit(first.stash.base);
            }
          }}
        />
      </div>
      {nothingFound ? (
        <div className={styles.empty}>
          <span>No branches or tags match “{filter.trim()}”.</span>
          {narrowed.length > 0 ? (
            <button
              type="button"
              className={styles.viewButton}
              title={`The Branches view can also look among the branches of ${narrowed.join(', ')} that are not fetched here`}
              onClick={() => findInBranches({ text: filter.trim() })}
            >
              <Icon name="list-tree" />
              <span>Look in Branches</span>
            </button>
          ) : null}
        </div>
      ) : null}
      <ScrollArea
        ref={treeRef}
        className={styles.tree}
        role="tree"
        aria-label="Branches, remotes and tags"
        aria-multiselectable
        tabIndex={0}
        aria-activedescendant={focused ? `branch-row-${focused.id}` : undefined}
        onKeyDown={onTreeKey}
        onFocus={() => setTreeFocused(true)}
        onBlur={() => setTreeFocused(false)}
        onScroll={tagHover.hide}
        {...meantClicks}
      >
        {rows.map((row, index) => {
          if (row.type === 'ref') {
            return (
              <RefRow
                key={row.id}
                row={row}
                model={model}
                focused={index === focusIndex && focus !== undefined}
                chosen={isChosen(row)}
                current={!!row.ref.isHead && row.ref.short === head?.branch}
                atSelection={selected.has(row.ref.target)}
                eye={eyeOf(row)}
                favorite={favorites.includes(row.ref.name)}
                elsewhere={row.ref.kind === 'branch' ? checkedOutElsewhere.get(row.ref.short) : undefined}
                describedBy={tagHover.target?.tag === row.ref ? tagHover.id : undefined}
                onClick={(event) => press(row, event)}
                onMenu={(event) => rowMenu(row, event)}
                onRest={
                  row.ref.kind === 'tag' ? (element) => tagHover.rest(row.ref, element, true) : undefined
                }
                onToggleShown={() => {
                  setFocus(row.id);
                  toggleShown(row);
                }}
                onToggleFavorite={() => toggleFavorite(repoId, row.ref.name)}
              />
            );
          }
          if (row.type === 'folder') {
            return (
              <FolderRow
                key={row.id}
                row={row}
                focused={index === focusIndex && focus !== undefined}
                chosen={isChosen(row)}
                eye={folderEyeOf(row)}
                onClick={(event) => press(row, event)}
                onMenu={(event) => rowMenu(row, event)}
                onToggleShown={() => {
                  setFocus(row.id);
                  toggleShown(row);
                }}
              />
            );
          }
          if (row.type === 'stash') {
            return (
              <StashRow
                key={row.id}
                row={row}
                focused={index === focusIndex && focus !== undefined}
                chosen={chosen.has(row.stash.sha)}
                atSelection={selected.has(row.stash.base)}
                onClick={() => {
                  setFocus(row.id);
                  choose(row);
                  onRevealCommit(row.stash.base);
                }}
                onOpen={() => showStash(row.stash)}
                onMenu={(event) => {
                  setFocus(row.id);
                  choose(row);
                  stashMenu(row.stash, pointOf(event));
                }}
              />
            );
          }
          if (row.type === 'more') {
            if (row.all !== undefined)
              return (
                <div
                  key={row.id}
                  id={`branch-row-${row.id}`}
                  role="treeitem"
                  aria-level={row.depth + 1}
                  className={styles.showAll}
                  data-focused={index === focusIndex && focus !== undefined}
                  style={{ paddingLeft: treeIndent(row.depth * 12, 6) }}
                  onClick={() => showAll(row)}
                >
                  <button
                    type="button"
                    className={styles.viewButton}
                    tabIndex={-1}
                    title="Every branch, with its author and date"
                  >
                    <Icon name="list-tree" />
                    <span>Show all {row.all.toLocaleString()} in Branches</span>
                  </button>
                </div>
              );
            return (
              <div
                key={row.id}
                className={styles.more}
                style={{ paddingLeft: treeIndent(row.depth * 12, 6) }}
              >
                {row.count.toLocaleString()} more — {filter.trim() ? 'type more of the name' : 'filter'} to
                find them
              </div>
            );
          }
          if (row.type === 'unfetched') {
            return (
              <div
                key={row.id}
                id={`branch-row-${row.id}`}
                role="treeitem"
                aria-level={row.depth + 1}
                className={styles.unfetched}
                data-focused={index === focusIndex && focus !== undefined}
                style={{ paddingLeft: treeIndent(row.depth * 12, 6) }}
                onClick={() => setFocus(row.id)}
              >
                {fetching && isFetched(row.remote) ? (
                  <FetchStatus fetching={fetching} />
                ) : (
                  <>
                    <span className={styles.unfetchedText}>No branches fetched yet</span>
                    <button
                      type="button"
                      className={styles.inlineAction}
                      tabIndex={-1}
                      title={`Download the branches of ${row.remote}`}
                      disabled={busy}
                      onClick={(event) => {
                        event.stopPropagation();
                        setFocus(row.id);
                        fetchRemote(row.remote);
                      }}
                    >
                      Fetch
                    </button>
                  </>
                )}
              </div>
            );
          }
          if (row.type === 'addRemote') {
            return (
              <div
                key={row.id}
                id={`branch-row-${row.id}`}
                role="treeitem"
                aria-level={1}
                className={styles.addRemote}
                data-focused={index === focusIndex && focus !== undefined}
                title="Add a remote: a repository to fetch from and push to"
                onClick={() => {
                  setFocus(row.id);
                  addRemote(configuredRemotes);
                }}
              >
                <Icon name="add" className={styles.chevron} />
                <span className={styles.name}>Add remote…</span>
              </div>
            );
          }
          const { remote } = row;
          const fetched = remote !== undefined && isFetched(remote);
          return (
            <div
              key={row.id}
              id={`branch-row-${row.id}`}
              role="treeitem"
              aria-level={1}
              aria-expanded={row.expanded}
              className={styles.section}
              data-focused={index === focusIndex && focus !== undefined}
              title={remote !== undefined ? remoteTitle(remote) : undefined}
              onClick={() => {
                setFocus(row.id);
                toggle(row.id);
              }}
              onContextMenu={
                remote !== undefined || row.id === 'local' || row.id === 'tags'
                  ? (event) => {
                      event.preventDefault();
                      setFocus(row.id);
                      const at = pointOf(event);
                      if (remote !== undefined) remoteMenu(remote, at);
                      else if (row.id === 'tags') tagsMenu(at);
                      else branchesMenu(at);
                    }
                  : undefined
              }
            >
              <Icon name={row.expanded ? 'chevron-down' : 'chevron-right'} className={styles.chevron} />
              <Icon name={row.icon} className={styles.sectionIcon} />
              <span className={styles.name}>
                <Marked text={row.label} marks={row.marks} />
              </span>
              {fetched && row.count === 0 ? null : <Count className={styles.count}>{row.count}</Count>}
              {row.id === 'tags' && tagsOnlyHere > 0 ? (
                <SyncCount
                  direction="up"
                  count={tagsOnlyHere}
                  title={`${tagsOnlyHere} ${tagsOnlyHere === 1 ? 'tag is' : 'tags are'} only here: on no remote yet`}
                />
              ) : null}
              {row.id === 'local' && head && !head.unborn ? (
                <button
                  type="button"
                  className={styles.sectionAction}
                  tabIndex={-1}
                  title="New branch at HEAD"
                  aria-label="New branch"
                  onClick={(event) => {
                    event.stopPropagation();
                    void runOperation({ kind: 'createBranch', name: '', at: 'HEAD', checkout: true });
                  }}
                >
                  <Icon name="add" />
                </button>
              ) : null}
              {fetched ? (
                <span
                  className={styles.sectionBusy}
                  role="img"
                  aria-label={fetchTitle(remote)}
                  title={fetchTitle(remote)}
                >
                  <Icon name="loading" spin />
                </span>
              ) : remote !== undefined && isConfigured(remote) ? (
                <button
                  type="button"
                  className={styles.sectionAction}
                  tabIndex={-1}
                  title={`Fetch ${remote}`}
                  aria-label={`Fetch ${remote}`}
                  disabled={busy}
                  onClick={(event) => {
                    event.stopPropagation();
                    fetchRemote(remote);
                  }}
                >
                  <Icon name="repo-fetch" />
                </button>
              ) : null}
              {row.id === STASHES ? (
                <button
                  type="button"
                  className={styles.sectionAction}
                  tabIndex={-1}
                  title="Show the stash list, with what each stash holds"
                  aria-label="Show the stash list"
                  onClick={(event) => {
                    event.stopPropagation();
                    showStashes();
                  }}
                >
                  <Icon name="list-unordered" />
                </button>
              ) : null}
              {row.id === 'tags' && remoteNames.length > 0 ? (
                <button
                  type="button"
                  className={styles.sectionAction}
                  tabIndex={-1}
                  title={`Push all tags to ${remoteNames.includes('origin') ? 'origin' : remoteNames[0]}`}
                  aria-label="Push all tags"
                  onClick={(event) => {
                    event.stopPropagation();
                    void runOperation(
                      { kind: 'pushTag', remote: remoteNames.includes('origin') ? 'origin' : remoteNames[0] },
                      { review: true },
                    );
                  }}
                >
                  <Icon name="cloud-upload" />
                </button>
              ) : null}
            </div>
          );
        })}
      </ScrollArea>
      {worktrees && (worktrees.length > 1 || worktrees.some((tree) => tree.prunable)) ? (
        <ScrollArea className={styles.worktrees} role="group" aria-label="Worktrees">
          <div
            className={styles.section}
            aria-expanded={!collapsed.has('worktrees')}
            onClick={() => toggle('worktrees')}
          >
            <Icon
              name={collapsed.has('worktrees') ? 'chevron-right' : 'chevron-down'}
              className={styles.chevron}
            />
            <Icon name="multiple-windows" className={styles.sectionIcon} />
            <span className={styles.name}>Worktrees</span>
            <Count className={styles.count}>{worktrees.length}</Count>
          </div>
          {collapsed.has('worktrees')
            ? null
            : worktrees.map((tree) => (
                <div
                  key={tree.path}
                  className={styles.row}
                  data-current={tree.current}
                  style={{ paddingLeft: 18 }}
                  title={[tree.path, tree.prunable, tree.locked && `locked: ${tree.locked}`]
                    .filter(Boolean)
                    .join(' · ')}
                  onDoubleClick={() => !tree.current && openFolder(tree.path)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    worktreeMenu(repoId, tree, pointOf(event), () => openFolder(tree.path));
                  }}
                >
                  <Icon name={tree.main ? 'root-folder' : 'folder'} className={styles.refIcon} />
                  <span className={styles.name}>
                    {folderName(tree.path)}
                    {tree.branch ? <span className={styles.worktreeBranch}> {tree.branch}</span> : null}
                  </span>
                  {tree.prunable ? (
                    <Icon name="warning" className={styles.gone} title={tree.prunable} />
                  ) : null}
                  {tree.locked ? <Icon name="lock" className={styles.elsewhere} title={tree.locked} /> : null}
                </div>
              ))}
        </ScrollArea>
      ) : null}
      <SubmodulesSection
        repoId={repoId}
        collapsed={collapsed.has('submodules')}
        onToggle={() => toggle('submodules')}
      />
      {tagHover.target ? (
        <TagCard repoId={repoId} {...tagHover.target} placement="right-start" id={tagHover.id} />
      ) : null}
    </div>
  );
}
