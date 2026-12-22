import { execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RepoOperations } from '../../src/core/ops/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { removeTemp, TestRepo } from '../fixtures/repoBuilder';

describe('pulling from and pushing to another branch, and pushing up to a commit (real git)', () => {
  let remote: TestRepo;
  let local: TestRepo;
  let otherDir: string;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];

  /** Another developer's clone, for pushing from “elsewhere”. */
  const other = (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', join(otherDir, 'clone'), '-c', 'user.name=Bob', '-c', 'user.email=bob@x', ...args],
      { encoding: 'utf8', env: { ...process.env, ...local.env } },
    ).trim();

  /** A commit of `file` pushed to `branch` of the remote from the other clone (created there if new). */
  function pushFromElsewhere(branch: string, message: string, file = `${message}.txt`): string {
    other('checkout', '-q', '-B', branch, branch === 'main' ? 'origin/main' : 'HEAD');
    execFileSync('sh', ['-c', `echo "${message}" > "${join(otherDir, 'clone', file)}"`]);
    other('add', '--', file);
    other('commit', '-qm', message);
    other('push', '-q', 'origin', branch);
    return other('rev-parse', 'HEAD');
  }

  const texts = (plan: { notices: readonly { text: string }[] }) =>
    plan.notices.map((n) => n.text).join('\n');

  beforeEach(async () => {
    remote = await TestRepo.create({ bare: true });
    local = await TestRepo.create();
    await local.commits('one', 'two');
    await local.addRemote('origin', remote);
    await local.git('push', '-q', '-u', 'origin', 'main');
    otherDir = await mkdtemp(join(tmpdir(), 'lanefold-other-'));
    execFileSync('git', ['clone', '-q', remote.path, join(otherDir, 'clone')], {
      env: { ...process.env, ...local.env },
    });
    ({ ops, run, dispose } = await openOps(local));
  });

  afterEach(async () => {
    await dispose();
    await remote.dispose();
    await removeTemp(otherDir);
  });

  describe('pull from another branch', () => {
    it('brings a remote branch into the current one, fetching it first; Undo and Redo work', async () => {
      pushFromElsewhere('feature', 'feature work');
      await run({ kind: 'fetch' });
      // Pushed after the last fetch: the pull fetches it too.
      const newest = pushFromElsewhere('feature', 'more feature work');
      const before = await local.rev('main');

      const plan = await ops.plan({ kind: 'pull', from: 'origin/feature' });
      expect(plan.title).toBe('Pull origin/feature into main');
      expect(plan.commands[0]!.args).toEqual([
        'pull',
        '--ff-only',
        '--no-rebase',
        'origin',
        'refs/heads/feature',
      ]);
      expect(plan.summary).toBe('Fetch origin/feature and bring its new commits into main.');
      expect(texts(plan)).toContain('As of the last fetch, origin/feature has 1 commit main lacks');
      const result = await ops.execute(plan.id);
      expect(result).toMatchObject({
        status: 'done',
        message: 'Fast-forwarded main by 2 commits from origin/feature.',
      });
      expect(await local.rev('main')).toBe(newest);
      // Its upstream is what it was.
      expect(await local.git('rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');

      expect((await ops.undo()).status).toBe('done');
      expect(await local.rev('main')).toBe(before);
      expect((await ops.redo()).status).toBe('done');
      expect(await local.rev('main')).toBe(newest);
    });

    it('merges or rebases as asked, and as git is set to', async () => {
      const theirs = pushFromElsewhere('feature', 'feature work');
      await local.commit('mine');
      await run({ kind: 'fetch' });

      // Nothing says how: another branch is merged in, and the review comes first.
      const suggested = await ops.plan({ kind: 'pull', from: 'origin/feature' });
      expect(suggested.pull).toEqual({ mode: 'merge', undecided: true });
      expect(suggested.destructive).toBe(false);

      await local.git('config', 'pull.rebase', 'false');
      const configured = await ops.plan({ kind: 'pull', from: 'origin/feature' });
      expect(configured.pull).toEqual({ mode: 'merge', setting: 'pull.rebase' });
      expect(configured.commands[0]!.args).toEqual([
        'pull',
        '--no-rebase',
        '--no-edit',
        'origin',
        'refs/heads/feature',
      ]);

      const rebase = await ops.plan({ kind: 'pull', from: 'origin/feature', mode: 'rebase' });
      expect(rebase.commands[0]!.args).toEqual([
        'pull',
        '--rebase',
        '--no-autostash',
        'origin',
        'refs/heads/feature',
      ]);
      expect(rebase).toMatchObject({ destructive: true, risk: 'Rewrites commits' });

      const merged = await run({ kind: 'pull', from: 'origin/feature', mode: 'merge' });
      expect(merged.message).toBe('Merged 1 commit from origin/feature into main.');
      expect(await local.rev('main^2')).toBe(theirs);
    });

    it('says when a rebase moves commits that are on the branch’s upstream already', async () => {
      pushFromElsewhere('feature', 'feature work');
      await local.commit('mine');
      await local.git('push', '-q', 'origin', 'main');
      await run({ kind: 'fetch' });
      const plan = await ops.plan({ kind: 'pull', from: 'origin/feature', mode: 'rebase' });
      expect(texts(plan)).toContain(
        '1 commit that leaves main is already on origin/main. Publishing the result will need a force push',
      );
      // A pull from the upstream itself replays only what the upstream lacks.
      const own = await ops.plan({ kind: 'pull', from: 'origin/main', mode: 'rebase' });
      expect(texts(own)).not.toContain('force push');
    });

    it('predicts the conflicts of a merge or a rebase', async () => {
      pushFromElsewhere('feature', 'theirs', 'shared.txt');
      await local.commit('ours', { files: { 'shared.txt': 'ours\n' } });
      await run({ kind: 'fetch' });
      for (const mode of ['merge', 'rebase'] as const) {
        const plan = await ops.plan({ kind: 'pull', from: 'origin/feature', mode });
        expect(plan.conflicts).toEqual({ predicted: true, files: ['shared.txt'] });
      }
    });

    it('needs no upstream, and refuses a branch that is not there', async () => {
      const theirs = pushFromElsewhere('feature', 'feature work');
      await run({ kind: 'fetch' });
      await local.checkoutNew('topic');
      expect((await ops.plan({ kind: 'pull' })).blocked).toBe(true);
      await run({ kind: 'pull', from: 'origin/feature' });
      expect(await local.rev('topic')).toBe(theirs);

      const missing = await ops.plan({ kind: 'pull', from: 'origin/nope' });
      expect(missing).toMatchObject({
        blocked: true,
        impossible: true,
        title: 'Pull origin/nope into topic',
      });
      expect(missing.notices[0]!.text).toBe('There is no remote branch named origin/nope.');
    });
  });

  describe('push to another branch', () => {
    it('creates a branch on the remote, leaving the upstream alone', async () => {
      await local.commit('three');
      const plan = await ops.plan({ kind: 'push', branch: 'main', to: 'release/1.0' });
      expect(plan.title).toBe('Push main to origin/release/1.0');
      expect(plan.commands[0]!.args).toEqual([
        'push',
        '--force-with-lease=refs/heads/release/1.0:',
        'origin',
        'refs/heads/main:refs/heads/release/1.0',
      ]);
      expect(plan.summary).toBe('Create the branch release/1.0 on origin from main (1 new commit).');
      expect(texts(plan)).toContain('As of the last fetch, origin has no branch named release/1.0');
      expect(texts(plan)).toContain('main keeps its upstream, origin/main');
      expect(plan.changes).toEqual([
        { ref: 'refs/remotes/origin/release/1.0', from: undefined, to: await local.rev('main') },
      ]);
      expect(plan.push).toEqual({ branch: 'main', remote: 'origin', remotes: ['origin'], branches: [] });
      expect(plan.destructive).toBe(false);

      const result = await ops.execute(plan.id);
      expect(result).toMatchObject({
        status: 'done',
        message: 'Published main to origin/release/1.0 (1 commit).',
      });
      expect(await remote.git('rev-parse', 'release/1.0')).toBe(await local.rev('main'));
      expect(await remote.git('rev-parse', 'main')).toBe(await local.rev('main~1'));
      expect(await local.git('rev-parse', '--abbrev-ref', 'main@{upstream}')).toBe('origin/main');
      // A push changes the remote: nothing to undo.
      expect(ops.undoInfo.undo).toBeUndefined();
    });

    it('refuses to create a branch the remote got meanwhile', async () => {
      // Pushed by someone else, and not fetched here: as far as is known, the name is free.
      const theirs = pushFromElsewhere('release/1.0', 'their release');
      await local.commit('three');
      const plan = await ops.plan({ kind: 'push', branch: 'main', to: 'release/1.0' });
      expect(plan.summary).toMatch(/^Create the branch release\/1\.0 on origin/);
      const result = await ops.execute(plan.id);
      expect(result.status).toBe('failed');
      expect(result.message).toMatch(/changed since your last fetch/);
      expect(await remote.git('rev-parse', 'release/1.0')).toBe(theirs);
    });

    it('moves a branch that is there forward', async () => {
      await local.git('push', '-q', 'origin', 'main:staging');
      await local.commits('three', 'four');
      const plan = await ops.plan({ kind: 'push', branch: 'main', to: 'staging' });
      expect(plan.commands[0]!.args).toEqual(['push', 'origin', 'refs/heads/main:refs/heads/staging']);
      expect(plan.summary).toBe('Move the branch staging on origin to where main is (2 new commits).');
      expect(texts(plan)).toContain('origin/staging exists: it moves forward by 2 commits.');
      expect(plan.changes).toEqual([
        {
          ref: 'refs/remotes/origin/staging',
          from: await local.rev('main~2'),
          to: await local.rev('main'),
        },
      ]);
      const result = await ops.execute(plan.id);
      expect(result).toMatchObject({ status: 'done', message: 'Pushed main to origin/staging (2 commits).' });
      expect(await remote.git('rev-parse', 'staging')).toBe(await local.rev('main'));
    });

    it('replaces a branch that has other commits only when forced, with a lease', async () => {
      const theirs = pushFromElsewhere('staging', 'their staging work');
      await local.commit('three');
      await run({ kind: 'fetch' });

      const refused = await ops.plan({ kind: 'push', branch: 'main', to: 'staging' });
      expect(refused.blocked).toBe(true);
      expect(refused.notices[0]!.text).toBe(
        'origin/staging has 1 commit that main lacks, so the push would be rejected. A force push (with lease) replaces it.',
      );

      const forced = await ops.plan({ kind: 'push', branch: 'main', to: 'staging', force: true });
      expect(forced).toMatchObject({
        title: 'Force push main to origin/staging',
        destructive: true,
        risk: 'Removes commits from the remote',
      });
      expect(forced.blocked).toBeFalsy();
      expect(forced.commands[0]!.args).toEqual([
        'push',
        `--force-with-lease=refs/heads/staging:${theirs}`,
        'origin',
        'refs/heads/main:refs/heads/staging',
      ]);
      expect(texts(forced)).toMatch(/1 commit on origin\/staging will be removed from the remote/);

      // Someone pushes to it while the review is open: the lease refuses, and nothing is lost.
      const newest = pushFromElsewhere('staging', 'pushed while I was looking');
      const stale = await ops.execute(forced.id);
      expect(stale.status).toBe('failed');
      expect(stale.message).toMatch(/changed since your last fetch/);
      expect(await remote.git('rev-parse', 'staging')).toBe(newest);

      await run({ kind: 'fetch' });
      const result = await run({ kind: 'push', branch: 'main', to: 'staging', force: true });
      expect(result.message).toBe(
        'Replaced origin/staging with main: 1 commit pushed, 2 commits taken off the remote.',
      );
      expect(await remote.git('rev-parse', 'staging')).toBe(await local.rev('main'));
    });

    it('makes it the upstream only when asked', async () => {
      await local.checkoutNew('topic');
      await local.commit('topic work');
      const plain = await ops.plan({ kind: 'push', to: 'shared/topic' });
      expect(plain.commands[0]!.args).not.toContain('--set-upstream');
      expect(texts(plain)).toContain('topic still has no upstream after this.');

      const tracked = await ops.plan({ kind: 'push', to: 'shared/topic', setUpstream: true });
      expect(tracked.commands[0]!.args).toEqual([
        'push',
        '--set-upstream',
        '--force-with-lease=refs/heads/shared/topic:',
        'origin',
        'refs/heads/topic:refs/heads/shared/topic',
      ]);
      expect((await ops.execute(tracked.id)).status).toBe('done');
      expect(await local.git('rev-parse', '--abbrev-ref', 'topic@{upstream}')).toBe('origin/shared/topic');
    });

    it('asks for a name that can be a branch’s, and offers the remote’s branches as it is typed', async () => {
      await local.git('push', '-q', 'origin', 'main:staging', 'main:stable');
      const empty = await ops.plan({ kind: 'push', branch: 'main', to: '' });
      expect(empty).toMatchObject({ blocked: true, title: 'Push main to another branch' });
      expect(empty.impossible).toBeFalsy();
      expect(empty.notices[0]).toMatchObject({
        text: 'Name the branch on origin to push main to.',
        field: 'to',
        missing: true,
      });
      expect(empty.push?.branches).toEqual(['main', 'stable', 'staging']);

      const typed = await ops.plan({ kind: 'push', branch: 'main', to: 'sta' });
      expect(typed.push?.branches).toEqual(['stable', 'staging']);

      for (const to of ['two words', '-option', 'a..b', 'ends.lock']) {
        const invalid = await ops.plan({ kind: 'push', branch: 'main', to });
        expect(invalid.blocked, to).toBe(true);
        expect(invalid.notices[0], to).toMatchObject({ field: 'to' });
        expect(invalid.notices[0]!.missing, to).toBeFalsy();
      }
    });

    it('goes to the remote chosen', async () => {
      const fork = await TestRepo.create({ bare: true });
      try {
        await local.addRemote('fork', fork);
        const plan = await ops.plan({ kind: 'push', branch: 'main', remote: 'fork', to: 'proposal' });
        expect(plan.title).toBe('Push main to fork/proposal');
        expect(plan.push).toMatchObject({ remote: 'fork', remotes: ['fork', 'origin'] });
        expect((await ops.execute(plan.id)).status).toBe('done');
        expect(await fork.git('rev-parse', 'proposal')).toBe(await local.rev('main'));
      } finally {
        await fork.dispose();
      }
    });
  });

  describe('push up to a commit', () => {
    it('pushes the commits up to it and keeps the newer ones local', async () => {
      const [, second] = await local.commits('three', 'four', 'five');
      const plan = await ops.plan({ kind: 'push', upTo: second! });
      expect(plan.title).toBe('Push main up to “four”');
      expect(plan.commands[0]!.args).toEqual(['push', 'origin', `${second}:refs/heads/main`]);
      expect(plan.summary).toBe(
        `Send 2 commits of main, up to ${second!.slice(0, 8)}, to origin/main. 1 newer commit stays local.`,
      );
      expect(plan.changes).toEqual([
        { ref: 'refs/remotes/origin/main', from: await local.rev('main~3'), to: second },
      ]);

      const result = await ops.execute(plan.id);
      expect(result).toMatchObject({
        status: 'done',
        message: `Pushed main to origin, up to ${second!.slice(0, 8)} (2 commits). 1 newer commit stays local.`,
      });
      expect(await remote.git('rev-parse', 'main')).toBe(second);
      expect(await local.rev('origin/main')).toBe(second);
      expect(await local.log('main', '%s')).toEqual(['five', 'four', 'three', 'two', 'one']);
      expect(ops.undoInfo.undo).toBeUndefined();
    });

    it('goes to the upstream under the name it has there, and sets no upstream', async () => {
      await local.checkoutNew('topic');
      const [first] = await local.commits('topic one', 'topic two');
      await local.git('push', '-q', 'origin', 'main:feature');
      await local.git('branch', '-q', '--set-upstream-to=origin/feature', 'topic');
      // Asking for an upstream changes nothing here: a commit is pushed, not the branch.
      const plan = await ops.plan({ kind: 'push', upTo: first!, setUpstream: true });
      expect(plan.commands[0]!.args).toEqual(['push', 'origin', `${first}:refs/heads/feature`]);
      expect((await ops.execute(plan.id)).status).toBe('done');
      expect(await remote.git('rev-parse', 'feature')).toBe(first);
    });

    it('refuses a commit that is not the branch’s, or that the remote has already', async () => {
      await local.checkoutNew('side');
      const stray = await local.commit('on the side');
      await local.checkout('main');
      await local.commit('three');

      const foreign = await ops.plan({ kind: 'push', upTo: stray });
      expect(foreign).toMatchObject({ blocked: true, impossible: true });
      expect(foreign.notices[0]!.text).toBe(`${stray.slice(0, 8)} is not a commit of main.`);

      const pushed = await local.rev('main~1');
      const already = await ops.plan({ kind: 'push', upTo: pushed });
      expect(already.blocked).toBe(true);
      expect(already.notices[0]!.text).toBe(
        `origin/main already has ${pushed.slice(0, 8)} and the commits before it.`,
      );

      expect((await ops.plan({ kind: 'push', upTo: 'no-such-commit' })).notices[0]!.text).toBe(
        'no-such-commit is not a commit.',
      );
    });
  });
});
