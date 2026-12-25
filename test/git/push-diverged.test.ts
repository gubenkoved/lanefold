import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OperationPlan } from '../../src/shared/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { removeTemp, TestRepo } from '../fixtures/repoBuilder';

describe('a push to a branch with commits this one lacks (real git)', () => {
  let remote: TestRepo;
  let local: TestRepo;
  let otherDir: string;
  let h: OpsHarness;

  beforeEach(async () => {
    remote = await TestRepo.create({ bare: true });
    local = await TestRepo.create();
    await local.commits('one', 'two');
    await local.addRemote('origin', remote);
    await local.git('push', '-q', '-u', 'origin', 'main');
    await local.checkoutNew('topic');
    await local.commits('draft', 'finish');
    await local.git('push', '-q', '-u', 'origin', 'topic');
    otherDir = await mkdtemp(join(tmpdir(), 'lanefold-other-'));
    execFileSync('git', ['clone', '-q', '-b', 'topic', remote.path, join(otherDir, 'clone')], {
      env: { ...process.env, ...local.env },
    });
    h = await openOps(local);
  });

  afterEach(async () => {
    await h.dispose();
    await remote.dispose();
    await removeTemp(otherDir);
  });

  /** Bob, in a clone of their own, pushes a commit on top of what the remote's topic has. */
  function bobPushes(subject: string): string {
    const bob = (...args: string[]) =>
      execFileSync('git', ['-C', join(otherDir, 'clone'), ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...local.env },
      }).trim();
    bob('pull', '-q', '--ff-only');
    bob('commit', '-q', '--allow-empty', '--author', 'Bob <bob@x>', '-m', subject);
    bob('push', '-q', 'origin', 'topic');
    return bob('rev-parse', 'HEAD');
  }

  const amend = (message = 'finish it') => local.git('commit', '-q', '--amend', '-m', message);
  const levels = (plan: OperationPlan) => plan.notices.map(({ level }) => level);
  const plan = (force?: boolean) => h.ops.plan({ kind: 'push', force });

  it('replaces the commits that were rewritten here, and names them', async () => {
    const old = await local.rev('topic');
    await amend();
    const planned = await plan();
    expect(planned.diverged).toMatchObject({
      local: 'topic',
      checkedOut: true,
      remote: 'origin',
      branch: 'topic',
      total: 1,
      unseen: 0,
      ahead: true,
      shared: false,
      way: 'replace',
      commits: [{ sha: old, subject: 'finish', unseen: false }],
    });
    expect(planned.diverged!.from).toBeUndefined();
    // Chosen by the plan itself: nothing has to be planned twice.
    expect(planned).toMatchObject({
      title: 'Force push topic',
      action: 'Force push',
      destructive: true,
      risk: 'Removes commits from the remote',
    });
    expect(planned.blocked).toBeFalsy();
    expect(planned.commands[0]!.args).toEqual([
      'push',
      `--force-with-lease=refs/heads/topic:${old}`,
      'origin',
      'refs/heads/topic:refs/heads/topic',
    ]);
    expect((await h.ops.execute(planned.id)).status).toBe('done');
    expect(await remote.rev('topic')).toBe(await local.rev('topic'));
  });

  it('chooses to pull first when somebody else pushed, and runs no push', async () => {
    const theirs = bobPushes('from Bob');
    await local.commit('mine');
    await h.run({ kind: 'fetch' });
    const planned = await plan();
    expect(planned.diverged).toMatchObject({
      total: 1,
      unseen: 1,
      way: 'pull',
      commits: [{ sha: theirs, subject: 'from Bob', author: 'Bob', unseen: true }],
    });
    expect(planned).toMatchObject({ blocked: true, destructive: false, action: 'Pull first…' });
    // It is a question, not a refusal: nothing is red, and none of it runs.
    expect(levels(planned)).not.toContain('danger');
    expect((await h.ops.execute(planned.id)).status).toBe('refused');
    expect(await remote.rev('topic')).toBe(theirs);
    // Chosen all the same, replacing says what it would throw away.
    const forced = await plan(true);
    expect(forced.diverged!.way).toBe('replace');
    expect(forced.notices.map((n) => n.text).join('\n')).toMatch(/It never was in your topic/);
  });

  it('tells both apart when the branch was rewritten and somebody else pushed', async () => {
    const theirs = bobPushes('from Bob');
    const old = await local.rev('topic');
    await amend();
    await h.run({ kind: 'fetch' });
    const { diverged } = await plan();
    expect(diverged).toMatchObject({ total: 2, unseen: 1, way: 'pull' });
    expect(diverged!.commits.map(({ sha, unseen }) => [sha, unseen])).toEqual([
      [theirs, true],
      [old, false],
    ]);
  });

  it('counts all of them, names three, and those of somebody else first', async () => {
    await local.git('reset', '-q', '--hard', 'main');
    await local.commits('a', 'b', 'c', 'd');
    await local.git('push', '-q', '--force', 'origin', 'topic');
    execFileSync('git', ['-C', join(otherDir, 'clone'), 'fetch', '-q'], { env: { ...process.env } });
    execFileSync('git', ['-C', join(otherDir, 'clone'), 'reset', '-q', '--hard', 'origin/topic']);
    bobPushes('from Bob');
    await local.git('reset', '-q', '--hard', 'main');
    await local.commit('all in one');
    await h.run({ kind: 'fetch' });
    const { diverged } = await plan();
    expect(diverged).toMatchObject({ total: 5, unseen: 1 });
    expect(diverged!.commits.map(({ subject }) => subject)).toEqual(['from Bob', 'd', 'c']);
  });

  it('chooses nothing where git has no record of what the branch had, and says so', async () => {
    await amend();
    await rm(join(local.path, '.git/logs/refs/heads/topic'));
    const planned = await plan();
    expect(planned.diverged).toMatchObject({ total: 1, way: undefined });
    expect(planned.diverged!.unseen).toBeUndefined();
    expect(planned.blocked).toBe(true);
    expect(levels(planned)).not.toContain('danger');
    const text = (await plan(true)).notices.map((n) => n.text).join('\n');
    expect(text).toMatch(/Git keeps no record here of what topic had before/);
    expect(text).not.toMatch(/never w/);
  });

  it('gets by with a record that names a commit git no longer has', async () => {
    await amend();
    const log = join(local.path, '.git/logs/refs/heads/topic');
    const gone = 'dead'.repeat(10);
    await writeFile(log, (await readFile(log, 'utf8')).replace(/^[0-9a-f]+ [0-9a-f]+/, `${gone} ${gone}`));
    expect((await plan()).diverged).toMatchObject({ total: 1, unseen: 0, way: 'replace' });
  });

  it('chooses nothing on a branch that others build on', async () => {
    await local.checkout('main');
    await amend('two, again');
    const planned = await plan();
    expect(planned.diverged).toMatchObject({ unseen: 0, shared: true, way: undefined });
    expect(planned.blocked).toBe(true);
    expect((await plan(true)).blocked).toBeFalsy();
  });

  it('puts the remote branch back when commits were only dropped here', async () => {
    await local.git('reset', '-q', '--hard', 'HEAD~1');
    const tip = await local.rev('topic');
    const planned = await plan();
    expect(planned.diverged).toMatchObject({ total: 1, unseen: 0, ahead: false, way: 'replace' });
    expect(planned.summary).toBe(`Put origin/topic back to ${tip.slice(0, 8)}, where topic is.`);
    expect((await h.ops.execute(planned.id)).status).toBe('done');
    expect(await remote.rev('topic')).toBe(tip);
  });

  it('has nothing to choose when the branch is only behind', async () => {
    bobPushes('from Bob');
    await h.run({ kind: 'fetch' });
    const planned = await plan();
    expect(planned.diverged).toBeUndefined();
    expect(planned.notices[0]!.text).toBe(
      'origin/topic is ahead of topic: nothing to push. Pull to get its 1 commit.',
    );
  });

  it('pulls from the branch it pushes to, which need not be the upstream', async () => {
    const fork = await TestRepo.create({ bare: true });
    try {
      await local.addRemote('fork', fork);
      await local.git('push', '-q', 'fork', 'topic');
      await amend();
      await local.checkout('main');
      const planned = await h.ops.plan({ kind: 'push', branch: 'topic', remote: 'fork' });
      expect(planned.diverged).toMatchObject({ from: 'fork/topic', checkedOut: false, way: 'replace' });
    } finally {
      await fork.dispose();
    }
  });

  it('never overwrites a commit that somebody pushed since the last fetch', async () => {
    await amend();
    const planned = await plan();
    expect(planned.diverged!.way).toBe('replace');
    const theirs = bobPushes('pushed meanwhile');
    const result = await h.ops.execute(planned.id);
    expect(result).toMatchObject({ status: 'failed', errorKind: 'nonFastForward' });
    expect(result.message).toMatch(/changed since your last fetch/);
    expect(await remote.rev('topic')).toBe(theirs);
    // After a fetch, the review names it, and no longer chooses to replace.
    await h.run({ kind: 'fetch' });
    expect((await plan()).diverged).toMatchObject({ total: 2, unseen: 1, way: 'pull' });
  });

  it('keeps the exact commit and lease when it follows an amend', async () => {
    const old = await local.rev('topic');
    const result = await h.run({
      kind: 'commit',
      message: 'finish it',
      allowEmpty: true,
      amend: true,
      pushFrom: { branch: 'topic', head: old },
    });
    const head = result.entry!.after.head!;
    const planned = await h.ops.plan({
      kind: 'push',
      branch: 'topic',
      afterCommit: { head, destination: result.pushDestination! },
    });
    expect(planned.diverged!.way).toBe('replace');
    expect(planned.commands[0]!.args).toEqual([
      'push',
      `--force-with-lease=refs/heads/topic:${old}`,
      'origin',
      `${head}:refs/heads/topic`,
    ]);
    expect((await h.ops.execute(planned.id)).status).toBe('done');
    expect(await remote.rev('topic')).toBe(head);
  });
});
