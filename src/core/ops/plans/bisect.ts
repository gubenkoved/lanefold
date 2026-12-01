/*
 * Plans for a visual bisect: start it, mark commits, and let a command decide.
 */

import type { Operation } from '../../../shared/operations';
import { revisions } from '../../git/args';
import type { PlanBuilder, PlanContext } from '../planner';
import { count, dirtyCount, isAncestor, plural, resolveCommit, short } from './common';

/** Why a command cannot decide a bisect as typed (undefined: it can), and whether it is only missing. */
function commandProblem(command: string): { readonly text: string; readonly missing?: true } | undefined {
  if (command.trim() === '')
    return { text: 'Type the command that tells a good commit from a bad one.', missing: true };
  // eslint-disable-next-line no-control-regex
  if (/[\n\r\u0000]/.test(command)) return { text: 'The command must be one line.' };
  return undefined;
}

/**
 * Plans the command that decides (`git bisect run`), for about `steps` more tests. Git hands the
 * words after “run” to a shell one by one, each quoted: a command line as typed is one word, so
 * it is given to `sh -c`, which reads it the way a terminal would.
 */
function planRun(ctx: PlanContext, b: PlanBuilder, command: string, steps: number): void {
  b.bisectRun = { index: b.commands.length, command };
  b.command(
    ['bisect', 'run', 'sh', '-c', command],
    `Run “${command}” on each commit git checks out, and mark the commit by how it exits: 0 is good, 125 cannot be tested (skipped), anything else up to 127 is bad. About ${plural(steps, 'test')}.`,
    [['sh -c', 'have a shell read the command line as it was typed (git would take it for one word)']],
  );
  b.notice(
    'info',
    `It runs until the first bad commit is found. Stopping it leaves the bisect in progress where it is, to go on by hand or run a command again. What “${command}” prints is in the Git Console; what it does cannot be predicted.`,
  );
  if (!ctx.repo.runner.features.bisectRunChecksCommand)
    b.notice(
      'warning',
      'This git (older than 2.36) takes a command that cannot be found for a bad commit every time: make sure it runs here first.',
    );
}

export async function planBisectStart(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'bisectStart' }>,
  b: PlanBuilder,
) {
  const title = 'Find the commit that introduced a problem';
  b.outcome = 'Started bisecting';
  // A command to decide with, when one was typed (an empty field asks for none).
  const run = (typeof op.run === 'string' && op.run.trim()) || undefined;
  const problem = run === undefined ? undefined : commandProblem(run);
  if (problem) b.block(problem.text, { field: 'run' });
  const bad = op.bad ? await resolveCommit(ctx.repo, op.bad) : undefined;
  if (!bad) {
    b.block(op.bad ? `${op.bad} is not a commit.` : 'Choose a commit that has the problem.', {
      field: 'bad',
      missing: !op.bad,
    });
    return title;
  }
  const good: string[] = [];
  for (const rev of op.good) {
    const sha = rev ? await resolveCommit(ctx.repo, rev) : undefined;
    if (!sha) {
      b.block(rev ? `${rev} is not a commit.` : 'Choose a commit that does not have the problem.', {
        field: 'good',
        missing: !rev,
      });
      return title;
    }
    if (sha === bad || !(await isAncestor(ctx.repo, sha, bad))) {
      b.block(`${short(sha)} must be older than ${short(bad)}: the good commit comes before the bad one.`, {
        field: 'good',
      });
      return title;
    }
    good.push(sha);
  }
  if (good.length === 0) {
    b.block('Choose a commit that does not have the problem.', { field: 'good', missing: true });
    return title;
  }
  if (dirtyCount(ctx.workingTree) > 0)
    b.block('Commit or stash your changes first: bisecting checks out other commits.', { final: true });
  const suspects = await count(ctx.repo, revisions(bad, ...good.map((sha) => `^${sha}`)));
  const steps = Math.max(1, Math.ceil(Math.log2(Math.max(2, suspects))));
  b.command(
    ['bisect', 'start', bad, ...good],
    `Mark ${short(bad)} bad and ${good.length === 1 ? short(good[0]) : plural(good.length, 'commit')} good, then check out the commit halfway between: ${plural(suspects, 'suspect')}, about ${plural(steps, 'test')}.`,
  );
  // One suspect is the first bad commit as it stands: there is nothing left to test.
  if (run && !problem && suspects > 1) {
    planRun(ctx, b, run, steps);
    b.outcome = `Ran “${run}”`;
    b.notice('info', `Stop bisecting returns to ${ctx.head.branch ?? short(ctx.head.sha)}.`);
  } else
    b.notice(
      'info',
      `Test each commit git checks out and mark it Good, Bad or Skip. Stop bisecting returns to ${ctx.head.branch ?? short(ctx.head.sha)}.`,
    );
  return title;
}

export async function planBisectMark(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'bisectMark' }>,
  b: PlanBuilder,
) {
  const commit = op.commit ? await resolveCommit(ctx.repo, op.commit) : ctx.head.sha;
  const label = commit ? short(commit) : (op.commit ?? 'HEAD');
  const title = op.verdict === 'skip' ? `Skip ${label}` : `Mark ${label} ${op.verdict}`;
  if (op.verdict !== 'good' && op.verdict !== 'bad' && op.verdict !== 'skip') {
    b.block(`Unknown bisect verdict: ${String(op.verdict)}.`);
    return title;
  }
  if (ctx.opState.kind !== 'bisect') {
    b.block('No bisect is in progress.');
    return title;
  }
  if (!commit) {
    b.block(`${op.commit ?? 'HEAD'} is not a commit.`);
    return title;
  }
  b.command(
    ['bisect', op.verdict, ...(op.commit ? [commit] : [])],
    op.verdict === 'skip'
      ? `Leave ${label} out (it cannot be tested) and check out another commit.`
      : `${label} is ${op.verdict}: narrow the search and check out the next commit to test.`,
  );
  return title;
}

export function planBisectRun(
  ctx: PlanContext,
  op: Extract<Operation, { kind: 'bisectRun' }>,
  b: PlanBuilder,
) {
  const command = typeof op.command === 'string' ? op.command.trim() : '';
  const title = 'Run a command to decide';
  b.outcome = `Ran “${command}”`;
  const bisect = ctx.opState.kind === 'bisect' ? ctx.opState.bisect : undefined;
  if (!bisect) {
    b.block('No bisect is in progress.', { final: true });
    return title;
  }
  if (bisect.firstBad) {
    b.block(`The first bad commit is found already (${short(bisect.firstBad)}): nothing is left to test.`, {
      final: true,
    });
    return title;
  }
  const problem = commandProblem(command);
  if (problem) {
    b.block(problem.text, { field: 'command', missing: problem.missing });
    return title;
  }
  planRun(ctx, b, command, Math.max(1, bisect.steps));
  return title;
}
