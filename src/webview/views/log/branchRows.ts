import type { RefInfo, StashEntry } from '../../../shared/models';
import { within, wordMatcher, type MarkedText, type Span } from '../../../shared/searchMatch';
import { stashRef, stashTitle } from '../stash/stashText';
import { matchingRefs, wordsOf } from './refFilter';

/** The rows of the branches pane, and the branches they stand for. */

/** Refs listed per section before "N more" (a filter finds the rest). */
const SECTION_LIMIT = 300;
/** The section of the stash list, after the refs' sections. */
export const STASHES = 'stashes';
/** In the ID of a branch's row over the folders, where it has one in its folder too. */
const FIRST = ':first:';

interface TreeNode {
  readonly name: string;
  readonly path: string;
  readonly children: Map<string, TreeNode>;
  ref?: RefInfo;
}

export type Row =
  | {
      readonly type: 'section';
      readonly id: string;
      readonly label: string;
      readonly icon: string;
      readonly count: number;
      readonly expanded: boolean;
      readonly remote?: string;
      /** What the filter matched in it: a remote's name, which its branches are found by too. */
      readonly marks?: readonly Span[];
    }
  | {
      readonly type: 'folder';
      readonly id: string;
      /** Its name, with those of the folders above it that hold nothing else ("dependabot/npm"). */
      readonly label: string;
      readonly depth: number;
      /** What its branches' names start with ("feature/wind/"), without the remote. */
      readonly path: string;
      /** The remote whose branches they are. */
      readonly remote?: string;
      /** Every ref in it, in folders below it too. */
      readonly refs: readonly RefInfo[];
      readonly expanded: boolean;
    }
  | {
      readonly type: 'ref';
      readonly id: string;
      readonly ref: RefInfo;
      /** Its name in its folder, with those of the folders that hold nothing else. */
      readonly label: string;
      /** What the filter matched in the label. */
      readonly marks?: readonly Span[];
      readonly depth: number;
      /** Listed first, and once more in its folder. */
      readonly again?: boolean;
    }
  /** A stash: on the stash list, not a ref (no view shows or hides it). */
  | {
      readonly type: 'stash';
      readonly id: string;
      readonly stash: StashEntry;
      readonly found?: FoundStash;
      readonly depth: number;
    }
  | {
      readonly type: 'more';
      readonly id: string;
      readonly count: number;
      readonly depth: number;
      /** How many there are in all, where the Branches view can show them. */
      readonly all?: number;
      /** They are local branches. */
      readonly here?: boolean;
    }
  /** A remote without remote branches here: never fetched. */
  | { readonly type: 'unfetched'; readonly id: string; readonly remote: string; readonly depth: number }
  /** Adds a remote; it follows the remotes' sections. */
  | { readonly type: 'addRemote'; readonly id: string; readonly depth: number };

const ADD_REMOTE_ROW: Row = { type: 'addRemote', id: 'add-remote', depth: 0 };

export interface Section {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly refs: readonly RefInfo[];
  /** Name shown for a ref: without the remote prefix in a remote's section. */
  readonly labelOf: (ref: RefInfo) => string;
  /** Those listed before all others. One in a folder is there as well: folders stay complete. */
  readonly first?: readonly RefInfo[];
  /** Folders by "/" (branches); flat lists otherwise. */
  readonly folders: boolean;
  readonly remote?: string;
}

function buildTree(refs: readonly RefInfo[], labelOf: (ref: RefInfo) => string): TreeNode {
  const root: TreeNode = { name: '', path: '', children: new Map() };
  for (const ref of refs) {
    const parts = labelOf(ref).split('/');
    let node = root;
    parts.forEach((part, index) => {
      const path = parts.slice(0, index + 1).join('/');
      let child = node.children.get(part);
      if (!child) node.children.set(part, (child = { name: part, path, children: new Map() }));
      node = child;
    });
    node.ref = ref;
  }
  return root;
}

/**
 * What a folder leads to without branching: the one branch in it, or the folder below it that
 * holds more than one thing. Else itself.
 */
function endOf(node: TreeNode): TreeNode {
  const [only] = node.children.values();
  if (!only || node.children.size > 1 || (only.ref && only.children.size > 0)) return node;
  return endOf(only);
}

/** The refs in a folder and in those below it (not one called as the folder itself). */
function refsIn(node: TreeNode, refs: RefInfo[] = []): RefInfo[] {
  for (const child of node.children.values()) {
    if (child.ref) refs.push(child.ref);
    refsIn(child, refs);
  }
  return refs;
}

