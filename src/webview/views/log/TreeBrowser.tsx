import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { create } from 'zustand';
import type { ChangedFile, FileStatus, TreeEntry } from '../../../shared/models';
import { within, wordMatcher, type Span } from '../../../shared/searchMatch';
import { errorText } from '../../bridge/errorText';
import { Icon } from '../../components/Icon';
import { Marked, MarkedLine } from '../../components/Marked';
import { openMenu, pointOf, type MenuEntry } from '../../components/Menu';
import { Segmented } from '../../components/Segmented';
import { toast } from '../../components/Toast';
import { shortSha } from '../../graph/format';
import type { LogModel } from '../../graph/logModel';
import { useHost } from '../../hostContext';
import { useQuery } from '../../state/queries';
import { fileLinkEntries } from './codeLinks';
import { openFileDiff } from './diffActions';
import { commitFileEntries, fileMenu, type FileMenuScope } from './fileMenus';
import { openFileHistoryTab } from './logMenus';
import { copyWithToast } from './parts';
import { scrollParent, useViewWindow } from './viewWindow';
import fileStyles from './FileList.module.css';
import { inlinePath, pathLabel } from '../../components/PathText';
import { treeIndent } from './treeIndent';
import styles from './TreeBrowser.module.css';

/** Which files a commit's details list: those it changed, or all it has. */
export type FilesShown = 'changed' | 'all';

/**
 * The choice between a commit's changed files and all its files, shared by every commit's
 * details while the view is open: stepping through commits keeps looking at the same thing.
 */
const useFilesShown = create<{ shown: FilesShown; show(shown: FilesShown): void }>((set) => ({
  shown: 'changed',
  show: (shown) => set({ shown }),
}));

export function useFilesChoice(): FilesShown {
  return useFilesShown((state) => state.shown);
}

/** The switch between a commit's changed files and all its files, for the file section's heading. */
export function FilesSwitch() {
  const { shown, show } = useFilesShown();
  return (
    <Segmented
      size="small"
      label="Files shown"
      value={shown}
      onChange={show}
      options={[
        { value: 'changed', label: 'Changed', title: 'The files this commit changed' },
        {
          value: 'all',
          label: 'All files',
          title: 'Every file as of this commit, changed by it or not (git ls-tree)',
        },
      ]}
    />
  );
}

/** The box that finds files by name anywhere in the commit's tree. */
export function TreeFilter({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <span className={styles.filter}>
      <Icon name="search" className={styles.filterIcon} />
      <input
        className={styles.filterInput}
        value={value}
        placeholder="Find a file by name"
        aria-label="Find a file by name"
        title="Finds files by name anywhere in this commit (with a “/”, by path)"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // Keys that drive an input method's composition are not commands.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' && value) {
            event.preventDefault();
            event.stopPropagation();
            onChange('');
          }
        }}
      />
    </span>
  );
}

const collator = new Intl.Collator();

/** Folders that were listed, by repository and by the folder's own tree (which never changes). */
const listings = new Map<string, readonly TreeEntry[]>();
const LISTINGS_KEPT = 2000;

/** Keeps a folder's entries: folders first, then files, by name (as the tree of changed files). */
function remember(key: string, entries: readonly TreeEntry[]): void {
  const sorted = [...entries].sort(
    (a, b) => Number(a.kind !== 'folder') - Number(b.kind !== 'folder') || collator.compare(a.path, b.path),
  );
  listings.delete(key);
  listings.set(key, sorted);
  while (listings.size > LISTINGS_KEPT) listings.delete(listings.keys().next().value as string);
}

/** What a folder's listing is kept under: its repository and its own tree. */
const listingKey = (repoId: string, tree: string) => `${repoId}\0${tree}`;

/**
 * Reads folders as they come to be wanted, one request a folder. `load` takes the trees that
 * show now and are not listed yet (a commit for its top folder, a folder's own tree for the
 * others): those are asked for, and one that is no longer among them (closed, or of another
 * commit) is no longer read. `version` changes when a folder was read; `errors` has, by
 * {@link listingKey}, why one could not be, until `retry` forgets it.
 */
