import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import type { OperationPlan } from '../../src/shared/operations';
import { pickAll } from '../../src/shared/rewrite';
import { openOps, REBASE_SCRIPT, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

/** A command run after each rebased commit: `git rebase --exec`, and `exec` lines in a todo. */
describe('running a command after each rebased commit (real git)', () => {
  let test: TestRepo;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'] | undefined;
  let c: Record<'one' | 'two' | 'three', string>;

  /** topic (one, two, three) off main, which has moved on (m1). */
  async function topic() {
    test = await TestRepo.create();
    await test.commit('base');
    await test.checkoutNew('topic');
    const one = await test.commit('one', { files: { 'one.txt': 'one\n' } });
    const two = await test.commit('two', { files: { 'two.txt': 'two\n' } });
    const three = await test.commit('three', { files: { 'three.txt': 'three\n' } });
    await test.checkout('main');
    await test.commit('m1', { files: { 'm.txt': 'm1\n' } });
    await test.checkout('topic');
    c = { one, two, three };
    ({ ops, run, dispose } = await openOps(test, { rebaseScript: REBASE_SCRIPT }));
  }

  afterEach(async () => {
    await dispose?.();
    dispose = undefined;
  });

  const texts = (plan: OperationPlan) => plan.notices.map((notice) => notice.text).join('\n');
  /** Writes the subject of the commit it runs after into a file of the git dir (not the work tree). */
  const RECORD = 'git log -1 --format=%s >> .git/ran.log';
  /** Fails after "two" only, until .git/fixed is there. */
  const CHECK = `${RECORD}; test -f .git/fixed || test "$(git log -1 --format=%s)" != two`;
  const ran = () => {
    const file = join(test.path, '.git', 'ran.log');
    return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
  };

  it('runs it after each commit of a plain rebase', async () => {
    await topic();
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', exec: RECORD });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    const args = planned.commands.at(-1)!.args;
    expect(args.slice(args.indexOf('--exec'), args.indexOf('--exec') + 3)).toEqual([
      '--exec',
      RECORD,
      '--reschedule-failed-exec',
    ]);
    expect(args.at(-1)).toBe('main');
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(ran()).toEqual(['one', 'two', 'three']);
    expect(await test.log('HEAD')).toEqual(['three', 'two', 'one', 'm1', 'base']);
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.three);
  });

  it('stops where it fails; once fixed, running it again goes on', async () => {
    await topic();
    const result = await run({ kind: 'rebase', onto: 'main', exec: CHECK });
    expect(result.status).toBe('stopped');
    expect(result.message).toMatch(/failed after [0-9a-f]{8}: the rebase stopped there\./);
    const state = await ops.opState();
    expect(state).toMatchObject({
      kind: 'rebase',
      conflicts: [],
      failedExec: { command: CHECK, rescheduled: true, subject: 'two' },
    });
    expect(state.failedStep).toBeUndefined();
    expect(ran()).toEqual(['one', 'two']);
    // Not fixed: it fails again, and git is where it was.
    const again = await run({ kind: 'continue' });
    expect(again.status).not.toBe('done');
    expect((await ops.opState()).failedExec).toMatchObject({ rescheduled: true, subject: 'two' });
    writeFileSync(join(test.path, '.git', 'fixed'), '');
    const planned = await ops.plan({ kind: 'continue' });
    expect(planned.action).toBe('Run again');
    const done = await ops.execute(planned.id);
    expect(done, done.message).toMatchObject({ status: 'done' });
    expect(ran()).toEqual(['one', 'two', 'two', 'two', 'three']);
    expect(await test.log('HEAD')).toEqual(['three', 'two', 'one', 'm1', 'base']);
    // The whole rebase is one step to undo.
    expect((await ops.undo()).status).toBe('done');
    expect(await test.rev('HEAD')).toBe(c.three);
  });

  it('puts what was changed to fix it into the commit it ran after', async () => {
    await topic();
    // Fails while two.txt says "two".
    const command = '! grep -qx two two.txt 2>/dev/null';
    expect((await run({ kind: 'rebase', onto: 'main', exec: command })).status).toBe('stopped');
    await test.write('two.txt', 'two, fixed\n');
    const planned = await ops.plan({ kind: 'continue' });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.commands.map((cmd) => cmd.args.slice(0, 2).join(' '))).toEqual([
      'add --update',
      'commit --amend',
      'rebase --continue',
    ]);
    const done = await ops.execute(planned.id);
    expect(done, done.message).toMatchObject({ status: 'done' });
    expect(await test.log('HEAD')).toEqual(['three', 'two', 'one', 'm1', 'base']);
    expect(await test.git('show', 'HEAD~1:two.txt')).toBe('two, fixed');
  });

  it('goes on without it for that commit only', async () => {
    await topic();
    expect((await run({ kind: 'rebase', onto: 'main', exec: CHECK })).status).toBe('stopped');
    const planned = await ops.plan({ kind: 'skip' });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.title).toMatch(/^Go on without “/);
    expect(planned.destructive).toBe(false);
    expect(planned.commands.map((cmd) => cmd.args.join(' '))).toEqual([
      'rebase --edit-todo',
      'rebase --continue',
    ]);
    const done = await ops.execute(planned.id);
    expect(done, done.message).toMatchObject({ status: 'done' });
    // Not run again after "two"; run after "three" as planned.
    expect(ran()).toEqual(['one', 'two', 'three']);
    expect(await test.log('HEAD')).toEqual(['three', 'two', 'one', 'm1', 'base']);
  });

  it('runs it after each resulting commit of an arranged rebase, not inside one', async () => {
    await topic();
    const entries = [
      { sha: c.one, action: 'pick' as const },
      { sha: c.two, action: 'fixup' as const },
      { sha: c.three, action: 'reword' as const, message: 'Three, reworded' },
    ];
    const planned = await ops.plan({ kind: 'rewrite', base: null, onto: 'main', entries, exec: RECORD });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.rewrite!.todo.split('\n').map((line) => line.split(' ')[0])).toEqual([
      'pick',
      'fixup',
      'exec',
      'pick',
      'fixup',
      'exec',
      '',
    ]);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(ran()).toEqual(['one', 'Three, reworded']);
    expect(await test.log('HEAD')).toEqual(['Three, reworded', 'one', 'm1', 'base']);
  });

  it('stops an arranged rebase where it fails too, and goes on from there', async () => {
    await topic();
    const range = (await ops.rewriteRange(null, 'main'))!;
    const result = await run({
      kind: 'rewrite',
      base: null,
      onto: 'main',
      entries: pickAll(range.commits),
      exec: CHECK,
    });
    expect(result.status).toBe('stopped');
    expect(await ops.opState()).toMatchObject({
      historyEdit: true,
      failedExec: { command: CHECK, rescheduled: true, subject: 'two' },
    });
    const done = await run({ kind: 'skip' });
    expect(done, done.message).toMatchObject({ status: 'done' });
    expect(ran()).toEqual(['one', 'two', 'three']);
  });

  it('runs it on the commits of a branch that holds its target, which stay as they are', async () => {
    await topic();
    await test.git('rebase', '-q', 'main');
    const head = await test.rev('HEAD');
    const plain = await ops.plan({ kind: 'rebase', onto: 'main' });
    expect(plain.blocked).toBe(true);
    expect(texts(plain)).toMatch(/already contains main: there is nothing to rebase/);
    const planned = await ops.plan({ kind: 'rebase', onto: 'main', exec: RECORD });
    expect(planned.blocked, texts(planned)).toBeFalsy();
    expect(planned.destructive).toBe(false);
    expect(planned.changes).toEqual([]);
    const result = await ops.execute(planned.id);
    expect(result, result.message).toMatchObject({ status: 'done' });
    expect(ran()).toEqual(['one', 'two', 'three']);
    expect(await test.rev('HEAD')).toBe(head);
  });

  it('refuses a command that is empty or more than one line', async () => {
    await topic();
    const empty = await ops.plan({ kind: 'rebase', onto: 'main', exec: '  ' });
    expect(empty.blocked).toBe(true);
    expect(texts(empty)).toMatch(/Type the command to run after each commit/);
    const lines = await ops.plan({ kind: 'rebase', onto: 'main', exec: 'true\nexec rm -rf x' });
    expect(lines.blocked).toBe(true);
    expect(texts(lines)).toMatch(/The command must be one line/);
    const range = (await ops.rewriteRange(null, 'main'))!;
    const arranged = await ops.plan({
      kind: 'rewrite',
      base: null,
      onto: 'main',
      entries: pickAll(range.commits),
      exec: 'true\npick 1234',
    });
    expect(arranged.blocked).toBe(true);
    expect(texts(arranged)).toMatch(/The command must be one line/);
  });
});
