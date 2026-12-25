import { describe, expect, it } from 'vitest';
import { GitError } from '../../src/core/git/errors';
import {
  leavesStaged,
  mergeStopsBeforeCommitting,
  stagedConflictsMessage,
} from '../../src/core/ops/uncommitted';
import { pastTense } from '../../src/core/ops/verbs';
import type { Operation, OperationPlan } from '../../src/shared/operations';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

/** A plan as far as a result's wording reads it: the operation and the command git was given. */
function plan(operation: Operation, args: string[]): OperationPlan {
  return {
    id: 'plan',
    operation,
    title: 'title',
    summary: '',
    commands: [{ args, explanation: '', flags: [] }],
    notices: [],
    destructive: false,
    undo: { takes: 'all' },
    changes: [],
  };
}

/** What git says when a pick or revert stops on a conflict. */
const stoppedAt = (verb: 'apply' | 'revert', sha: string, subject: string) =>
  new GitError(
    ['cherry-pick'],
    1,
    `Auto-merging shared.txt\nCONFLICT (content): Merge conflict in shared.txt\nerror: could not ${verb} ${sha.slice(0, 7)}... ${subject}\nhint: after resolving the conflicts, mark the corrected paths\n`,
    '',
  );

describe('operations that stop before committing', () => {
  it('tells what is left staged from what stays in progress', () => {
    const merge = { kind: 'merge', source: 'x', strategy: 'auto' } as const;
    expect(leavesStaged({ kind: 'cherryPick', commits: [A], noCommit: true })).toBe(true);
    expect(leavesStaged({ kind: 'revert', commits: [A], noCommit: true })).toBe(true);
    expect(leavesStaged({ kind: 'cherryPick', commits: [A] })).toBe(false);
    // A squash never records a merge: stopped before its commit, nothing is in progress.
    expect(leavesStaged({ ...merge, strategy: 'squash', noCommit: true })).toBe(true);
    expect(leavesStaged({ ...merge, strategy: 'squash' })).toBe(false);
    expect(leavesStaged({ ...merge, noCommit: true })).toBe(false);
    expect(mergeStopsBeforeCommitting({ ...merge, noCommit: true })).toBe(true);
    expect(mergeStopsBeforeCommitting({ ...merge, strategy: 'squash', noCommit: true })).toBe(false);
    expect(mergeStopsBeforeCommitting(merge)).toBe(false);
  });

  it('says where a cherry-pick of several commits stopped, and what was not applied', () => {
    const picked = plan({ kind: 'cherryPick', commits: [A, B, C], noCommit: true }, [
      'cherry-pick',
      '-n',
      '-m',
      '1',
      A,
      B,
      C,
    ]);
    expect(stagedConflictsMessage(picked, stoppedAt('apply', B, 'side clash'), 2)).toBe(
      'Stopped at “side clash” on conflicts in 2 files. The 1 commit before it is applied, staged with it. The 1 commit after it was not applied: cherry-pick it once the conflicts are resolved. Or Undo.',
    );
    // The first one: nothing before it; the last one: nothing after.
    expect(stagedConflictsMessage(picked, stoppedAt('apply', A, 'first'), 1)).toBe(
      'Stopped at “first” on conflicts in 1 file. The 2 commits after it were not applied: cherry-pick them once the conflicts are resolved. Or Undo.',
    );
    expect(stagedConflictsMessage(picked, stoppedAt('apply', C, 'last'), 1)).toBe(
      'Stopped at “last” on conflicts in 1 file. The 2 commits before it are applied, staged with it. Or Undo.',
    );
  });

  it('says the same of a revert, in its words', () => {
    const reverted = plan({ kind: 'revert', commits: [A, B], noCommit: true }, ['revert', '-n', B, A]);
    expect(stagedConflictsMessage(reverted, stoppedAt('revert', B, 'newer'), 1)).toBe(
      'Stopped at “newer” on conflicts in 1 file. The 1 commit after it was not reverted: revert it once the conflicts are resolved. Or Undo.',
    );
  });

  it('keeps to what it knows: one commit, a squash, or words of git it cannot read', () => {
    const one = plan({ kind: 'cherryPick', commits: [A], noCommit: true }, ['cherry-pick', '-n', A]);
    expect(stagedConflictsMessage(one, stoppedAt('apply', A, 'only'), 1)).toBe(
      'Its changes are staged, with conflicts in 1 file. Resolve them, or Undo.',
    );
    const several = plan({ kind: 'revert', commits: [A, B], noCommit: true }, ['revert', '-n', B, A]);
    expect(stagedConflictsMessage(several, new Error('something else'), 3)).toBe(
      'What undoes it is staged, with conflicts in 3 files. Resolve them, or Undo.',
    );
    const squash = plan({ kind: 'merge', source: 'x', strategy: 'squash', noCommit: true }, [
      'merge',
      '--squash',
      'x',
    ]);
    expect(stagedConflictsMessage(squash, undefined, 1)).toBe(
      'Staged with conflicts in 1 file. Resolve them, or Undo.',
    );
  });

  it('names what was done without a commit in the past tense', () => {
    expect(pastTense('Cherry-pick 2 commits onto main without committing')).toBe(
      'Cherry-picked 2 commits onto main without committing',
    );
    expect(pastTense('Revert “Fix the parser” without committing')).toBe(
      'Reverted “Fix the parser” without committing',
    );
    expect(pastTense('Merge feature into main without committing')).toBe(
      'Merged feature into main without committing',
    );
  });
});
