/*
 * A command that decides a bisect (`git bisect run`): how far it is, and what its end says.
 */

import type { BisectState, OperationResult } from '../../shared/operations';
import { GitError } from '../git/errors';
import { plural, short } from '../util/wording';
import { describeGitFailure } from './results';

/**
 * What git prints as the run goes on: the command it runs on a commit, and the next commit it
 * checks out once that one is marked. (The rest is the command's own output.)
 */
const STEP = /(?:^|\n)(?:running |Bisecting: )/;

/** Whether a piece of the run's output says that it went on to another commit. */
export function saysStep(output: string): boolean {
  return STEP.test(output);
}

/** Where a bisect stands after a command stopped deciding it: still in progress, at a commit. */
function stillInProgress(bisect: BisectState | undefined): string {
  if (!bisect) return 'The bisect is still in progress.';
  const at = bisect.current ? ` at ${short(bisect.current)}` : '';
  return `The bisect is still in progress${at}, with ${plural(bisect.remaining, 'suspect')} left.`;
}

/**
 * The result of a command that did not decide a bisect to its end: stopped on request, or one
 * git could not go on with. Either way the bisect stays in progress where it was, and the
 * result says so; why, in plain words rather than git's.
 */
export function bisectRunEnded(
  title: string,
  command: string,
  failure: unknown,
  bisect: BisectState | undefined,
): OperationResult {
  const where = stillInProgress(bisect);
  const error = failure instanceof GitError ? failure : undefined;
  if (error?.kind === 'cancelled') {
    const left = error.survived
      ? ' Windows did not end every program it started: one may still be running (see the Task Manager).'
      : '';
    return { status: 'stopped', title, message: `Stopped “${command}”.${left} ${where}` };
  }
  const output = error ? `${error.stderr}\n${error.stdout}` : '';
  // 128 and above: the command crashed or was killed, which says nothing about the commit.
  const crashed = /bisect run failed: exit code (-?\d+) from .* is < 0 or >= 128/.exec(output);
  // 126 and 127 on a good commit too: the shell could not run it at all. (git 2.55 and later
  // put the word in quotes: "for 'good' revision".)
  const bogus = /bogus exit code (126|127) for '?good'? revision/.exec(output);
  const reason = crashed
    ? `“${command}” exited with ${crashed[1]}, which says neither good nor bad: 128 and above mean the command crashed or was killed.`
    : bogus
      ? bogus[1] === '127'
        ? `“${command}” cannot be run: the shell did not find the command (it exits with 127 on a good commit too).`
        : `“${command}” cannot be run: the shell found it, but could not execute it (it exits with 126 on a good commit too).`
      : /bisect run cannot continue any more/.test(output)
        ? `“${command}” could not test the commits that are left (it skipped them): the first bad commit is one of them. Mark them by hand, or stop bisecting.`
        : error
          ? describeGitFailure(error)
          : String(failure);
  return {
    status: 'failed',
    title,
    message: `${reason} ${where}`,
    errorKind: error?.kind,
  };
}
