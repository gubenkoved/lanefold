/*
 * The editor's actions (pick, reword, edit, split, squash, fixup, drop): names, keys, icons and
 * what they do, and the menu that sets them.
 */

import type { RewriteAction, RewriteCommit } from '../../../shared/rewrite';
import { errorText } from '../../bridge/errorText';
import { openMenu, type MenuAnchor } from '../../components/Menu';
import { NAMES } from '../../components/names';
import { toast } from '../../components/Toast';
import { shortSha } from '../../graph/format';
import { fetchCommitDetails } from '../../state/queries';
import { select, setAction, shownSha, startAfter, useRewrite } from '../../state/rewrite';
import { hostRpc } from '../../state/store';
import { openAllDiffs } from '../log/diffActions';
import { changesTitle } from './changes';

export const ACTIONS: Record<
  RewriteAction,
  { readonly label: string; readonly key: string; readonly icon: string; readonly hint: string }
> = {
  pick: { label: 'Pick', key: 'p', icon: 'check', hint: 'Keep the commit as it is' },
  reword: { label: 'Reword', key: 'r', icon: 'edit', hint: 'Keep its changes, give it a new message' },
  edit: { label: 'Edit', key: 'e', icon: 'debug-pause', hint: 'Stop after this commit so you can change it' },
  squash: {
    label: 'Squash',
    key: 's',
    icon: 'fold-down',
    hint: 'Fold into the commit below it, combining the messages',
  },
  fixup: {
    label: 'Fixup',
    key: 'f',
    icon: 'combine',
    hint: 'Fold into the commit below it, keeping that commit’s message',
  },
  drop: { label: 'Drop', key: 'd', icon: 'trash', hint: 'Leave the commit out' },
  // "i": the letter of "split" that is free here and in git's todo (where s, p, l and t are taken).
  split: {
    label: 'Split',
    key: 'i',
    icon: 'split-vertical',
    hint: 'Stop with its changes uncommitted, to commit them in parts',
  },
};

export const ACTION_ORDER: readonly RewriteAction[] = [
  'pick',
  'reword',
  'edit',
  'split',
  'squash',
  'fixup',
  'drop',
];

/**
 * Opens what a commit changed in the multi-file diff. For what a merge changed itself, that is from
 * the merge as git makes it to the merge as it is.
 */
export async function showChanges(repoId: string, commit: string, title: string): Promise<void> {
  const rpc = hostRpc();
  try {
    const details = await fetchCommitDetails(rpc, repoId, commit);
    if (details.files.length === 0) {
      toast('This commit changes no files');
      return;
    }
    openAllDiffs(rpc, repoId, title, details.files, details.diffBase, commit);
  } catch (error) {
    toast('Could not load the change', { kind: 'error', detail: errorText(error) });
  }
}

/** {@link showChanges} of a commit of the arrangement. */
export function openChanges(repoId: string, commit: RewriteCommit): void {
  void showChanges(repoId, commit.sha, changesTitle(commit));
}

/**
 * The menu of actions for a commit: for the whole selection when the commit is part of it,
 * otherwise for that commit alone (which becomes the selection).
 */
export function openActionMenu(anchor: MenuAnchor, sha: string): void {
  const session = useRewrite.getState().session;
  const entry = session?.entries.find((candidate) => candidate.sha === sha);
  if (!session || !entry) return;
  const targets = session.selection.includes(sha) ? session.selection : [sha];
  if (!session.selection.includes(sha)) select(sha);
  // A rebase can start later: after this commit, as it was in the history (not as arranged).
  const newest = session.range.commits.at(-1)?.sha === sha;
  const commit = session.range.commits.find((candidate) => candidate.sha === sha);
  openMenu(anchor, [
    ...(commit
      ? [
          {
            id: 'open',
            ...NAMES.openAllChanges,
            hint: commit.fromMerge
              ? 'What the merge changed itself'
              : `Everything ${shortSha(commit.sha)} changed, in the diff editor`,
            shortcut: 'O',
            onSelect: () => openChanges(session.repoId, commit),
          },
          { kind: 'separator' as const },
        ]
      : []),
    ...ACTION_ORDER.map((action) => ({
      id: action,
      label: ACTIONS[action].label,
      icon: ACTIONS[action].icon,
      hint: ACTIONS[action].hint,
      shortcut: ACTIONS[action].key.toUpperCase(),
      checked: entry.action === action,
      danger: action === 'drop',
      onSelect: () => setAction(targets, action),
    })),
    ...(session.range.onto
      ? [
          { kind: 'separator' as const },
          {
            id: 'start-after',
            label: 'Leave out this commit and older ones',
            icon: 'exclude',
            hint: 'Start the rebase after it',
            disabled: newest,
            reason: newest ? 'No commit would be left to replay' : undefined,
            // What a merge changed itself is no commit to start after: the merge is.
            onSelect: () => void startAfter(commit ? shownSha(commit) : sha),
          },
        ]
      : []),
  ]);
}
