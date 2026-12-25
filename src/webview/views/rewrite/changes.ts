/*
 * What the tab Changes of the history editor shows for the commits selected in the list: their
 * titles as the list has them, and in words what a list of files does not say by itself.
 */

import { shortSha } from '../../graph/format';
import type { RewriteCommit } from '../../../shared/rewrite';
import { shownSha, type PlanRow } from '../../state/rewrite';

/** A commit whose changes are shown. */
export interface ShownCommit {
  readonly commit: RewriteCommit;
  /** Its title, as its row in the list has it. */
  readonly title: string;
  /** What its files are part of, when that is not simply the commit as it will be. */
  readonly note?: string;
}

/** The selected commits of the list, in its order. `titleOf`: what a row has for a title. */
export function shownCommits(
  rows: readonly PlanRow[],
  selected: ReadonlySet<string>,
  titleOf: (row: PlanRow) => string,
): ShownCommit[] {
  return rows
    .filter((row) => selected.has(row.entry.sha))
    .map((row) => ({
      commit: row.commit,
      title: titleOf(row),
      note: noteOf(row, rows, titleOf),
    }));
}

function noteOf(
  { commit, entry, role, into }: PlanRow,
  rows: readonly PlanRow[],
  titleOf: (row: PlanRow) => string,
): string | undefined {
  const merge = commit.fromMerge && `What the merge ${shortSha(commit.fromMerge.merge)} changed itself.`;
  const becomes = () => {
    if (role === 'drop') return 'Dropped: the result goes without these changes.';
    if (role === 'member') {
      const head = rows.find((row) => row.entry.sha === into);
      return head && `These changes go into “${titleOf(head)}”.`;
    }
    if (entry.action === 'split') return 'Git stops here with these changes uncommitted, to commit in parts.';
    const folded = rows.filter((row) => row.into === entry.sha).length;
    if (folded === 0) return undefined;
    return `Only its own changes: ${folded === 1 ? '1 more commit goes' : `${folded} more commits go`} into it.`;
  };
  return [merge, becomes()].filter(Boolean).join(' ') || undefined;
}

/** What the changes of a commit are called in the diff editor. */
export function changesTitle(commit: RewriteCommit): string {
  // What a merge changed itself is no commit of the history: its title names the merge.
  return commit.fromMerge ? commit.subject : `${shortSha(shownSha(commit))} ${commit.subject}`;
}
