import type { HeadInfo, RefInfo, ViewConfig } from '../../../shared/models';
import { openMenu, type MenuAnchor, type MenuEntry } from '../../components/Menu';
import { setFavorites } from '../../state/favorites';
import { fetchOnly, stopFetching } from '../../state/fetchChoice';
import { runOperation } from '../../state/operations';
import { openCompareTab, openRefsTab } from './logMenus';
import { copyWithToast } from './parts';
import { remoteOfName } from './upstreams';
import { refNames, refsShown, withRefs } from './viewRefs';

/*
 * What can be done with several branches or tags at once: those chosen in the branches pane, or
 * all in one of its folders. One branch has a menu of its own (showRefMenu).
 */

export interface RefsContext {
  readonly repoId: string;
  /** The view that shows them or not; none where the menu is of no view's branches. */
  readonly shown?: { readonly view: ViewConfig; readonly setView: (next: ViewConfig) => void };
  /** Every ref of the repository. */
  readonly all: readonly RefInfo[];
  readonly head: HeadInfo | undefined;
  readonly favorites: readonly string[];
  readonly remotes: readonly string[];
  /** Offers to fetch only them from their remote as well. */
  readonly fetchOnly?: boolean;
}

/** A folder of the branches pane, by what its branches' names start with ("feature/"). */
export interface RefFolder {
  readonly path: string;
  readonly remote?: string;
}

/** The keys that do the same where the menu opens. */
export interface RefsKeys {
  readonly hide?: string;
  readonly show?: string;
  readonly remove?: string;
}

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const branches = (n: number) => count(n, 'branch', 'branches');

/** "5 branches, 1 tag" */
function countOf(refs: readonly RefInfo[]): string {
  const tags = refs.filter((ref) => ref.kind === 'tag').length;
  return [refs.length > tags ? branches(refs.length - tags) : '', tags > 0 ? count(tags, 'tag') : '']
    .filter(Boolean)
    .join(', ');
}

/** The first few names, for a line of a menu. */
function someOf(names: readonly string[]): string {
  return names.length > 3 ? `${names.slice(0, 3).join(' ')} …` : names.join(' ');
}

type Item = Extract<MenuEntry, { onSelect: () => void }>;

/** Shows them all in the view, or hides them: whichever does something, or both. */
function shownEntries(
  { shown: of, all }: RefsContext,
  refs: readonly RefInfo[],
  keys: RefsKeys = {},
): Item[] {
  if (!of) return [];
  const { view, setView } = of;
  const { shown, left, fixed } = refsShown(view, refs);
  const both = shown.length > 0 && left.length > 0;
  const set = (some: readonly RefInfo[], show: boolean) => () => setView(withRefs(view, some, show, all));
  const entries: Item[] = [];
  if (shown.length > 0 || left.length === 0)
    entries.push({
      id: 'hide',
      label: both ? `Hide the ${shown.length.toLocaleString()} shown here` : 'Hide in this view',
      icon: 'eye-closed',
      shortcut: keys.hide,
      disabled: shown.length === 0,
      reason: fixed,
      onSelect: set(shown, false),
    });
  if (left.length > 0)
    entries.push({
      id: 'show',
      label: both ? `Show the ${left.length.toLocaleString()} hidden here` : 'Show in this view',
      icon: 'eye',
      shortcut: keys.show,
      onSelect: set(left, true),
    });
  return entries;
}

/**
 * Deleting them, always after a review: the local branches, those of each remote, and the tags,
 * each on its own (Undo brings back what was only here).
 */
export function deleteRefsEntries(refs: readonly RefInfo[], remotes: readonly string[]): Item[] {
  const local = refs.filter((ref) => ref.kind === 'branch');
  const tags = refs.filter((ref) => ref.kind === 'tag');
  const onRemotes = new Map<string, string[]>();
  for (const ref of refs) {
    if (ref.kind !== 'remote') continue;
    const remote = remoteOfName(ref.short, remotes) ?? ref.remote ?? 'the remote';
    onRemotes.set(remote, [...(onRemotes.get(remote) ?? []), ref.short]);
  }
  const entries: Item[] = [];
  if (local.length > 0) {
    const names = local.filter((ref) => !ref.isHead).map((ref) => ref.short);
    const kind = refs.length > local.length ? count(names.length, 'local branch', 'local branches') : '';
    entries.push({
      id: 'delete',
      label: `Delete ${kind || branches(names.length)}…`,
      icon: 'trash',
      hint: `git branch -d ${someOf(names)}`,
      danger: true,
      disabled: names.length === 0,
      reason: 'Check out another branch first',
      // With the branch checked out: the review says that it stays.
      onSelect: () =>
        void runOperation({ kind: 'deleteBranches', names: local.map((ref) => ref.short) }, { review: true }),
    });
  }
  for (const [remote, names] of onRemotes)
    entries.push({
      id: `delete-from-${remote}`,
      label: `Delete ${names.length.toLocaleString()} from ${remote}…`,
      icon: 'trash',
      hint: 'Review the remote branches before deleting them.',
      danger: true,
      onSelect: () => void runOperation({ kind: 'deleteRemoteBranches', names }, { review: true }),
    });
  if (tags.length > 0)
    entries.push({
      id: 'delete-tags',
      label: `Delete ${count(tags.length, 'local tag')}…`,
      icon: 'trash',
      hint: `git tag -d ${someOf(tags.map((ref) => ref.short))}`,
      danger: true,
      onSelect: () =>
        void runOperation({ kind: 'deleteTags', names: tags.map((ref) => ref.short) }, { review: true }),
    });
  return entries;
}

