/*
 * What a rebase that lays merges out in a straight line says about them: what the merges changed
 * themselves, whether that is kept, and what cannot be told.
 */

import {
  describeFiles,
  groupRewrite,
  mergeChangesLeftOut,
  type FileList,
  type RewriteCommit,
  type RewriteEntry,
} from '../../../shared/rewrite';
import type { Range, RangeCommit } from '../../rebase/rewrite';
import type { PlanBuilder } from '../planner';
import { flattenedMerges } from './common';

/** The files several merges changed themselves, each named once. */
function filesOf(changes: readonly RewriteCommit[]): FileList {
  const files = [...new Set(changes.flatMap((commit) => commit.fromMerge?.files ?? []))];
  // A list cut short holds files that are not named here.
  const unnamed = changes.reduce(
    (sum, { fromMerge }) => sum + (fromMerge ? fromMerge.fileCount - fromMerge.files.length : 0),
    0,
  );
  return { files, fileCount: files.length + unnamed };
}

/** Says what becomes of the merges of `range`, replayed as `entries` say. */
export function noteFlattened(b: PlanBuilder, range: Range, entries: readonly RewriteEntry[]): void {
  const { merges, mergesUnchecked } = range;
  if (merges === 0) return;
  if (mergesUnchecked) {
    const why = {
      git: 'Lanefold cannot tell what they changed: that needs git 2.40 or newer.',
      size: `Lanefold did not look into what each of the ${merges} merges changed: there are too many.`,
      failed: 'Lanefold could not find out what they changed.',
    }[mergesUnchecked];
    b.notice('warning', `${flattenedMerges(merges)} ${why}`);
    return;
  }

  const one = merges === 1;
  const parts = [
    one
      ? 'The merge is flattened: its commits follow one another in a straight line.'
      : `The ${merges} merges are flattened: their commits follow one another in a straight line.`,
  ];
  const changes = range.commits.filter((commit) => commit.fromMerge);
  if (changes.length === 0)
    parts.push(one ? 'It changed no file itself.' : 'They changed no file themselves.');
  const subjects = new Map(range.commits.map((commit) => [commit.sha, commit.subject]));
  // Where each change ends up: in a commit of its own, or in the one it is folded into.
  const headOf = new Map<string, string>();
  for (const { head, members } of groupRewrite(entries))
    for (const { sha } of [head, ...members]) headOf.set(sha, head.sha);
  const own = changes.filter((commit) => headOf.get(commit.sha) === commit.sha);
  const folded = changes.filter((commit) => {
    const head = headOf.get(commit.sha);
    return head !== undefined && head !== commit.sha;
  });
  const what = (some: readonly RewriteCommit[]) =>
    `What ${one ? 'the merge itself changed' : some.length === 1 ? 'one of them changed itself' : `${some.length} of them changed themselves`} in ${describeFiles(filesOf(some))}`;
  if (own.length > 0)
    parts.push(
      `${what(own)} is kept as ${own.length === 1 ? 'a commit of its own' : 'commits of their own'}.`,
    );
  if (folded.length > 0) {
    const into = new Set(folded.map((commit) => headOf.get(commit.sha)!));
    parts.push(
      `${what(folded)} goes into ${into.size === 1 ? `“${subjects.get([...into][0]!) ?? ''}”` : 'the commits below'}.`,
    );
  }
  b.notice('info', parts.join(' '));

  const left = mergeChangesLeftOut(entries, range.commits);
  if (left.length > 0) {
    const change =
      left.length === 1 ? `“${left[0]!.subject}”` : `what ${left.length} merges changed themselves`;
    b.notices.push({
      level: 'warning',
      text: `Left out: ${change} (${describeFiles(filesOf(left))}). No other commit has ${left.length === 1 ? 'that change' : 'those changes'}.`,
      mergeChanges: left.map((commit) => commit.sha),
    });
  }
  if (range.mergesResolved) {
    const some = one
      ? 'The merge had conflicts that were resolved in it'
      : `${range.mergesResolved === merges ? 'The merges' : `${range.mergesResolved} of the merges`} had conflicts that were resolved in ${range.mergesResolved === 1 ? 'it' : 'them'}`;
    b.notices.push({
      level: 'info',
      text: `${some}. They can come back: git then stops so you can resolve them again.`,
      untilPredicted: true,
    });
  }
}

/** Lists the commits made for what merges changed themselves, among the commands of a plan. */
export function noteMergeCommits(b: PlanBuilder, range: Range, entries: readonly RewriteEntry[]): void {
  const dropped = new Set(entries.filter((entry) => entry.action === 'drop').map((entry) => entry.sha));
  const kept = range.commits.filter((commit) => commit.fromMerge && !dropped.has(commit.sha));
  if (kept.length === 0) return;
  b.command(
    ['commit-tree', '<tree>', '-p', '<merge as git makes it>', '-F', '-'],
    `Make what ${kept.length === 1 ? 'the merge changed itself a commit' : `each of ${kept.length} merges changed itself a commit`}, for the todo to pick like the others.`,
    [
      ['-p', 'the same merge without that change, made with “git merge-tree”'],
      ['-F -', 'read the message from standard input'],
    ],
  );
}

/** Says what gets lost when git makes merges again (`--rebase-merges`): it merges anew. */
export function noteRemade(b: PlanBuilder, changes: readonly RangeCommit[]): void {
  if (changes.length === 0) return;
  b.notice(
    'warning',
    `Git makes the merges again, without what ${changes.length === 1 ? 'one of them' : `${changes.length} of them`} changed ${changes.length === 1 ? 'itself' : 'themselves'} (${describeFiles(filesOf(changes))}). No other commit has ${changes.length === 1 ? 'that change' : 'those changes'}: laid out in a straight line, ${changes.length === 1 ? 'it can be kept as a commit of its own' : 'they can be kept as commits of their own'}.`,
  );
}
