/**
 * Ways into the history editor from the graph: context menus on commits and selections, and
 * dropping a commit onto another. Each opens the editor already arranged, so the result and the
 * exact commands are visible before anything runs.
 */
import { foldInto, squashSelection, type RewriteEntry } from '../../../shared/rewrite';
import type { MenuEntry } from '../../components/Menu';
import { shortSha } from '../../graph/format';
import type { LogModel } from '../../graph/logModel';
import { runOperation } from '../../state/operations';
import { startRewrite } from '../../state/rewrite';
import { amendBlocker, EDIT_LIMIT, editReach } from '../log/reach';

/**
 * Commits that staged changes can be amended into: the current branch's history from HEAD down to
 * the first merge commit (exclusive) or the root. Map of sha → distance from HEAD.
 */
export function amendableHistory(model: LogModel): Map<string, number> {
  const source = model.source ?? model;
  const chain = new Map<string, number>();
  const head = source.refs.head.sha;
  if (!head) return chain;
  let row = source.rowOf(head);
  while (row >= 0 && chain.size < EDIT_LIMIT) {
    const topology = source.topology;
    if (topology.parentCount(row) > 1) break;
    chain.set(source.sha(row), chain.size);
    if (topology.parentCount(row) === 0) break;
    row = topology.parentRow(row, 0);
  }
  return chain;
}

/** The (first) parent of a commit, or null for a root commit. */
function parentOf(model: LogModel, sha: string): string | null {
  const source = model.source ?? model;
  const meta = source.metaOf(sha);
  if (meta) return meta.parents[0] ?? null;
  const row = source.rowOf(sha);
  if (row < 0 || source.topology.parentCount(row) === 0) return null;
  const parentRow = source.topology.parentRow(row, 0);
  return parentRow >= 0 ? source.sha(parentRow) : null;
}

/**
 * How an edit starting after `base` can widen: the base `count` commits further back on the
 * branch's own line, and how many commits that adds. It stops at the very first commit and before
 * a merge: a merge comes in on its own (`merge`), as the edit then lays it out in a straight
 * line. Undefined when there is nothing older.
 */
export function olderBase(
  model: LogModel,
  base: string | null,
  count: number,
): { readonly base: string | null; readonly added: number; readonly merge?: true } | undefined {
  const { source = model } = model;
  let next = base;
  let added = 0;
  while (added < count && next !== null) {
    const row = source.rowOf(next);
    if (row < 0) break;
    if (source.topology.parentCount(row) > 1) {
      if (added > 0) break;
      return { base: parentOf(model, next), added: 1, merge: true };
    }
    next = parentOf(model, next);
    added++;
  }
  return added > 0 ? { base: next, added } : undefined;
}

/** What an edit does to the merges it goes past, as a note on it (none: undefined). */
function flattening(merges: number): string | undefined {
  if (merges === 0) return undefined;
  return merges === 1
    ? 'Flattens the merge after it into a straight line'
    : `Flattens the ${merges.toLocaleString()} merges after it into a straight line`;
}

const withAction = (sha: string, action: RewriteEntry['action']) => (entries: RewriteEntry[]) =>
  entries.map((entry) => (entry.sha === sha ? { sha, action } : entry));

/** Menu entries for one commit of the current branch (empty when it cannot be edited). */
export function commitRewriteEntries(model: LogModel, sha: string): MenuEntry[] {
  const reach = editReach(model, sha);
  if (!reach) return [];
  const { base } = reach;
  const flattens = flattening(reach.merges);
  const parent = parentOf(model, sha);
  // Folding into the parent needs that one in the edit too.
  const parentReach = parent !== null ? editReach(model, parent) : undefined;
  const noParent =
    parent === null
      ? 'The first commit has no parent'
      : parentReach
        ? undefined
        : model.rowOf(parent) >= 0 && (model.metaOf(parent)?.parents.length ?? 0) > 1
          ? `Its parent ${shortSha(parent)} is a merge: a commit folds into a commit`
          : `Its parent ${shortSha(parent)} is further back than history edits reach here`;
  const foldFlattens = parentReach ? flattening(parentReach.merges) : undefined;
  const branch = model.refs.head.branch ?? 'HEAD';
  const staged = model.workingTree?.staged ?? 0;
  const notAmendable = staged > 0 ? amendBlocker(model, sha, amendableHistory(model)) : undefined;
  return [
    ...(staged > 0
      ? ([
          {
            id: 'amend-into',
            label: 'Amend with the staged changes…',
            icon: 'diff-added',
            hint:
              sha === model.refs.head.sha
                ? 'git commit --amend --no-edit'
                : 'Fold only the staged changes into this commit',
            disabled: !!notAmendable,
            reason: notAmendable,
            onSelect: () => void runOperation({ kind: 'amendInto', commit: sha }, { review: true }),
          },
        ] satisfies MenuEntry[])
      : []),
    {
      id: 'reword',
      label: 'Reword…',
      icon: 'edit',
      shortcut: 'F2',
      hint: flattens ?? 'new message, same changes',
      onSelect: () =>
        void startRewrite({
          base,
          arrange: withAction(sha, 'reword'),
          select: [sha],
          editMessage: sha,
        }),
    },
    { kind: 'separator' },
    {
      id: 'rewrite-here',
      label: `Edit ${branch} from here…`,
      icon: 'list-ordered',
      hint: flattens ?? `git rebase -i ${base ? shortSha(base) : '--root'}`,
      onSelect: () => void startRewrite({ base, select: [sha] }),
    },
    {
      id: 'squash-parent',
      label: 'Squash into parent…',
      icon: 'fold-down',
      hint: foldFlattens ?? 'one commit, both messages',
      disabled: !!noParent,
      reason: noParent,
      onSelect: () =>
        void startRewrite({
          base: parentReach!.base,
          // Laid out in a straight line, its parent need not be the commit right below it.
          arrange: (entries) => foldInto(entries, sha, parent!, 'squash'),
          select: [sha],
          editMessage: parent!,
        }),
    },
    {
      id: 'fixup-parent',
      label: 'Fixup into parent…',
      icon: 'combine',
      hint: foldFlattens ?? 'one commit, parent’s message',
      disabled: !!noParent,
      reason: noParent,
      onSelect: () =>
        void startRewrite({
          base: parentReach!.base,
          arrange: (entries) => foldInto(entries, sha, parent!, 'fixup'),
          select: [sha],
        }),
    },
    {
      id: 'edit-stop',
      label: 'Stop here to amend…',
      icon: 'debug-pause',
      hint: flattens ?? 'git rebase -i (edit)',
      onSelect: () => void startRewrite({ base, arrange: withAction(sha, 'edit'), select: [sha] }),
    },
    {
      id: 'split',
      label: 'Split commit…',
      icon: 'split-vertical',
      // Its changes go back to the working tree on top of its parent: the first commit has none.
      hint: flattens ?? 'commit its changes in parts',
      disabled: parent === null,
      reason: 'The first commit has nothing before it to split from',
      onSelect: () => void startRewrite({ base, arrange: withAction(sha, 'split'), select: [sha] }),
    },
    { kind: 'separator' },
    {
      id: 'drop',
      label: 'Drop commit…',
      icon: 'trash',
      danger: true,
      hint: flattens ?? 'leave it out of the history',
      onSelect: () => void startRewrite({ base, arrange: withAction(sha, 'drop'), select: [sha] }),
    },
  ];
}

