import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { removeTemp, TestRepo } from '../fixtures/repoBuilder';

describe('a pull that names no mode follows how git is set to pull (real git)', () => {
  let remote: TestRepo;
  let local: TestRepo;
  let otherDir: string;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];

  beforeEach(async () => {
    remote = await TestRepo.create({ bare: true });
    local = await TestRepo.create();
    await local.commits('one', 'two');
    await local.addRemote('origin', remote);
    await local.git('push', '-q', '-u', 'origin', 'main');
    otherDir = await mkdtemp(join(tmpdir(), 'lanefold-other-'));
    ({ ops, run, dispose } = await openOps(local));
  });

  afterEach(async () => {
    await dispose();
    await remote.dispose();
    await removeTemp(otherDir);
  });

  /** A commit pushed to origin/main from another clone, and fetched here. */
  async function incoming(message = 'incoming'): Promise<string> {
    const clone = join(otherDir, 'clone');
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', clone, '-c', 'user.name=Bob', '-c', 'user.email=bob@x', ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...local.env },
      }).trim();
    execFileSync('git', ['clone', '-q', remote.path, clone], { env: { ...process.env, ...local.env } });
    git('commit', '-q', '--allow-empty', '-m', message);
    git('push', '-q', 'origin', 'main');
    await local.git('fetch', '-q', 'origin');
    return git('rev-parse', 'HEAD');
  }

  /** The plan of a pull that names no mode: its command, and what it says of the mode. */
  async function planned() {
    const plan = await ops.plan({ kind: 'pull' });
    return { plan, args: plan.commands[0]?.args, pull: plan.pull };
  }

  it('moves forward only when nothing is set and the branch has nothing of its own', async () => {
    const theirs = await incoming();
    const { plan, args, pull } = await planned();
    expect(args).toEqual(['pull', '--ff-only', '--no-rebase', 'origin', 'refs/heads/main']);
    expect(pull).toEqual({ mode: 'ff-only' });
    expect(plan.destructive).toBe(false);
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await local.rev('main')).toBe(theirs);
  });

  it('suggests a rebase to review first when nothing is set and the branch has commits of its own', async () => {
    await local.commit('mine');
    // Also before anything came in: as of the last fetch, the branch is only ahead.
    expect((await planned()).pull).toEqual({ mode: 'rebase', undecided: true });
    await incoming();
    const { args, pull } = await planned();
    expect(args).toEqual(['pull', '--rebase', '--no-autostash', 'origin', 'refs/heads/main']);
    expect(pull).toEqual({ mode: 'rebase', undecided: true });
  });

  it('rebases as pull.rebase says, without asking; Undo and Redo work', async () => {
    await local.git('config', 'pull.rebase', 'true');
    const mine = await local.commit('mine');
    const theirs = await incoming();
    const { plan, args, pull } = await planned();
    expect(args).toEqual(['pull', '--rebase', '--no-autostash', 'origin', 'refs/heads/main']);
    expect(pull).toEqual({ mode: 'rebase', setting: 'pull.rebase' });
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await local.log('main', '%s')).toEqual(['mine', 'incoming', 'two', 'one']);
    expect(await local.rev('main~1')).toBe(theirs);
    const rebased = await local.rev('main');

    expect((await ops.undo()).status).toBe('done');
    expect(await local.rev('main')).toBe(mine);
    expect((await ops.redo()).status).toBe('done');
    expect(await local.rev('main')).toBe(rebased);
  });

  it('reads every kind of rebase pull.rebase can name as a rebase', async () => {
    await local.commit('mine');
    for (const value of ['merges', 'interactive']) {
      await local.git('config', 'pull.rebase', value);
      const { args, pull } = await planned();
      expect(args).toEqual(['pull', '--rebase', '--no-autostash', 'origin', 'refs/heads/main']);
      expect(pull).toEqual({ mode: 'rebase', setting: 'pull.rebase' });
    }
  });

  it('merges as pull.rebase=false says', async () => {
    await local.git('config', 'pull.rebase', 'false');
    await local.commit('mine');
    const theirs = await incoming();
    const { plan, args, pull } = await planned();
    expect(args).toEqual(['pull', '--no-rebase', '--no-edit', 'origin', 'refs/heads/main']);
    expect(pull).toEqual({ mode: 'merge', setting: 'pull.rebase' });
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await local.rev('main^2')).toBe(theirs);
  });

  it('lets the branch’s own setting win over pull.rebase, for that branch only', async () => {
    await local.git('config', 'pull.rebase', 'false');
    await local.git('config', 'branch.main.rebase', 'true');
    await local.commit('mine');
    expect((await planned()).pull).toEqual({ mode: 'rebase', setting: 'branch.main.rebase' });

    await local.git('config', 'pull.rebase', 'true');
    await local.git('config', 'branch.main.rebase', 'false');
    expect((await planned()).pull).toEqual({ mode: 'merge', setting: 'branch.main.rebase' });

    // Another branch's setting says nothing about this one.
    await local.git('config', '--unset', 'branch.main.rebase');
    await local.git('config', 'branch.topic.rebase', 'false');
    expect((await planned()).pull).toEqual({ mode: 'rebase', setting: 'pull.rebase' });
  });

  it('moves forward only as pull.ff=only says, also where a rebase is set, as git does', async () => {
    await local.git('config', 'pull.ff', 'only');
    await local.git('config', 'pull.rebase', 'true');
    await local.commit('mine');
    const ahead = await planned();
    expect(ahead.args).toEqual(['pull', '--ff-only', '--no-rebase', 'origin', 'refs/heads/main']);
    expect(ahead.pull).toEqual({ mode: 'ff-only', setting: 'pull.ff' });
    expect(ahead.plan.blocked).toBeFalsy();

    // Both sides have commits: it cannot run as set, and says what to choose instead.
    await incoming();
    const diverged = await planned();
    expect(diverged.plan.blocked).toBe(true);
    expect(diverged.plan.impossible).toBeFalsy();
    expect(diverged.plan.notices[0]!.text).toMatch(
      /have diverged \(1 local, 1 incoming\): choose rebase or merge/,
    );
    // git itself refuses the same way.
    await expect(local.git('pull', 'origin', 'main')).rejects.toMatchObject({
      stderr: expect.stringContaining('Not possible to fast-forward'),
    });
  });

  it('does as asked whatever git is set to', async () => {
    await local.git('config', 'pull.rebase', 'true');
    await local.commit('mine');
    const theirs = await incoming();
    const merge = await ops.plan({ kind: 'pull', mode: 'merge' });
    expect(merge.commands[0]!.args).toEqual([
      'pull',
      '--no-rebase',
      '--no-edit',
      'origin',
      'refs/heads/main',
    ]);
    // Chosen, not configured: no setting is named.
    expect(merge.pull).toEqual({ mode: 'merge' });

    // Asked to merge where git is set to move forward only: the merge is made all the same.
    await local.git('config', 'pull.ff', 'only');
    const forced = await ops.plan({ kind: 'pull', mode: 'merge' });
    expect(forced.commands[0]!.args).toEqual([
      'pull',
      '--no-rebase',
      '--ff',
      '--no-edit',
      'origin',
      'refs/heads/main',
    ]);
    expect(forced.pull).toEqual({ mode: 'merge' });
    expect((await ops.execute(forced.id)).status).toBe('done');
    expect(await local.rev('main^2')).toBe(theirs);
  });

  it('reads the settings of every level, and lets a value git does not know decide nothing', async () => {
    await local.git('config', '--global', 'pull.rebase', 'true');
    await local.commit('mine');
    expect((await planned()).pull).toEqual({ mode: 'rebase', setting: 'pull.rebase' });
    // The repository's own setting wins over the global one.
    await local.git('config', 'pull.rebase', 'false');
    expect((await planned()).pull).toEqual({ mode: 'merge', setting: 'pull.rebase' });
    await local.git('config', 'pull.rebase', 'banana');
    expect((await planned()).pull).toEqual({ mode: 'rebase', undecided: true });
  });

  it('runs a configured pull with the harness’s run, like any other', async () => {
    await local.git('config', 'branch.main.rebase', 'false');
    await local.commit('mine');
    await incoming();
    const result = await run({ kind: 'pull' });
    expect(result.status).toBe('done');
    expect(result.message).toBe('Merged 1 commit from origin/main into main.');
  });
});