/** A stash the filter found, as its row shows it: with what matched, wherever that is. */
export interface FoundStash {
  /** Its title, or its whole message where only that matches. */
  readonly title: MarkedText;
  /** In the branch it was made on. */
  readonly branch: readonly Span[];
  /** Its name ("stash@{2}"), where nothing but that matches. */
  readonly ref?: MarkedText;
}

/**
 * Whether a stash matches the filter: by its message, the branch it was made on, or its name, each
 * word by any of them.
 */
function findStash(
  stash: StashEntry,
  words: readonly string[],
  matched: (text: string) => readonly Span[],
): FoundStash | undefined {
  const has = (...texts: string[]) => {
    const lower = texts.map((text) => text.toLowerCase());
    return words.every((word) => lower.some((text) => text.includes(word)));
  };
  const marked = (text: string): MarkedText => ({ text, marks: matched(text) });
  const title = stashTitle(stash);
  const ref = stashRef(stash);
  const madeOn = stash.branch ?? '';
  const branch = matched(madeOn);
  if (has(title, madeOn)) return { title: marked(title), branch };
  if (has(stash.message, madeOn)) return { title: marked(stash.message), branch };
  return has(ref, stash.message, madeOn) ? { title: marked(title), branch, ref: marked(ref) } : undefined;
}

/** What the filter matched in a remote's own name, for the heading over the branches found by it. */
function marksInRemote(
  remote: string,
  refs: readonly RefInfo[],
  matched: (text: string) => readonly Span[],
): readonly Span[] {
  for (const ref of refs) {
    if (!ref.short.startsWith(`${remote}/`)) continue;
    const marks = within(matched(ref.short), 0, remote.length);
    if (marks.length > 0) return marks;
  }
  return [];
}