function useListings(repoId: string): {
  readonly version: number;
  readonly errors: ReadonlyMap<string, string>;
  readonly load: (trees: readonly string[]) => void;
  readonly retry: (tree: string) => void;
} {
  const { rpc } = useHost();
  const [version, setVersion] = useState(0);
  const [errors, setErrors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const reading = useRef(new Map<string, AbortController>());
  const load = useCallback(
    (trees: readonly string[]) => {
      const wanted = new Set(trees.map((tree) => listingKey(repoId, tree)));
      for (const [key, controller] of reading.current) {
        if (wanted.has(key)) continue;
        controller.abort();
        reading.current.delete(key);
      }
      for (const tree of trees) {
        const key = listingKey(repoId, tree);
        if (listings.has(key) || reading.current.has(key)) continue;
        const controller = new AbortController();
        reading.current.set(key, controller);
        rpc.call('tree.list', { repoId, tree }, { signal: controller.signal }).then(
          (entries) => {
            remember(key, entries);
            if (reading.current.get(key) === controller) reading.current.delete(key);
            setVersion((count) => count + 1);
          },
          (error: unknown) => {
            if (controller.signal.aborted) return;
            reading.current.delete(key);
            setErrors((current) => new Map(current).set(key, errorText(error)));
          },
        );
      }
    },
    [rpc, repoId],
  );
  useEffect(() => {
    const requests = reading.current;
    return () => {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
    };
  }, []);
  const retry = useCallback(
    (tree: string) =>
      setErrors((current) => {
        const next = new Map(current);
        next.delete(listingKey(repoId, tree));
        return next;
      }),
    [repoId],
  );
  return { version, errors, load, retry };
}

/** One row: a folder, a file (or symbolic link, or submodule), or a line about a folder's listing. */
type Row =
  | {
      readonly kind: 'folder';
      readonly key: string;
      readonly path: string;
      readonly name: string;
      readonly depth: number;
      readonly open: boolean;
      /** The commit changed something in it. */
      readonly changed: boolean;
    }
  | {
      readonly kind: 'file';
      readonly key: string;
      readonly path: string;
      readonly name: string;
      /** The folder it is in, shown beside its name in a flat list. */
      readonly dir?: string;
      /** What the filter matched in its path. */
      readonly marks?: readonly Span[];
      readonly depth: number;
      readonly entry: TreeEntry;
      /** What the commit did to it, if anything. */
      readonly change?: ChangedFile;
    }
  | {
      readonly kind: 'note';
      readonly key: string;
      readonly depth: number;
      readonly text: string;
      /** A folder that could not be listed: its tree, to try again. */
      readonly failed?: string;
    };

type FileRow = Extract<Row, { kind: 'file' }>;

const STATUS: Record<FileStatus, { label: string; className: string; title: string }> = {
  A: { label: 'A', className: fileStyles.added!, title: 'added by this commit' },
  M: { label: 'M', className: fileStyles.modified!, title: 'modified by this commit' },
  D: { label: 'D', className: fileStyles.deleted!, title: 'deleted by this commit' },
  R: { label: 'R', className: fileStyles.renamed!, title: 'renamed by this commit' },
  C: { label: 'C', className: fileStyles.renamed!, title: 'copied by this commit' },
  T: { label: 'T', className: fileStyles.modified!, title: 'of another type since this commit' },
  U: { label: '!', className: fileStyles.conflict!, title: 'in conflict' },
  X: { label: '?', className: fileStyles.modified!, title: 'changed by this commit' },
};

const ENTRY_ICONS: Record<TreeEntry['kind'], string> = {
  file: 'file',
  folder: 'folder',
  symlink: 'file-symlink-file',
  submodule: 'file-submodule',
};

/** Every row is this tall (`.row` of the file lists). */
const ROW_HEIGHT = 24;
const LIST_PADDING = 2;
/** Lists up to this long render every row; longer ones only those near the view. */
const RENDER_ALL = 120;
const OVERSCAN = 720;
/** How long (ms) the filter rests before the tree is searched. */
const SEARCH_DELAY_MS = 200;

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

export interface TreeBrowserProps {
  readonly repoId: string;
  /** The commit whose files show. */
  readonly sha: string;
  /** The parent its changes are against (to open a changed file's changes). */
  readonly base: string | undefined;
  /** The files the commit changed: they are marked, and so are the folders they are in. */
  readonly changed: readonly ChangedFile[];
  /** What the filter box holds: with something in it, the files that match show, flat. */
  readonly query: string;
  readonly model: LogModel;
  /** The log of several repositories: nothing offered changes the repository (see FileMenuScope). */
  readonly scope?: FileMenuScope;
}

/**
 * Every file of a commit, as a folder tree read one folder at a time as folders are opened, or
 * (with a filter) as the files whose name matches, found in one pass over the tree. A file opens
 * as of the commit; its menu compares, restores and shows history. Files the commit changed
 * carry their status, and the folders that hold them a dot. Keys are those of the changed
 * files' tree: ↑ ↓ Home End and the Page keys move, → opens a folder and steps in, ← closes it
 * and steps out.
 */
export function TreeBrowser({ repoId, sha, base, changed, query, model, scope }: TreeBrowserProps) {
  const host = useHost();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const needle = query.trim();
  const loader = useListings(repoId);

  const changedByPath = useMemo(() => new Map(changed.map((file) => [file.path, file])), [changed]);
  const changedFolders = useMemo(() => {
    const folders = new Set<string>();
    for (const file of changed) {
      for (const path of file.oldPath ? [file.path, file.oldPath] : [file.path])
        for (let slash = path.lastIndexOf('/'); slash > 0; slash = path.lastIndexOf('/', slash - 1))
          folders.add(path.slice(0, slash));
    }
    return folders;
  }, [changed]);

  // The filter: the files that match, anywhere in the tree, as a flat list. What was found
  // before stays while the next search runs.
  const search = useQuery(needle ? `${repoId}\0${sha}\0${needle}` : undefined, async (signal) => {
    await delay(SEARCH_DELAY_MS, signal);
    const result = await host.rpc.call('tree.find', { repoId, commit: sha, query: needle }, { signal });
    return { sha, needle, ...result };
  });
  const found = needle && search.data?.sha === sha ? search.data : undefined;

  const { rows, wanted } = useMemo(() => {
    const list: Row[] = [];
    const trees: string[] = [];
    if (needle) {
      // As it was searched for (see findInTree): in the name, or with a “/” in the whole path.
      const matched = wordMatcher([found?.needle ?? '']);
      const inPath = !!found?.needle.includes('/');
      for (const entry of found?.entries ?? []) {
        const slash = entry.path.lastIndexOf('/');
        list.push({
          kind: 'file',
          key: `f${entry.path}`,
          path: entry.path,
          name: entry.path.slice(slash + 1),
          dir: slash < 0 ? '' : entry.path.slice(0, slash),
          marks: inPath
            ? matched(entry.path)
            : matched(entry.path.slice(slash + 1)).map(([a, b]) => [a + slash + 1, b + slash + 1]),
          depth: 0,
          entry,
          change: changedByPath.get(entry.path),
        });
      }
      return { rows: list, wanted: trees };
    }
    // The tree: the rows of the folders that are open, as far as they are listed.
    const walk = (tree: string, prefix: string, depth: number): void => {
      const entries = listings.get(listingKey(repoId, tree));
      if (!entries) {
        const error = loader.errors.get(listingKey(repoId, tree));
        if (error === undefined) trees.push(tree);
        list.push(
          error === undefined
            ? { kind: 'note', key: `n${prefix}`, depth, text: 'Loading…' }
            : {
                kind: 'note',
                key: `n${prefix}`,
                depth,
                text: `This folder could not be listed: ${error}`,
                failed: tree,
              },
        );
        return;
      }
      if (entries.length === 0 && depth === 0)
        list.push({ kind: 'note', key: 'n', depth, text: 'This commit has no files.' });
      for (const entry of entries) {
        const path = `${prefix}${entry.path}`;
        if (entry.kind === 'folder') {
          const open = expanded.has(path);
          list.push({
            kind: 'folder',
            key: `d${path}`,
            path,
            name: entry.path,
            depth,
            open,
            changed: changedFolders.has(path),
          });
          if (open) walk(entry.oid, `${path}/`, depth + 1);
        } else
          list.push({
            kind: 'file',
            key: `f${path}`,
            path,
            name: entry.path,
            depth,
            entry,
            change: changedByPath.get(path),
          });
      }
    };
    walk(sha, '', 0);
    return { rows: list, wanted: trees };
    // `loader.version`: a folder was read (or could not be) since.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoId, sha, needle, found, expanded, changedByPath, changedFolders, loader.version, loader.errors]);

  const { load } = loader;
  const wantedKey = wanted.join(' ');
  useEffect(() => {
    load(wantedKey ? wantedKey.split(' ') : []);
  }, [load, wantedKey]);

  const windowed = rows.length > RENDER_ALL;
  const listRef = useRef<HTMLDivElement>(null);
  const view = useViewWindow(listRef, windowed, LIST_PADDING);
  const indexOf = useMemo(() => new Map(rows.map((row, index) => [row.key, index])), [rows]);

  // The row with focus stays rendered wherever the view goes; arrows move it (rendering the next).
  const [focusKey, setFocusKey] = useState<string>();
  const pendingFocus = useRef<string | undefined>(undefined);
  const mainButton = (index: number) =>
    listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"] [data-main]`) ?? null;
  const focusRow = (index: number) => {
    const row = rows[index];
    if (!row) return;
    const button = mainButton(index);
    if (button) {
      button.focus({ preventScroll: true });
      button.scrollIntoView({ block: 'nearest' });
      return;
    }
    pendingFocus.current = row.key;
    setFocusKey(row.key);
  };
  useLayoutEffect(() => {
    const key = pendingFocus.current;
    const index = key === undefined ? undefined : indexOf.get(key);
    const button = index === undefined ? null : mainButton(index);
    if (key !== undefined && (index === undefined || button)) pendingFocus.current = undefined;
    if (!button) return;
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: 'nearest' });
  });

  const toggle = (path: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  /** A tree entry as the file menus and diffs take files: the commit's change of it, if any. */
  const asFile = (row: FileRow): ChangedFile =>
    row.change ?? { path: row.path, status: 'M', additions: 0, deletions: 0, binary: false };

  const open = (row: FileRow) => {
    // A submodule records a commit, not contents: it opens as its own repository, at that commit.
    if (row.entry.kind === 'submodule') {
      openFileDiff(host.rpc, repoId, { ...asFile(row), submodule: { to: row.entry.oid } }, base, sha);
      return;
    }
    host.rpc
      .call('file.open', { repoId, path: row.path, rev: sha })
      .catch((error: unknown) =>
        toast('Could not open the file', { kind: 'error', detail: errorText(error) }),
      );
  };

  const fileRowMenu = (row: FileRow, event: MouseEvent) => {
    const file = asFile(row);
    if (row.entry.kind === 'submodule') {
      // What a submodule among changes offers: its repository, its history here, its commit.
      const recorded = { from: row.entry.oid, to: row.entry.oid };
      fileMenu({ ...file, submodule: recorded }, pointOf(event), () => open(row));
      return;
    }
    const links = fileLinkEntries({ rpc: host.rpc, repoId, model }, file, sha, base);
    // What a changed file's menu has, where it makes sense for a file as of the commit.
    const kept = new Set(['open-file', 'open-at', 'compare-worktree', 'restore', 'changes-elsewhere']);
    const [openFile, openAt, compare, ...rest] = commitFileEntries(
      repoId,
      { ...file, status: 'M' },
      sha,
      base,
      scope,
    ).filter((entry) => entry.kind === 'separator' || ('id' in entry && kept.has(entry.id)));
    openMenu(pointOf(event), [
      // The row opens the file as of the commit: that comes first, then the file as it is now.
      openAt!,
      openFile!,
      compare!,
      ...(row.change
        ? ([
            {
              id: 'open-changes',
              label: 'Open its changes in this commit',
              icon: 'diff',
              onSelect: () => openFileDiff(host.rpc, repoId, row.change!, base, sha),
            },
          ] satisfies MenuEntry[])
        : []),
      {
        id: 'history',
        label: 'History of this file',
        icon: 'history',
        hint: `git log ${shortSha(sha)} -- ${row.path}`,
        onSelect: () =>
          scope ? scope.openHistory(row.path, { sha }) : openFileHistoryTab(row.path, { sha }),
      },
      ...(links ? [links.open] : []),
      ...rest,
      { kind: 'separator' },
      {
        id: 'copy-path',
        label: 'Copy path',
        icon: 'copy',
        onSelect: () => void copyWithToast(row.path, 'path'),
      },
      ...(links ? [links.copy] : []),
    ]);
  };

  const folderMenu = (path: string, event: MouseEvent) =>
    openMenu(pointOf(event), [
      {
        id: 'history',
        label: 'History of this folder',
        icon: 'history',
        hint: `git log ${shortSha(sha)} -- ${path}`,
        onSelect: () => (scope ? scope.openHistory(path, { sha }) : openFileHistoryTab(path, { sha })),
      },
      { id: 'copy-path', label: 'Copy path', icon: 'copy', onSelect: () => void copyWithToast(path, 'path') },
    ]);

  /** The row before `index` that holds it: its folder. */
  const parentOf = (index: number): number | undefined => {
    const depth = rows[index]!.depth;
    for (let at = index - 1; at >= 0 && depth > 0; at--)
      if (rows[at]!.kind === 'folder' && rows[at]!.depth === depth - 1) return at;
    return undefined;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (!target.hasAttribute('data-main') || event.altKey || event.ctrlKey || event.metaKey) return;
    const index = Number(target.closest<HTMLElement>('[data-index]')?.dataset.index);
    const row = rows[index];
    if (!row) return;
    const page = Math.max(
      1,
      Math.floor(
        (listRef.current ? (scrollParent(listRef.current)?.clientHeight ?? 480) : 480) / ROW_HEIGHT,
      ) - 1,
    );
    let next: number | undefined;
    switch (event.key) {
      case 'ArrowDown':
        next = index + 1;
        break;
      case 'ArrowUp':
        next = index - 1;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = rows.length - 1;
        break;
      case 'PageDown':
        next = index + page;
        break;
      case 'PageUp':
        next = index - page;
        break;
      case 'ArrowRight':
      case 'ArrowLeft': {
        // As in a tree: → opens (then steps in), ← closes (then steps out to the folder).
        const opening = event.key === 'ArrowRight';
        if (row.kind === 'folder' && row.open !== opening) {
          event.preventDefault();
          toggle(row.path);
          return;
        }
        // Into a folder once it is listed (while it is read, there is nothing to step to).
        next = opening
          ? row.kind === 'folder' &&
            rows[index + 1]?.depth === row.depth + 1 &&
            rows[index + 1]?.kind !== 'note'
            ? index + 1
            : undefined
          : parentOf(index);
        break;
      }
      default:
        return;
    }
    if (next === undefined) return;
    event.preventDefault();
    // A line about a folder (it is being read) is no row to stop at: on to the next one.
    const step = next >= index ? 1 : -1;
    let clamped = Math.max(0, Math.min(rows.length - 1, next));
    while (rows[clamped]?.kind === 'note' && rows[clamped + step]) clamped += step;
    if (clamped !== index && rows[clamped]?.kind !== 'note') focusRow(clamped);
  };

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const key = (event.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
    if (key !== undefined) setFocusKey(key);
  };
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusKey(undefined);
  };

  if (needle && !found)
    return (
      <div className={fileStyles.empty} role="status">
        {search.error ? `The files could not be searched: ${search.error}` : 'Looking for files…'}
      </div>
    );
  if (found && rows.length === 0)
    return (
      <div className={fileStyles.empty} role="status">
        {found.needle.includes('/')
          ? `No file of this commit has “${found.needle}” in its path.`
          : `No file of this commit has “${found.needle}” in its name.`}
      </div>
    );

  let shown: number[];
  if (!windowed) shown = rows.map((_, index) => index);
  else {
    const first = Math.max(0, Math.floor((view.top - OVERSCAN) / ROW_HEIGHT));
    const last = Math.min(rows.length - 1, Math.floor((view.bottom + OVERSCAN) / ROW_HEIGHT));
    shown = [];
    for (let index = first; index <= last; index++) shown.push(index);
    const focused = focusKey === undefined ? undefined : indexOf.get(focusKey);
    if (focused !== undefined && (focused < first || focused > last)) {
      shown.push(focused);
      shown.sort((a, b) => a - b);
    }
  }

  const items: ReactNode[] = [];
  /** The first row not yet accounted for: the rows from it up to the next one shown are skipped. */
  let after = 0;
  for (const index of shown) {
    const row = rows[index]!;
    const item = {
      role: 'listitem',
      'aria-posinset': index + 1,
      'aria-setsize': rows.length,
      'aria-level': found ? undefined : row.depth + 1,
      'data-index': index,
      'data-key': row.key,
      style: index > after ? { marginTop: (index - after) * ROW_HEIGHT } : undefined,
    } as const;
    after = index + 1;
    const indent = row.depth * 14;
    if (row.kind === 'note') {
      items.push(
        <div key={row.key} className={fileStyles.item} {...item}>
          <div className={styles.note} style={{ paddingLeft: treeIndent(indent, 28) }}>
            <span title={row.text}>{row.text}</span>
            {row.failed ? (
              <button type="button" className={styles.retry} onClick={() => loader.retry(row.failed!)}>
                Try again
              </button>
            ) : null}
          </div>
        </div>,
      );
    } else if (row.kind === 'folder') {
      items.push(
        <div key={row.key} className={fileStyles.item} {...item}>
          <button
            type="button"
            data-main
            className={[fileStyles.row, fileStyles.folder].join(' ')}
            style={{ paddingLeft: treeIndent(indent, 8) }}
            aria-expanded={row.open}
            title={pathLabel(row.changed ? `${row.path} · this commit changed files in it` : row.path)}
            onClick={() => toggle(row.path)}
            onContextMenu={(event) => {
              event.preventDefault();
              folderMenu(row.path, event);
            }}
          >
            <Icon name={row.open ? 'chevron-down' : 'chevron-right'} />
            <Icon name={row.open ? 'folder-opened' : 'folder'} className={fileStyles.folderIcon} />
            <span className={fileStyles.name}>{inlinePath(row.name)}</span>
            <span className={fileStyles.flex} />
            {row.changed ? (
              <span className={styles.changedInside}>
                <span className={styles.visuallyHidden}>this commit changed files in it</span>
              </span>
            ) : null}
          </button>
        </div>,
      );
    } else {
      const { entry, change } = row;
      const status = change ? (STATUS[change.status] ?? STATUS.X) : undefined;
      const what =
        entry.kind === 'symlink'
          ? 'symbolic link'
          : entry.kind === 'submodule'
            ? `submodule at ${shortSha(entry.oid)}`
            : entry.executable
              ? 'executable'
              : '';
      items.push(
        <div key={row.key} className={fileStyles.item} {...item}>
          <button
            type="button"
            data-main
            className={fileStyles.row}
            // In the tree, under its folder's name: past the chevron.
            style={{ paddingLeft: treeIndent(indent, found ? 8 : 28) }}
            title={[pathLabel(row.path), what, status?.title].filter(Boolean).join(' · ')}
            onClick={() => open(row)}
            onContextMenu={(event) => {
              event.preventDefault();
              fileRowMenu(row, event);
            }}
          >
            <Icon name={ENTRY_ICONS[entry.kind]} className={fileStyles.folderIcon} />
            <span className={fileStyles.name}>
              <MarkedLine
                text={row.name}
                marks={row.marks && within(row.marks, row.path.length - row.name.length, row.path.length)}
              >
                {inlinePath}
              </MarkedLine>
            </span>
            {row.dir ? (
              <span className={fileStyles.dir}>
                <Marked text={row.dir} marks={row.marks}>
                  {inlinePath}
                </Marked>
              </span>
            ) : (
              <span className={fileStyles.flex} />
            )}
            {entry.kind === 'symlink' ? <span className={styles.what}>link</span> : null}
            {entry.kind === 'submodule' ? (
              <span className={fileStyles.submodule}>{shortSha(entry.oid)}</span>
            ) : null}
            {status ? (
              <span className={[fileStyles.status, status.className].join(' ')}>{status.label}</span>
            ) : null}
          </button>
        </div>,
      );
    }
  }
  const rest = (rows.length - after) * ROW_HEIGHT;
  return (
    <>
      <div
        ref={listRef}
        className={fileStyles.list}
        role="list"
        aria-label={found ? `Files of this commit that match “${found.needle}”` : 'All files of this commit'}
        aria-busy={(needle !== '' && search.loading) || undefined}
        style={rest > 0 ? { paddingBottom: LIST_PADDING + rest } : undefined}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {items}
      </div>
      {found?.truncated ? (
        <div className={styles.more} role="status">
          The first {found.entries.length.toLocaleString()} files that match. More of the name narrows them
          down.
        </div>
      ) : null}
    </>
  );
}
