import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { Operation, OperationPlan, OpState } from '../../src/shared/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/** A bisect that a command decides (`git bisect run`), from its start or once in progress. */
describe('bisect by running a command (real git)', () => {
  let test: TestRepo;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let attempt: OpsHarness['attempt'];
  let dispose: OpsHarness['dispose'];
  const commits: string[] = [];

  /** Passes on the commits without the bug: a command line with quotes, spaces and a pipe. */
  const CHECK = 'test "$(cut -d " " -f 1 app.txt | head -n 1)" = "fine"';

  beforeEach(async () => {
    test = await TestRepo.create();
    commits.length = 0;
    // Ten commits; the bug arrives in commit 7 and stays.
    for (let i = 1; i <= 10; i++)
      commits.push(
        await test.commit(`step ${i}`, { files: { 'app.txt': i >= 7 ? `buggy ${i}\n` : `fine ${i}\n` } }),
      );
    ({ ops, run, attempt, dispose } = await openOps(test));
  });

  afterEach(() => dispose());

  const texts = (plan: OperationPlan) => plan.notices.map((notice) => notice.text).join('\n');
  const start = () => run({ kind: 'bisectStart', bad: 'HEAD', good: [commits[0]!] });
  const blocked = async (operation: Operation) => {
    const plan = await ops.plan(operation);
    expect(plan.blocked).toBe(true);
    return plan.notices.find((notice) => notice.level === 'danger')!;
  };

  it('finds the first bad commit with a command typed as in a terminal', async () => {
    await start();
    const plan = await ops.plan({ kind: 'bisectRun', command: `  ${CHECK} ` });
    expect(plan.blocked, texts(plan)).toBeFalsy();
    // One word for `sh -c`: git quotes each word it is given, and a shell reads the line.
    expect(plan.commands.map((command) => command.args)).toEqual([['bisect', 'run', 'sh', '-c', CHECK]]);
    expect(plan).toMatchObject({ title: 'Run a command to decide', action: 'Run', destructive: false });
    expect(plan.summary).toContain(
      '0 is good, 125 cannot be tested (skipped), anything else up to 127 is bad',
    );
    expect(texts(plan)).toContain('Stopping it leaves the bisect in progress where it is');

    const result = await ops.execute(plan.id);
    expect(result, result.message).toMatchObject({
      status: 'done',
      outcome: `Ran “${CHECK}”`,
      message: `Found it: ${commits[6]!.slice(0, 8)} “step 7” is the first bad commit.`,
    });
    const state = await ops.opState();
    expect(state.kind).toBe('bisect');
    expect(state.running).toBeUndefined();
    expect(state.bisect).toMatchObject({ firstBad: commits[6], firstBadSubject: 'step 7' });
    expect(state.bisect!.running).toBeUndefined();
    // Nothing to undo: stopping the bisect returns to the branch.
    expect(ops.undoInfo.undo).toBeUndefined();
    // Found: there is nothing left for a command to decide.
    expect((await blocked({ kind: 'bisectRun', command: CHECK })).text).toMatch(
      /^The first bad commit is found already/,
    );
    await run({ kind: 'abort' });
    expect(await test.git('branch', '--show-current')).toBe('main');
  });

  it('decides from the start when a command is given with it', async () => {
    const plan = await ops.plan({ kind: 'bisectStart', bad: 'HEAD', good: [commits[0]!], run: CHECK });
    expect(plan.blocked, texts(plan)).toBeFalsy();
    expect(plan.commands.map((command) => command.args)).toEqual([
      ['bisect', 'start', commits[9], commits[0]],
      ['bisect', 'run', 'sh', '-c', CHECK],
    ]);
    const result = await ops.execute(plan.id);
    expect(result, result.message).toMatchObject({
      status: 'done',
      outcome: `Ran “${CHECK}”`,
      message: `Found it: ${commits[6]!.slice(0, 8)} “step 7” is the first bad commit.`,
    });
    expect((await ops.opState()).bisect!.firstBad).toBe(commits[6]);
  });

  it('starts as before without a command, and needs none where one commit is suspect', async () => {
    const empty = await ops.plan({ kind: 'bisectStart', bad: 'HEAD', good: [commits[0]!], run: '  ' });
    expect(empty.commands.map((command) => command.args[1])).toEqual(['start']);
    expect(texts(empty)).toContain('mark it Good, Bad or Skip');
    const one = await ops.plan({ kind: 'bisectStart', bad: 'HEAD', good: [commits[8]!], run: CHECK });
    expect(one.commands.map((command) => command.args[1])).toEqual(['start']);
  });

  it('skips the commits the command cannot test (it exits with 125)', async () => {
    await start();
    // Commits 5 and 8 cannot be tested; the others say what they are.
    const result = await run({
      kind: 'bisectRun',
      command: 'case "$(cat app.txt)" in "fine 5"|"buggy 8") exit 125;; fine*) exit 0;; *) exit 1;; esac',
    });
    expect(result, result.message).toMatchObject({ status: 'done' });
    const bisect = (await ops.opState()).bisect!;
    expect(bisect.firstBad).toBe(commits[6]);
    expect(bisect.skipped.length).toBeGreaterThan(0);
    expect(bisect.skipped.every((sha) => sha === commits[4] || sha === commits[7])).toBe(true);
  });

  it('says so when the command could test none of the commits that are left', async () => {
    await start();
    const result = await attempt({ kind: 'bisectRun', command: 'exit 125' });
    expect(result.status).toBe('failed');
    expect(result.message).toMatch(
      /^“exit 125” could not test the commits that are left \(it skipped them\): the first bad commit is one of them\. Mark them by hand, or stop bisecting\. The bisect is still in progress at [0-9a-f]{8}, with 9 suspects left\.$/,
    );
    const state = await ops.opState();
    expect(state.kind).toBe('bisect');
    expect(state.bisect!.firstBad).toBeUndefined();
    expect(state.bisect!.skipped.length).toBeGreaterThan(0);
    // Stopping the bisect still returns to the branch.
    await run({ kind: 'abort' });
    expect(await test.git('branch', '--show-current')).toBe('main');
  });

  it('says so when the command cannot be run, and leaves the bisect where it was', async () => {
    await start();
    const tested = await test.rev('HEAD');
    const missing = await attempt({ kind: 'bisectRun', command: 'no-such-command-anywhere --flag' });
    if (test.runner.features.bisectRunChecksCommand) {
      expect(missing).toMatchObject({ status: 'failed', title: 'Run a command to decide' });
      expect(missing.message).toBe(
        `“no-such-command-anywhere --flag” cannot be run: the shell did not find the command (it exits with 127 on a good commit too). The bisect is still in progress at ${tested.slice(0, 8)}, with 9 suspects left.`,
      );
      expect(await test.rev('HEAD')).toBe(tested);
      expect((await ops.opState()).bisect).toMatchObject({
        bad: commits[9],
        good: [commits[0]],
        remaining: 9,
      });
    } else {
      // Older git takes a command it cannot find for a bad commit: the review warns of it.
      const plan = await ops.plan({ kind: 'bisectRun', command: 'x' });
      expect(texts(plan)).toContain('older than 2.36');
      return;
    }

    // An exit code that says neither good nor bad.
    const crashed = await attempt({ kind: 'bisectRun', command: 'exit 200' });
    expect(crashed.status).toBe('failed');
    expect(crashed.message).toBe(
      `“exit 200” exited with 200, which says neither good nor bad: 128 and above mean the command crashed or was killed. The bisect is still in progress at ${tested.slice(0, 8)}, with 9 suspects left.`,
    );
    const state = await ops.opState();
    expect(state).toMatchObject({ kind: 'bisect', conflicts: [] });
    expect(state.running).toBeUndefined();
    expect(await test.rev('HEAD')).toBe(tested);
    // Still a bisect to go on with, by hand or with another command; nothing is waiting to be undone.
    expect(ops.undoInfo.undo).toBeUndefined();
    const result = await run({ kind: 'bisectRun', command: CHECK });
    expect(result.message).toContain('“step 7” is the first bad commit');
  });

  /**
   * Where a command that takes its time says which process it is, before anything else (Git for
   * Windows' shell numbers its processes apart: there, the number Windows knows).
   */
  const SAY_PID =
    process.platform === 'win32'
      ? 'cat /proc/$$/winpid > .git/lanefold-test-pid'
      : 'echo $$ > .git/lanefold-test-pid';

  /** Has `command` (which starts with {@link SAY_PID}) decide, and waits until it is running. */
  async function decideWith(command: string) {
    const pidFile = join(test.path, '.git', 'lanefold-test-pid');
    const plan = await ops.plan({ kind: 'bisectRun', command });
    const running = ops.execute(plan.id);
    let state: OpState = await ops.opState();
    for (let waited = 0; !(state.bisect?.running && existsSync(pidFile)); waited += 50) {
      expect(waited, 'the command should be running by now').toBeLessThan(20_000);
      await new Promise((resolve) => setTimeout(resolve, 50));
      state = await ops.opState();
    }
    const pid = Number((await readFile(pidFile, 'utf8')).trim());
    expect(() => process.kill(pid, 0)).not.toThrow();
    return { running, state, pid };
  }

  /** Waits until a process is gone. */
  async function gone(pid: number): Promise<void> {
    for (let waited = 0; ; waited += 50) {
      try {
        process.kill(pid, 0);
      } catch {
        return;
      }
      expect(waited, 'the command should be gone by now').toBeLessThan(10_000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  // Not on Windows (yet): there, a program the command started can outlive Stop. Git for
  // Windows' shell starts it through a process that ends at once, so it is out of the process
  // tree taskkill ends, and it keeps git's output open: the run ends only when it does.
  const itOffWindows = it.skipIf(process.platform === 'win32');

  itOffWindows('can be stopped midway: the bisect stays where it was, and the command is gone', async () => {
    await start();
    const tested = await test.rev('HEAD');
    // Takes its time (far longer than the test waits). Not as the shell's last command, which it
    // would hand its process to: Git for Windows' shell then has another number for it.
    const command = `${SAY_PID}; sleep 300; :`;
    let progressed = 0;
    ops.onDidProgress(() => progressed++);
    const decided = await decideWith(command);
    let state = decided.state;
    // While it runs: said to be running, with the command, and how far the bisect is.
    expect(state.running).toBe('Run a command to decide');
    expect(state.bisect).toMatchObject({ running: { command }, remaining: 9, current: tested });
    expect(progressed).toBeGreaterThan(0);

    expect(ops.stopBisectRun()).toBe(true);
    const result = await decided.running;
    expect(result).toEqual({
      status: 'stopped',
      title: 'Run a command to decide',
      message: `Stopped “${command}”. The bisect is still in progress at ${tested.slice(0, 8)}, with 9 suspects left.`,
    });
    // The programs it started are stopped with it, not left running behind its back.
    await gone(decided.pid);
    state = await ops.opState();
    expect(state.running).toBeUndefined();
    expect(state.bisect).toMatchObject({
      bad: commits[9],
      good: [commits[0]],
      remaining: 9,
      current: tested,
    });
    expect(state.bisect!.running).toBeUndefined();
    expect(await test.git('status', '--porcelain')).toBe('');
    expect(ops.stopBisectRun()).toBe(false);
    // It goes on from there, by hand or with a command.
    expect((await run({ kind: 'bisectMark', verdict: 'good' })).status).toBe('done');
    expect((await run({ kind: 'bisectRun', command: CHECK })).message).toContain(
      '“step 7” is the first bad commit',
    );
  });

  it('stops a command that will not stop when asked to', async () => {
    await start();
    const tested = await test.rev('HEAD');
    // Ignores the request to end, and goes on for ever.
    const command = `${SAY_PID}; trap "" TERM; while :; do sleep 1; done`;
    const decided = await decideWith(command);
    expect(ops.stopBisectRun()).toBe(true);
    const result = await decided.running;
    expect(result.status).toBe('stopped');
    await gone(decided.pid);
    const state = await ops.opState();
    expect(state.running).toBeUndefined();
    expect(state.bisect).toMatchObject({ remaining: 9, current: tested });
  });

  it('refuses what makes no sense', async () => {
    expect(await blocked({ kind: 'bisectRun', command: CHECK })).toMatchObject({
      text: 'No bisect is in progress.',
    });
    await start();
    // Nothing typed yet is only missing; a command of several lines is refused.
    expect(await blocked({ kind: 'bisectRun', command: '  ' })).toEqual({
      level: 'danger',
      text: 'Type the command that tells a good commit from a bad one.',
      field: 'command',
      missing: true,
    });
    expect(await blocked({ kind: 'bisectRun', command: 'true\nfalse' })).toMatchObject({
      text: 'The command must be one line.',
      field: 'command',
    });
    await run({ kind: 'abort' });
    expect(
      await blocked({ kind: 'bisectStart', bad: 'HEAD', good: [commits[0]!], run: 'true\nfalse' }),
    ).toMatchObject({ text: 'The command must be one line.', field: 'run' });
  });
});
