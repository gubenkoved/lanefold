/*
 * Which operations replaced a branch's commits with new ones, so that the branch can be compared
 * with what it was before (see repo/rewriteCompare.ts).
 */

import type { CommitFates, JournalEntry, RewrittenBranch } from '../../shared/operations';
import { revisions } from '../git/args';
import { isAncestor, resolveCommit } from '../git/queries';
import type { Repository } from '../repo/repository';
import type { PlanRecord } from './planner';

/** The operations that can replace commits of the branch they run on. */
const REWRITES = new Set<JournalEntry['kind']>(['rebase', 'rewrite', 'amendInto', 'commit', 'pull']);

/**
 * The commit a plan puts the branch's new commits on, where it says so: what a rebase replays
 * the branch onto, or the commit an edit of its history starts after.
 */
export function replayTarget(record: PlanRecord): string | undefined {
  const { operation } = record.plan;
  if (operation.kind === 'rebase') return record.pinned?.find((pin) => pin.rev === operation.onto)?.sha;
  if (operation.kind === 'rewrite')
    return record.rewrite?.range.onto?.sha ?? record.rewrite?.range.base ?? undefined;
  return undefined;
}

/**
 * The branch an operation rewrote, if it did: it stayed on its branch, and its old commit is not
 * part of the new one's history (a commit added, or a pull that only moved forward, replaced
 * nothing). A pull replays the branch onto its upstream.
 */
export async function rewrittenBranch(
  repo: Repository,
  entry: JournalEntry | undefined,
): Promise<RewrittenBranch | undefined> {
  if (!entry || !REWRITES.has(entry.kind)) return undefined;
  const { before, after } = entry;
  if (!before.head || !after.head || before.head === after.head || before.branch !== after.branch)
    return undefined;
  if (await isAncestor(repo, before.head, after.head)) return undefined;
  const onto =
    entry.onto ??
    (entry.kind === 'pull' && after.branch
      ? await resolveCommit(repo, `${after.branch}@{upstream}`)
      : undefined);
  return { branch: after.branch, before: before.head, after: after.head, ...(onto ? { onto } : {}) };
}

/**
 * What an amend made of the commits it replaced, if it was one: the commit it was for and those
 * after it became the ones in their places now.
 */
export async function amendFates(
  repo: Repository,
  record: PlanRecord,
  before: string | undefined,
  after: string | undefined,
): Promise<CommitFates | undefined> {
  const { operation } = record.plan;
  const amends = operation.kind === 'amendInto' || (operation.kind === 'commit' && operation.amend);
  if (!amends || !before || !after || before === after) return undefined;
  const count = record.amendRange?.length ?? 1;
  // With the commit below them, which stayed where it was.
  const newest = async (head: string) => {
    const { stdout } = await repo.git(
      ['rev-list', '--first-parent', `--max-count=${count + 1}`, ...revisions(head)],
      { readOnly: true, background: true, label: 'Map amended commits' },
    );
    return stdout.split('\n').filter(Boolean);
  };
  const [old, now] = await Promise.all([newest(before), newest(after)]);
  if (old.length !== now.length || old[count] !== now[count]) return undefined;
  const became = Object.fromEntries(old.slice(0, count).map((sha, index) => [sha, now[index]!]));
  return { became, folded: [], split: [], dropped: [] };
}