/** The rows on screen: expanded sections and folders, or flat matches while filtering. */
export function visibleRows(
  sections: readonly Section[],
  collapsed: ReadonlySet<string>,
  filter: string,
  stashes: readonly StashEntry[],
): Row[] {
  const rows: Row[] = [];
  const words = wordsOf(filter);
  const filtering = words.length > 0;
  const matched = wordMatcher(words);
  // "Add remote…" comes after the remotes, before the tags (not while filtering).
  let addRemotePlaced = filtering;
  for (const section of sections) {
    if (!addRemotePlaced && section.id === 'tags') {
      rows.push(ADD_REMOTE_ROW);
      addRemotePlaced = true;
    }
    const refs = filtering ? matchingRefs(section.refs, words, section.labelOf) : section.refs;
    if (filtering && refs.length === 0) continue;
    const expanded = filtering || !collapsed.has(section.id);
    rows.push({
      type: 'section',
      id: section.id,
      label: section.label,
      icon: section.icon,
      count: refs.length,
      expanded,
      remote: section.remote,
      ...(filtering && section.remote ? { marks: marksInRemote(section.remote, refs, matched) } : {}),
    });
    if (!expanded) continue;
    if (section.remote !== undefined && refs.length === 0) {
      rows.push({ type: 'unfetched', id: `${section.id}:unfetched`, remote: section.remote, depth: 1 });
      continue;
    }
    const shown = new Set<RefInfo>();
    const push = (row: Row) => {
      if (row.type === 'ref') shown.add(row.ref);
      rows.push(row);
    };
    if (!section.folders || filtering) {
      for (const ref of refs.slice(0, SECTION_LIMIT)) {
        const label = section.labelOf(ref);
        // The filter looks in the whole name: a part of what it matched can be the remote's.
        const marks = filtering
          ? within(matched(ref.short), ref.short.length - label.length, ref.short.length)
          : undefined;
        push({ type: 'ref', id: `${section.id}:${ref.name}`, ref, label, marks, depth: 1 });
      }
    } else {
      const walk = (node: TreeNode, depth: number) => {
        // Folders first, then refs; each alphabetically.
        const children = [...node.children.values()].sort(
          (a, b) => Number(!a.children.size) - Number(!b.children.size) || a.name.localeCompare(b.name),
        );
        for (const child of children) {
          if (shown.size >= SECTION_LIMIT) return;
          const branch = (ref: RefInfo, label: string) =>
            push({ type: 'ref', id: `${section.id}:${ref.name}`, ref, label, depth });
          if (child.ref) branch(child.ref, child.name);
          if (child.children.size === 0) continue;
          // One row for a folder and what it leads to: "docs/onboarding".
          const end = endOf(child);
          const label = end.path.slice(child.path.length - child.name.length);
          if (end.ref && end !== child) {
            branch(end.ref, label);
            continue;
          }
          const id = `${section.id}/${end.path}`;
          const open = !collapsed.has(id);
          push({
            type: 'folder',
            id,
            label,
            depth,
            path: `${end.path}/`,
            remote: section.remote,
            refs: refsIn(end),
            expanded: open,
          });
          if (open) walk(end, depth + 1);
        }
      };
      const first = section.first ?? [];
      const inFolder = (ref: RefInfo) => section.labelOf(ref).includes('/');
      for (const ref of first)
        push({
          type: 'ref',
          id: `${section.id}${inFolder(ref) ? FIRST : ':'}${ref.name}`,
          ref,
          label: section.labelOf(ref),
          depth: 1,
          again: inFolder(ref),
        });
      const others = refs.filter((ref) => !first.includes(ref) || inFolder(ref));
      walk(buildTree(others, section.labelOf), 1);
    }
    if (refs.length > shown.size && shown.size >= SECTION_LIMIT)
      rows.push({
        type: 'more',
        id: `${section.id}:more`,
        count: refs.length - shown.size,
        depth: 1,
        ...(section.id === 'local' || section.remote !== undefined
          ? { all: refs.length, here: section.id === 'local' }
          : {}),
      });
  }
  if (!addRemotePlaced) rows.push(ADD_REMOTE_ROW);
  // The stash list comes last, and only when it holds something.
  const listed: { readonly stash: StashEntry; readonly found?: FoundStash }[] = stashes.flatMap((stash) => {
    if (!filtering) return [{ stash }];
    const found = findStash(stash, words, matched);
    return found ? [{ stash, found }] : [];
  });
  if (listed.length > 0) {
    const expanded = filtering || !collapsed.has(STASHES);
    rows.push({
      type: 'section',
      id: STASHES,
      label: 'Stashes',
      icon: 'git-stash',
      count: listed.length,
      expanded,
    });
    if (expanded) {
      for (const { stash, found } of listed.slice(0, SECTION_LIMIT))
        rows.push({ type: 'stash', id: `${STASHES}:${stash.sha}`, stash, found, depth: 1 });
      if (listed.length > SECTION_LIMIT)
        rows.push({
          type: 'more',
          id: `${STASHES}:more`,
          count: listed.length - SECTION_LIMIT,
          depth: 1,
        });
    }
  }
  return rows;
}

/**
 * Where a row is (-1: nowhere). A branch that is no longer listed first is found where it is
 * otherwise.
 */
export function indexOfRow(rows: readonly Row[], id: string | undefined): number {
  const at = rows.findIndex((row) => row.id === id);
  return at < 0 && id?.includes(FIRST) ? indexOfRow(rows, id.replace(FIRST, ':')) : at;
}

/** The folder ("docs/") a local branch is alone in: they have one row. */
export function folderOfOne(ref: RefInfo, refs: readonly RefInfo[]): string | undefined {
  const folder = ref.short.slice(0, ref.short.lastIndexOf('/') + 1);
  if (ref.kind !== 'branch' || !folder) return undefined;
  const others = refs.some(
    (other) => other !== ref && other.kind === 'branch' && other.short.startsWith(folder),
  );
  return others ? undefined : folder;
}

/** The refs a row stands for: its own, or all in its folder. */
export function refsOf(row: Row): readonly RefInfo[] {
  return row.type === 'ref' ? [row.ref] : row.type === 'folder' ? row.refs : [];
}

/**
 * The refs (full names) from one row to another, whichever comes first. A folded folder counts
 * with all that is in it; an open one, with the rows below it. Without the first row any more (it
 * was folded away, or filtered out), those of the other alone.
 */
export function namesBetween(rows: readonly Row[], from: string | undefined, to: string): string[] {
  const end = indexOfRow(rows, to);
  const start = indexOfRow(rows, from);
  if (end < 0) return [];
  const between =
    start < 0 || start === end
      ? [rows[end]!]
      : rows
          .slice(Math.min(start, end), Math.max(start, end) + 1)
          .filter((row) => row.type === 'ref' || (row.type === 'folder' && !row.expanded));
  return [...new Set(between.flatMap((row) => refsOf(row).map((ref) => ref.name)))];
}