/** No longer fetching the remote branches among them, or (where asked for) no others. */
export function fetchEntries(
  { repoId, remotes, fetchOnly: only }: RefsContext,
  refs: readonly RefInfo[],
  folder?: RefFolder,
): Item[] {
  return remotes.flatMap((remote): Item[] => {
    const names = refs
      .filter((ref) => ref.kind === 'remote' && remoteOfName(ref.short, remotes) === remote)
      .map((ref) => ref.short.slice(remote.length + 1));
    if (names.length === 0) return [];
    // A folder goes by its pattern: branches made in it later are left out too.
    const pattern = folder?.remote === remote ? `${folder.path}*` : undefined;
    const many = names.length === 1 ? '' : ` ${names.length.toLocaleString()}`;
    return [
      {
        id: `stop-fetching-${remote}`,
        label: pattern ? `Stop fetching ${pattern}…` : `Stop fetching${many} from ${remote}…`,
        icon: 'circle-slash',
        hint: `This repository no longer keeps a copy. Nothing changes on ${remote}.`,
        onSelect: () => stopFetching(repoId, remote, pattern ? [pattern] : names),
      },
      ...(only
        ? [
            {
              id: `fetch-only-${remote}`,
              label: many ? `Fetch only these${many} from ${remote}…` : `Fetch only this one from ${remote}…`,
              icon: 'repo-fetch',
              hint: `The other branches of ${remote} leave this repository.`,
              onSelect: () => fetchOnly(repoId, remote, names),
            },
          ]
        : []),
    ];
  });
}

/** A new branch in a folder of local branches, by its path ("docs/"): the rest is typed. */
export function newBranchInEntry(path: string, head: HeadInfo | undefined): Item {
  return {
    id: 'new-branch',
    label: `New branch in ${path}…`,
    icon: 'git-branch-create',
    hint: `git switch -c ${path}<name>`,
    disabled: !head || head.unborn,
    reason: 'There is no commit to start it at yet',
    onSelect: () => void runOperation({ kind: 'createBranch', name: path, at: 'HEAD', checkout: true }),
  };
}

/**
 * What several refs, or a folder of them, can do. `deletable`: the refs deleting them is about,
 * when that is more (the remote branches the local ones stand for as well).
 */
export function refsEntries(
  context: RefsContext,
  refs: readonly RefInfo[],
  folder?: RefFolder,
  keys?: RefsKeys,
  deletable: readonly RefInfo[] = refs,
): MenuEntry[] {
  const { repoId, all, favorites, head } = context;
  const names = refNames(refs, all);
  const known = new Set(favorites);
  const favorite = refs.every((ref) => known.has(ref.name));
  const path = folder && (folder.remote ? `${folder.remote}/${folder.path}` : folder.path);
  // A folder is shown by its pattern: branches made in it later are in the view too.
  const pattern =
    folder && (folder.remote ? `refs/remotes/${folder.remote}/${folder.path}*` : `${folder.path}*`);
  const deletion = deleteRefsEntries(deletable, context.remotes);
  const entries: MenuEntry[] = [
    { kind: 'title', label: path ? `Folder ${path}, ${countOf(refs)}` : countOf(refs) },
    ...shownEntries(context, refs, keys),
    pattern
      ? {
          id: 'only',
          label: `Show only ${path}*`,
          icon: 'filter',
          hint: `git log --glob=${pattern.startsWith('refs/') ? pattern : `refs/heads/${pattern}`}`,
          onSelect: () => openRefsTab([pattern], `${path}*`),
        }
      : {
          id: 'only',
          label: `Show only these ${refs.length.toLocaleString()}`,
          icon: 'filter',
          hint: `git log ${someOf(names)}`,
          onSelect: () => openRefsTab(names),
        },
  ];
  if (!folder && refs.length === 2) {
    // What is checked out is what the other is compared with, as in a branch's own menu.
    const [a, b] = refs[1]!.isHead ? [names[1]!, names[0]!] : [names[0]!, names[1]!];
    entries.push({
      id: 'compare',
      label: 'Compare with each other',
      icon: 'git-compare',
      hint: `git diff ${a}...${b}`,
      onSelect: () => openCompareTab(a, b, 'three-dot'),
    });
  }
  entries.push(
    {
      id: 'favorite',
      label: favorite ? 'Remove from favorites' : 'Add to favorites',
      icon: favorite ? 'star-empty' : 'star-full',
      onSelect: () =>
        setFavorites(
          repoId,
          refs.map((ref) => ref.name),
          !favorite,
        ),
    },
    {
      id: 'copy',
      label: refs.length === 1 ? 'Copy name' : `Copy ${refs.length.toLocaleString()} names`,
      icon: 'copy',
      hint: 'One name a line',
      onSelect: () =>
        void copyWithToast(
          refs.map((ref) => ref.short).join('\n'),
          refs.length === 1 ? 'name' : `${refs.length.toLocaleString()} names`,
        ),
    },
  );
  if (folder && !folder.remote) entries.push({ kind: 'separator' }, newBranchInEntry(folder.path, head));
  const fetching = fetchEntries(context, deletable, folder);
  if (fetching.length > 0) entries.push({ kind: 'separator' }, ...fetching);
  if (deletion.length > 0)
    entries.push(
      { kind: 'separator' },
      ...(deletion.length === 1 && keys?.remove ? [{ ...deletion[0]!, shortcut: keys.remove }] : deletion),
    );
  return entries;
}

export function showRefsMenu(anchor: MenuAnchor, ...args: Parameters<typeof refsEntries>): void {
  openMenu(anchor, refsEntries(...args));
}
