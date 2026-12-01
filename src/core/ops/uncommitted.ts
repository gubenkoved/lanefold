/*
 * Operations that stop before committing: what they leave, and what their results say.
 */

import { isObjectId } from '../../shared/oid';
import type { Operation, OperationPlan } from '../../shared/operations';
import { GitError } from '../git/errors';
import { plural } from '../util/wording';

/**
 * Whether an operation leaves its result staged with nothing in progress, instead of committing
 * it: a cherry-pick, revert or squash merge that stops before committing. (A merge that does
 * stays in progress: it is concluded or aborted like one that stopped on a conflict.)
 */
export function leavesStaged(operation: Operation): boolean {
  switch (operation.kind) {
    case 'cherryPick':
    case 'revert':
      return operation.noCommit === true;
    case 'merge':
      return operation.noCommit === true && operation.strategy === 'squash';
    default:
      return false;
  }
}

/** A merge that stops before committing, with its result staged and the merge in progress. */
export function mergeStopsBeforeCommitting(operation: Operation): boolean {
  return operation.kind === 'merge' && operation.noCommit === true && operation.strategy !== 'squash';
}

/** What the confirmation says of a merge that stopped before committing, as asked. */
export const MERGE_NOT_COMMITTED =
  'Stopped before committing: the merged result is staged. Conclude the merge when it looks right, or abort it.';

/**
 * What the result says when git stopped on conflicts while applying commits without committing
 * them. Nothing is in progress then: the conflicts are among the staged changes, and the commits
 * after the one that conflicted were not applied.
 */
export function stagedConflictsMessage(plan: OperationPlan, failure: unknown, conflicted: number): string {
  const conflicts = `conflicts in ${plural(conflicted, 'file')}`;
  const operation = plan.operation;
  if (operation.kind !== 'cherryPick' && operation.kind !== 'revert')
    return `Staged with ${conflicts}. Resolve them, or Undo.`;
  const revert = operation.kind === 'revert';
  // The commits as git was given them, and the one it says it stopped at.
  const commits = (plan.commands[0]?.args ?? []).filter(isObjectId);
  const stopped =
    failure instanceof GitError
      ? /could not (?:apply|revert) ([0-9a-f]{4,64})\.\.\.(?: (.*))?$/m.exec(failure.stderr)
      : null;
  const at = stopped ? commits.findIndex((commit) => commit.startsWith(stopped[1]!)) : -1;
  if (commits.length < 2 || at < 0)
    return `${revert ? 'What undoes it is' : 'Its changes are'} staged, with ${conflicts}. Resolve them, or Undo.`;
  const subject = stopped?.[2]?.trim();
  const before = at;
  const after = commits.length - at - 1;
  return [
    `Stopped at ${subject ? `“${subject}”` : commits[at]!.slice(0, 8)} on ${conflicts}.`,
    before > 0
      ? `The ${plural(before, 'commit')} before it ${before === 1 ? 'is' : 'are'} ${revert ? 'reverted' : 'applied'}, staged with it.`
      : '',
    after > 0
      ? `The ${plural(after, 'commit')} after it ${after === 1 ? 'was' : 'were'} not ${revert ? 'reverted' : 'applied'}: ${revert ? 'revert' : 'cherry-pick'} ${after === 1 ? 'it' : 'them'} once the conflicts are resolved.`
      : '',
    'Or Undo.',
  ]
    .filter(Boolean)
    .join(' ');
}
