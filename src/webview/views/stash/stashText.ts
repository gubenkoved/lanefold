import type { StashEntry } from '../../../shared/models';
import { relativeLong } from '../../../shared/time';

/*
 * What a stash is called, wherever it shows: in the Stashes tab, in the branches pane and on the
 * commit it was made on in the graph.
 */

/** "stash@{2}". */
export const stashRef = (entry: Pick<StashEntry, 'index'>) => `stash@{${entry.index}}`;

/** What a stash is called in lists: its message, or "WIP on main" for git's own messages. */
export function stashTitle(entry: Pick<StashEntry, 'generated' | 'branch' | 'message'>): string {
  return entry.generated ? `WIP on ${entry.branch ?? 'a detached HEAD'}` : entry.message;
}

/** A stash in a tooltip: "stash@{1}: Dashboard experiment · on main · 3 days ago". */
export function stashSummary(entry: StashEntry, now?: number): string {
  // git's own message names the branch already.
  const on = entry.generated ? '' : ` · on ${entry.branch ?? 'a detached HEAD'}`;
  return `${stashRef(entry)}: ${stashTitle(entry)}${on} · ${relativeLong(entry.time, now)}`;
}

/**
 * Whether applying restores which changes were staged: the person's choice, else yes when the
 * stash goes back onto the commit it was made on (where that always applies cleanly).
 */
export function restoresIndex(
  entry: Pick<StashEntry, 'base'>,
  head: string | undefined,
  choice?: boolean | undefined,
): boolean {
  return choice ?? (!!head && head === entry.base);
}

/** The stashes made on each commit, by that commit (newest first, as the list has them). */
export function stashesByCommit(
  stashes: readonly StashEntry[] | undefined,
): ReadonlyMap<string, readonly StashEntry[]> | undefined {
  if (!stashes || stashes.length === 0) return undefined;
  const byCommit = new Map<string, StashEntry[]>();
  for (const stash of stashes) {
    const there = byCommit.get(stash.base);
    if (there) there.push(stash);
    else byCommit.set(stash.base, [stash]);
  }
  return byCommit;
}

/**
 * What the graph's stash pill says of the stashes made on each commit (the graph's `StashMark`):
 * how many, and which in its tooltip.
 */
export function stashMarks(
  byCommit: ReadonlyMap<string, readonly StashEntry[]> | undefined,
  now?: number,
): ReadonlyMap<string, { readonly count: number; readonly title: string }> | undefined {
  if (!byCommit) return undefined;
  const marks = new Map<string, { readonly count: number; readonly title: string }>();
  for (const [commit, stashes] of byCommit) {
    const heading =
      stashes.length === 1 ? 'A stash made on this commit' : `${stashes.length} stashes made on this commit`;
    marks.set(commit, {
      count: stashes.length,
      title: [heading, ...stashes.map((stash) => stashSummary(stash, now))].join('\n'),
    });
  }
  return marks;
}