/** Menu entries for several selected commits of the current branch. */
export function selectionRewriteEntries(model: LogModel, shas: readonly string[]): MenuEntry[] {
  if (shas.length < 2) return [];
  const reach = editReach(model, shas);
  if (!reach) return [];
  const { base } = reach;
  const commits = [...shas];
  const flattens = flattening(reach.merges)?.replace('after it', 'after them');
  // The oldest is the lowest row. Merges laid out in a straight line can put another one first:
  // the editor then shows which.
  const { source = model } = model;
  const oldest = commits.reduce((a, b) => (source.rowOf(a) > source.rowOf(b) ? a : b));
  const selected = new Set(commits);
  const n = commits.length;
  return [
    {
      id: 'squash-selection',
      label: `Squash ${n} commits…`,
      icon: 'fold-down',
      hint: flattens ?? 'into the oldest, messages combined',
      onSelect: () =>
        void startRewrite({
          base,
          arrange: (entries) => squashSelection(entries, selected, 'squash'),
          select: commits,
          editMessage: oldest,
        }),
    },
    {
      id: 'fixup-selection',
      label: `Fixup ${n - 1} into the oldest…`,
      icon: 'combine',
      hint: flattens ?? `keeps ${shortSha(oldest)}’s message`,
      onSelect: () =>
        void startRewrite({
          base,
          arrange: (entries) => squashSelection(entries, selected, 'fixup'),
          select: commits,
        }),
    },
    {
      id: 'rewrite-selection',
      label: 'Edit history from the oldest…',
      icon: 'git-pull-request-draft',
      hint: flattens ?? `git rebase -i ${base ? shortSha(base) : '--root'}`,
      onSelect: () => void startRewrite({ base, select: commits }),
    },
    { kind: 'separator' },
    {
      id: 'drop-selection',
      label: `Drop ${n} commits…`,
      icon: 'trash',
      danger: true,
      hint: flattens,
      onSelect: () =>
        void startRewrite({
          base,
          arrange: (entries) =>
            entries.map((entry) => (selected.has(entry.sha) ? { ...entry, action: 'drop' } : entry)),
          select: commits,
        }),
    },
  ];
}

/** Menu entries for a commit dropped onto another commit of the current branch. */
export function dropRewriteEntries(model: LogModel, dragged: string, target: string): MenuEntry[] {
  const reach = dragged === target ? undefined : editReach(model, [dragged, target]);
  if (!reach) return [];
  const { base } = reach;
  const flattens = flattening(reach.merges)?.replace('after it', 'after them');
  const label = shortSha(target);
  return [
    { kind: 'separator' },
    {
      id: 'squash-into',
      label: `Squash into ${label}…`,
      icon: 'fold-down',
      hint: flattens ?? 'one commit, both messages',
      onSelect: () =>
        void startRewrite({
          base,
          arrange: (entries) => foldInto(entries, dragged, target, 'squash'),
          select: [dragged],
          editMessage: target,
        }),
    },
    {
      id: 'fixup-into',
      label: `Fixup into ${label}…`,
      icon: 'combine',
      hint: flattens ?? `keeps ${label}’s message`,
      onSelect: () =>
        void startRewrite({
          base,
          arrange: (entries) => foldInto(entries, dragged, target, 'fixup'),
          select: [dragged],
        }),
    },
  ];
}
