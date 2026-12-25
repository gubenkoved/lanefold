/**
 * What the commands of the Command Palette ask the Lanefold view in use for: the operations they
 * start (the ones the same entries of Lanefold's menus start, reviewed the same way), the
 * uncommitted changes the commands without a picker act on, and how a stash reads in a picker.
 */

import type { StashEntry, WorktreeChanges } from './models';
import type { Operation } from './operations';
import { relativeLong } from './time';

/**
 * Commands the view runs itself, on the repository named in their arguments (`{ repoId }`): they
 * need what it knows (its tabs, the uncommitted changes) or do what one of its buttons does.
 */
export type ViewCommand =
  | 'showBranches'
  | 'showStashes'
  | 'showReflog'
  /** The uncommitted changes, with the cursor in the commit box (`sha`: their row's ID). */
  | 'commitChanges'
  | 'stageAll'
  | 'unstageAll'
  | 'discardAll';

/** An operation for the view to start, and whether its review shows whatever the setting says. */
export interface CommandRun {
  readonly operation: Operation;
  readonly review: boolean;
}

/** Merge Branch…: the merge's own review, where how to merge is chosen. */
export function mergeRun(source: string): CommandRun {
  return { operation: { kind: 'merge', source, strategy: 'auto' }, review: false };
}

/** Cherry-Pick…: always reviewed, as picking several commits from the graph is. */
export function cherryPickRun(commits: readonly string[]): CommandRun {
  return { operation: { kind: 'cherryPick', commits }, review: true };
}

/** Create Tag…: at the commit checked out; the review asks for the name and the message. */
export function createTagRun(): CommandRun {
  return { operation: { kind: 'createTag', name: '', at: 'HEAD' }, review: false };
}

/** What Check Out… was given: a tag or a commit picked from its list, or something typed. */
export type CheckoutChoice =
  { readonly tag: string } | { readonly commit: string } | { readonly typed: string };

/**
 * Check Out…: a tag or a commit is checked out itself, on no branch, as their menus do. What was
 * typed is left to git's rules: a branch is switched to, anything else is a commit.
 */
export function checkoutRun(choice: CheckoutChoice): CommandRun {
  if ('typed' in choice) return { operation: { kind: 'checkout', target: choice.typed }, review: false };
  const target = 'tag' in choice ? choice.tag : choice.commit;
  return { operation: { kind: 'checkout', target, detach: true }, review: false };
}

/**
 * Apply Stash… and Pop Stash…: as the Stashes view applies one. What was staged is staged again
 * when the stash goes back onto the commit it was made on (`head`), where that always applies.
 */
export function stashRun(entry: StashEntry, head: string | undefined, pop: boolean): CommandRun {
  return {
    operation: {
      kind: 'stashApply',
      stash: entry.sha,
      pop: pop || undefined,
      index: head !== undefined && head === entry.base,
    },
    review: false,
  };
}

/** Discard All Changes…: always reviewed (Undo brings the changes back). */
export function discardRun(paths: readonly string[]): CommandRun {
  return { operation: { kind: 'discard', paths }, review: true };
}

/**
 * What Stage All Changes stages: every changed and new file. Conflicts are not among them (they
 * are staged one by one, as they are resolved), nor a submodule whose folder is gone (it is
 * checked out again, not staged as removed).
 */
export function pathsToStage(changes: Pick<WorktreeChanges, 'unstaged' | 'untracked'>): string[] {
  return [...changes.unstaged, ...changes.untracked]
    .filter((file) => !(file.submodule && file.status === 'D'))
    .map((file) => file.path);
}

/** What Unstage All Changes unstages: everything staged. */
export function pathsToUnstage(changes: WorktreeChanges): string[] {
  return changes.staged.map((file) => file.path);
}

/**
 * What Discard All Changes… throws away, as “Discard all…” above the changed files does: the
 * unstaged changes to tracked files. New files stay (deleting them is asked for file by file),
 * and so do submodules (updating one puts it back).
 */
export function pathsToDiscard(changes: Pick<WorktreeChanges, 'unstaged'>): string[] {
  return changes.unstaged.filter((file) => !file.submodule).map((file) => file.path);
}

/** The row of the uncommitted changes in a graph: the all-zero ID, as long as the repository's IDs. */
export function uncommittedRowId(objectFormat: 'sha1' | 'sha256'): string {
  return '0'.repeat(objectFormat === 'sha256' ? 64 : 40);
}

/** A stash as a picker lists it. */
export interface StashChoice {
  /** Its message, or “WIP on main” for one git named. */
  readonly title: string;
  /** Where it is on the list, the branch it was made on (when the title does not say) and its age. */
  readonly description: string;
  /** For one git named: the commit it was made on (“1a2b3c4d Fix the thing”). */
  readonly detail?: string;
}

export function stashChoice(entry: StashEntry, nowMs = Date.now()): StashChoice {
  const where = entry.branch ?? 'a detached HEAD';
  return {
    title: entry.generated ? `WIP on ${where}` : entry.message,
    description: [
      `stash@{${entry.index}}`,
      entry.generated ? '' : `on ${where}`,
      entry.untracked ? 'with untracked files' : '',
      relativeLong(entry.time, nowMs),
    ]
      .filter(Boolean)
      .join(' · '),
    detail: entry.generated
      ? `${entry.base.slice(0, 8)} ${entry.message.replace(/^[0-9a-f]+ /, '')}`
      : undefined,
  };
}
