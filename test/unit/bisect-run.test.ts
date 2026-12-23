import { describe, expect, it } from 'vitest';
import { featuresFor, parseGitVersion } from '../../src/core/git/binary';
import { GitError } from '../../src/core/git/errors';
import { bisectRunEnded, saysStep } from '../../src/core/ops/bisectRun';
import { actionLabel } from '../../src/core/ops/verbs';
import { NO_REBASE_MEMORY, rememberCommand, rememberRebase } from '../../src/shared/rebaseMemory';
import type { BisectState } from '../../src/shared/operations';

const A = 'a'.repeat(40);

const bisect: BisectState = {
  bad: 'b'.repeat(40),
  good: ['c'.repeat(40)],
  skipped: [],
  suspects: [],
  remaining: 5,
  steps: 2,
  current: A,
};

const WHERE = 'The bisect is still in progress at aaaaaaaa, with 5 suspects left.';

/** `git bisect run` failing, with what it printed. */
const failed = (stderr: string, stdout = '') =>
  new GitError(['bisect', 'run', 'sh', '-c', 'npm test'], 1, stderr, stdout);

describe('a command that decides a bisect', () => {
  it('tells git’s own lines of a run, which say that it went on, from what the command prints', () => {
    expect(saysStep("running 'sh' '-c' 'npm test'\n")).toBe(true);
    expect(saysStep('ok 12 tests\nBisecting: 2 revisions left to test after this (roughly 1 step)\n')).toBe(
      true,
    );
    expect(saysStep('> npm test\nok 12 tests\n')).toBe(false);
    // Only at the start of a line: the command may print the words too.
    expect(saysStep('the tests are running here\nnot Bisecting: anything\n')).toBe(false);
  });

  it('says that it was stopped, and where the bisect stands', () => {
    const stopped = new GitError(['bisect', 'run'], null, 'Cancelled', '', { kind: 'cancelled', files: [] });
    expect(bisectRunEnded('Run a command to decide', 'npm test', stopped, bisect)).toEqual({
      status: 'stopped',
      title: 'Run a command to decide',
      message: `Stopped “npm test”. ${WHERE}`,
    });
    expect(bisectRunEnded('t', 'npm test', stopped, undefined).message).toBe(
      'Stopped “npm test”. The bisect is still in progress.',
    );
    expect(bisectRunEnded('t', 'npm test', stopped, { ...bisect, remaining: 1 }).message).toBe(
      'Stopped “npm test”. The bisect is still in progress at aaaaaaaa, with 1 suspect left.',
    );
    // A program Windows would not end: said, rather than a plain "Stopped".
    const survived = new GitError(['bisect', 'run'], null, 'Cancelled', '', {
      kind: 'cancelled',
      files: [],
      survived: true,
    });
    expect(bisectRunEnded('t', 'npm test', survived, bisect).message).toBe(
      `Stopped “npm test”. Windows did not end every program it started: one may still be running (see the Task Manager). ${WHERE}`,
    );
  });

  it('says plainly why git could not go on with the command', () => {
    const message = (stderr: string, stdout = '') =>
      bisectRunEnded('t', 'npm test', failed(stderr, stdout), bisect).message;
    expect(
      message("error: bisect run failed: exit code 139 from 'sh' '-c' 'npm test' is < 0 or >= 128\n"),
    ).toBe(
      `“npm test” exited with 139, which says neither good nor bad: 128 and above mean the command crashed or was killed. ${WHERE}`,
    );
    expect(message('sh: 1: npm: not found\nerror: bogus exit code 127 for good revision\n')).toBe(
      `“npm test” cannot be run: the shell did not find the command (it exits with 127 on a good commit too). ${WHERE}`,
    );
    expect(message('sh: 1: ./check: Permission denied\nerror: bogus exit code 126 for good revision\n')).toBe(
      `“npm test” cannot be run: the shell found it, but could not execute it (it exits with 126 on a good commit too). ${WHERE}`,
    );
    // git 2.55 and later quote the word.
    expect(message("sh: 1: npm: not found\nerror: bogus exit code 127 for 'good' revision\n")).toBe(
      `“npm test” cannot be run: the shell did not find the command (it exits with 127 on a good commit too). ${WHERE}`,
    );
    expect(
      message("sh: 1: ./check: Permission denied\nerror: bogus exit code 126 for 'good' revision\n"),
    ).toBe(
      `“npm test” cannot be run: the shell found it, but could not execute it (it exits with 126 on a good commit too). ${WHERE}`,
    );
    expect(
      message(
        'error: bisect run cannot continue any more\n',
        "There are only 'skip'ped commits left to test.\nThe first bad commit could be any of:\n",
      ),
    ).toBe(
      `“npm test” could not test the commits that are left (it skipped them): the first bad commit is one of them. Mark them by hand, or stop bisecting. ${WHERE}`,
    );
    // Anything else: git's own words.
    const other = bisectRunEnded(
      't',
      'npm test',
      failed("error: bisect run failed: 'git bisect bad' exited with error code 1\n"),
      bisect,
    );
    expect(other.status).toBe('failed');
    expect(other.message).toBe(`bisect run failed: 'git bisect bad' exited with error code 1 ${WHERE}`);
  });

  it('remembers the command with those of rebases, the latest first and once', () => {
    const rebased = rememberRebase(NO_REBASE_MEMORY, {
      onto: 'main',
      branch: 'topic',
      exec: 'npm test',
      options: { signoff: true },
    });
    const decided = rememberCommand(rebased, ' make check ');
    // Only the commands change: what a rebase starts from stays.
    expect(decided).toEqual({ ...rebased, execHistory: ['make check', 'npm test'] });
    expect(rememberCommand(decided, 'npm test').execHistory).toEqual(['npm test', 'make check']);
    expect(rememberCommand(decided, '  ')).toBe(decided);
    const many = Array.from({ length: 12 }, (_, index) => `run ${index}`).reduce(
      rememberCommand,
      NO_REBASE_MEMORY,
    );
    expect(many.execHistory).toHaveLength(8);
    expect(many.execHistory[0]).toBe('run 11');
  });

  it('knows which git checks a command that cannot be run, and names the button', () => {
    expect(featuresFor(parseGitVersion('git version 2.35.8')).bisectRunChecksCommand).toBe(false);
    expect(featuresFor(parseGitVersion('git version 2.36.0')).bisectRunChecksCommand).toBe(true);
    expect(actionLabel({ kind: 'bisectRun', command: 'npm test' })).toBe('Run');
  });
});
