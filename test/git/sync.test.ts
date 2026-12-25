import { request as httpRequest, type ClientRequest } from 'node:http';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GitRunner } from '../../src/core/git/runner';
import { AskpassServer, askpassKind } from '../../src/core/ipc/askpass';
import type { RepoOperations } from '../../src/core/ops/operations';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { BOB, removeTemp, testGitBinary, TestRepo } from '../fixtures/repoBuilder';

describe('fetch, pull and push (real git)', () => {
  let remote: TestRepo;
  let local: TestRepo;
  let otherDir: string;
  let ops: RepoOperations;
  let run: OpsHarness['run'];
  let dispose: OpsHarness['dispose'];

  /** Another developer's clone, for pushing from "elsewhere". */
  const other = (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', join(otherDir, 'clone'), '-c', 'user.name=Bob', '-c', 'user.email=bob@x', ...args],
      {
        encoding: 'utf8',
        env: { ...process.env, ...local.env },
      },
    ).trim();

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

  /** Another commit pushed to origin/main from the other clone. */
  function pushFromElsewhere(message: string, file = 'elsewhere.txt'): string {
    execFileSync('sh', ['-c', `echo "${message}" >> "${join(otherDir, 'clone', file)}"`]);
    other('add', file);
    other('commit', '-qm', message);
    other('push', '-q', 'origin', 'main');
    return other('rev-parse', 'HEAD');
  }

  async function commitToPush(amend = false) {
    const branch = 'main';
    const result = await run({
      kind: 'commit',
      message: 'Release notes',
      allowEmpty: true,
      amend,
      pushFrom: { branch, head: await local.rev('HEAD') },
    });
    expect(result.status).toBe('done');
    expect(result.pushDestination).toBeTruthy();
    return {
      kind: 'push' as const,
      branch,
      afterCommit: { head: result.entry!.after.head!, destination: result.pushDestination! },
    };
  }

  it.each([
    ['origin', 'origin/branches'],
    ['team/ci', 'team/ci'],
  ])(
    'pushes to and pulls from the server branch on %s, independently of the tracking name',
    async (name, prefix) => {
      if (name !== 'origin') await local.git('remote', 'rename', 'origin', name);
      await local.git('config', `remote.${name}.fetch`, `+refs/heads/*:refs/remotes/${prefix}/*`);
      await local.git('fetch', '-q', name);
      const before = await remote.rev('main');
      const tip = await local.commit('mine');
      const plan = await ops.plan({ kind: 'push' });
      expect(plan.blocked).toBeFalsy();
      const result = await ops.execute(plan.id);
      expect(await remote.git('for-each-ref', '--format=%(refname)', 'refs/heads')).toBe('refs/heads/main');
      expect(await remote.rev('main')).toBe(tip);
      expect(await remote.rev('main^')).toBe(before);
      expect(result.message).toBe(`Pushed main to ${name} (1 commit).`);
      other('pull', '-q', '--ff-only');
      const theirs = pushFromElsewhere('incoming');
      expect((await run({ kind: 'pull' })).message).toBe(
        `Fast-forwarded main by 1 commit from ${name}/main.`,
      );
      expect(await local.rev('main')).toBe(theirs);
      const push = await commitToPush();
      expect((await run(push)).status).toBe('done');
      expect(await remote.rev('main')).toBe(push.afterCommit.head);
    },
  );

  it('uses the fetched tip for a renamed server branch, including suggestions, a lease and explicit pull', async () => {
    await local.git('config', 'remote.origin.fetch', '+refs/heads/review/*:refs/remotes/cache/*');
    await local.git('push', '-q', '-u', 'origin', 'main:refs/heads/review/maps');
    const before = await remote.rev('review/maps');
    const mine = await local.commit('mine');
    const plan = await ops.plan({ kind: 'push', to: 'review/maps', force: true });
    expect(plan.push?.branches).toEqual(['review/maps']);
    expect(plan.commands[0]?.args).toContain(`--force-with-lease=refs/heads/review/maps:${before}`);
    expect((await run({ kind: 'push' })).message).toBe('Pushed main to origin/review/maps (1 commit).');
    expect(await remote.rev('review/maps')).toBe(mine);
    await local.git('reset', '--hard', 'HEAD^');
    expect((await run({ kind: 'pull', from: 'cache/maps' })).message).toBe(
      'Fast-forwarded main by 1 commit from origin/review/maps.',
    );
    expect(await local.rev('main')).toBe(mine);
  });

  it('pins the reviewed destination even when a configured push refspec redirects a bare branch name', async () => {
    await local.git('config', 'remote.origin.push', 'refs/heads/main:refs/heads/another');
    const mine = await local.commit('mine');
    await run({ kind: 'push' });
    expect(await remote.rev('main')).toBe(mine);
    expect(await remote.git('branch', '--list', 'another')).toBe('');
  });

  it('does not guess between conflicting mappings or fall back to publishing an unresolved upstream', async () => {
    await local.commit('mine');
    await local.git('config', '--add', 'remote.origin.fetch', '+refs/heads/other:refs/remotes/origin/main');
    expect((await ops.plan({ kind: 'pull', from: 'origin/main' })).blocked).toBe(true);
    expect((await ops.plan({ kind: 'push', force: true })).blocked).toBe(true);
    await local.git('config', '--unset-all', 'remote.origin.fetch');
    expect((await ops.plan({ kind: 'push' })).blocked).toBe(true);
  });

  it('refuses changed fetch settings between review and execution', async () => {
    const before = await remote.rev('main');
    await local.commit('mine');
    const push = await ops.plan({ kind: 'push' });
    const pull = await ops.plan({ kind: 'pull', from: 'origin/main' });
    await local.git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/elsewhere/*');
    for (const plan of [push, pull])
      expect(await ops.execute(plan.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
    expect(await remote.rev('main')).toBe(before);
  });

  it('Commit & Push refuses a new tip or a different checkout even at the same commit', async () => {
    const before = await remote.rev('main');
    const push = await commitToPush(true);
    await local.checkoutNew('second');
    expect((await ops.plan(push)).blocked).toBe(true);
    await local.checkout('main');
    await local.commit('Later work');
    expect((await ops.plan(push)).blocked).toBe(true);
    expect(await remote.rev('main')).toBe(before);
  });

  it('Commit & Push checks the effective destination both before planning and before executing the push', async () => {
    const push = await commitToPush();
    const planned = await ops.plan(push);
    expect(planned.blocked).toBeFalsy();
    const before = await remote.rev('main');
    await local.git('remote', 'set-url', '--push', 'origin', join(otherDir, 'clone'));
    expect((await ops.plan(push)).blocked).toBe(true);
    expect(await ops.execute(planned.id)).toMatchObject({ status: 'refused', errorKind: 'stale' });
    expect(await remote.rev('main')).toBe(before);
  });

  it('Commit & Push refuses a destination changed by a commit hook', async () => {
    const hook = join(local.path, '.git', 'hooks', 'pre-commit');
    await local.write(
      '.git/hooks/pre-commit',
      '#!/bin/sh\ngit config branch.main.merge refs/heads/another\n',
    );
    await chmod(hook, 0o755);
    const push = await commitToPush();
    expect((await ops.plan(push)).blocked).toBe(true);
  });

  it('Commit & Push does not offer a follow-up when a post-commit hook moves HEAD', async () => {
    const hook = join(local.path, '.git', 'hooks', 'post-commit');
    await local.write(
      '.git/hooks/post-commit',
      '#!/bin/sh\ngit -c core.hooksPath=/dev/null commit -q --allow-empty -m "Later work"\n',
    );
    await chmod(hook, 0o755);
    const result = await run({
      kind: 'commit',
      message: 'My commit',
      allowEmpty: true,
      pushFrom: { branch: 'main', head: await local.rev('HEAD') },
    });
    expect(await local.git('log', '-1', '--format=%s')).toBe('Later work');
    expect(result.pushDestination).toBeUndefined();
  });

  it('pushes the current branch when a tag shares its name on both sides', async () => {
    const tag = 'refs/tags/main';
    const branch = 'refs/heads/main';
    await local.git('tag', '-a', 'main', '-m', 'old snapshot', 'HEAD~1');
    await local.git('push', '-q', 'origin', tag + ':' + tag);
    const original = await remote.rev(tag);
    const tip = await local.commit('new work');
    const plan = await ops.plan({ kind: 'push' });
    expect(plan.title).toBe('Push main');
    expect(plan.commands[0]!.args).toEqual(['push', 'origin', branch + ':' + branch]);
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await remote.rev(branch)).toBe(tip);
    expect(await remote.rev(tag)).toBe(original);
    expect(await local.rev(tag)).toBe(original);
  });

  it('publishes a new branch and sets its upstream; pushes are not undoable', async () => {
    await local.checkoutNew('topic');
    await local.commit('topic work');
    const plan = await ops.plan({ kind: 'push' });
    expect(plan.commands[0]!.args).toEqual([
      'push',
      '--set-upstream',
      'origin',
      'refs/heads/topic:refs/heads/topic',
    ]);
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await remote.git('rev-parse', 'topic')).toBe(await local.rev('topic'));
    expect(await local.git('rev-parse', '--abbrev-ref', 'topic@{upstream}')).toBe('origin/topic');
    expect(ops.undoInfo.undo).toBeUndefined();
  });

  it('skips the local pre-push hook once, without bypassing the receiving hook or losing the lease', async () => {
    const before = await remote.rev('main');
    const tip = await local.commit('ready');
    await local.git('tag', '-a', 'v1', '-m', 'Version 1');
    await local.write('.git/hooks/pre-push', '#!/bin/sh\nexit 1\n');
    await chmod(join(local.path, '.git/hooks/pre-push'), 0o755);
    const push = async () => ops.execute((await ops.plan({ kind: 'push' })).id);
    expect((await push()).status).toBe('failed');
    expect(await remote.rev('main')).toBe(before);

    await remote.write('hooks/pre-receive', '#!/bin/sh\nexit 1\n');
    await chmod(join(remote.path, 'hooks/pre-receive'), 0o755);
    const options = { kind: 'push', noVerify: true, force: true, tags: true } as const;
    const plan = await ops.plan(options);
    expect(plan.commands[0]!.args).toEqual([
      'push',
      `--force-with-lease=refs/heads/main:${before}`,
      '--follow-tags',
      '--no-verify',
      'origin',
      'refs/heads/main:refs/heads/main',
    ]);
    expect(plan.notices).toContainEqual({
      level: 'warning',
      text: expect.stringContaining('Server checks still apply'),
    });
    expect((await ops.execute(plan.id)).status).toBe('failed');
    expect(await remote.rev('main')).toBe(before);
    await remote.remove('hooks/pre-receive');
    await run(options);
    expect(await remote.rev('main')).toBe(tip);
    expect(await remote.git('tag', '--list')).toBe('v1');
    await local.commit('later');
    expect((await push()).status).toBe('failed');
    expect(await remote.rev('main')).toBe(tip);
  });

  it('refuses a push the remote would reject, and force-pushes with a lease', async () => {
    const theirs = pushFromElsewhere('their change');
    await local.commit('my change');
    await run({ kind: 'fetch' });
    const refused = await ops.plan({ kind: 'push' });
    expect((await ops.plan({ kind: 'push', noVerify: true })).blocked).toBe(true);
    expect(refused.blocked).toBe(true);
    // On main nothing is chosen, not even though the commit is somebody else's.
    expect(refused.diverged).toMatchObject({ total: 1, unseen: 1, shared: true, way: undefined });
    expect((await ops.execute(refused.id)).status).toBe('refused');

    const forced = await ops.plan({ kind: 'push', force: true });
    expect(forced.blocked).toBeFalsy();
    expect(forced.destructive).toBe(true);
    expect(forced.commands[0]!.args).toEqual([
      'push',
      `--force-with-lease=refs/heads/main:${theirs}`,
      'origin',
      'refs/heads/main:refs/heads/main',
    ]);
    // Their commit came with a fetch and was never in main: the plan says so.
    expect(forced.notices.map((n) => n.text).join('\n')).toMatch(/never was in your main/);
    expect((await ops.execute(forced.id)).status).toBe('done');
    expect(await remote.git('rev-parse', 'main')).toBe(await local.rev('main'));
  });

  it('a force push fails safely when the remote moved since the last fetch', async () => {
    pushFromElsewhere('first');
    await local.commit('mine');
    await run({ kind: 'fetch' });
    const forced = await ops.plan({ kind: 'push', force: true });
    const newest = pushFromElsewhere('pushed while I was looking');
    const result = await ops.execute(forced.id);
    expect(result.status).toBe('failed');
    expect(result.message).toMatch(/changed since your last fetch/);
    expect(await remote.git('rev-parse', 'main')).toBe(newest);
  });

  it('pulls fast-forward, and Undo goes back', async () => {
    const before = await local.rev('main');
    const theirs = pushFromElsewhere('incoming');
    const plan = await ops.plan({ kind: 'pull', mode: 'ff-only' });
    expect(plan.commands[0]!.args).toEqual(['pull', '--ff-only', '--no-rebase', 'origin', 'refs/heads/main']);
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await local.rev('main')).toBe(theirs);
    expect((await ops.undo()).status).toBe('done');
    expect(await local.rev('main')).toBe(before);
  });

  it('pulls with rebase over local commits', async () => {
    pushFromElsewhere('incoming', 'theirs.txt');
    await local.commit('local work', { author: BOB });
    await run({ kind: 'fetch' });
    const plan = await ops.plan({ kind: 'pull', mode: 'rebase' });
    expect(plan.destructive).toBe(true);
    expect((await ops.execute(plan.id)).status).toBe('done');
    expect(await local.log('main', '%s')).toEqual(['local work', 'incoming', 'two', 'one']);
    expect(await local.git('rev-parse', 'HEAD~1')).toBe(await local.git('rev-parse', 'origin/main'));
  });

  it('pushes one tag or all tags, and deletes a tag from the remote (keeping it locally)', async () => {
    await local.git('tag', 'v1');
    await local.git('tag', '-a', 'v2', '-m', 'Version 2');
    const one = await ops.plan({ kind: 'pushTag', name: 'v1' });
    expect(one.commands[0]!.args).toEqual(['push', 'origin', 'refs/tags/v1']);
    expect((await ops.execute(one.id)).status).toBe('done');
    expect(await remote.git('tag', '--list')).toBe('v1');

    await run({ kind: 'pushTag' });
    expect((await remote.git('tag', '--list')).split('\n')).toEqual(['v1', 'v2']);

    const remove = await ops.plan({ kind: 'deleteRemoteTag', name: 'v1', remote: 'origin' });
    expect(remove.destructive).toBe(true);
    expect(remove.commands[0]!.args).toEqual(['push', 'origin', '--delete', 'refs/tags/v1']);
    await ops.execute(remove.id);
    expect(await remote.git('tag', '--list')).toBe('v2');
    expect(await local.git('tag', '--list')).toBe('v1\nv2');
    expect(ops.undoInfo.undo).toBeUndefined();

    expect((await ops.plan({ kind: 'pushTag', name: 'nope' })).blocked).toBe(true);
  });

  it('fetch --prune forgets remote branches deleted on the remote', async () => {
    other('push', '-q', 'origin', 'HEAD:refs/heads/short-lived');
    await run({ kind: 'fetch' });
    expect(await local.git('branch', '-r')).toContain('origin/short-lived');
    other('push', '-q', 'origin', '--delete', 'short-lived');
    const plan = await ops.plan({ kind: 'fetch', prune: true });
    expect(plan.commands[0]!.args).toEqual(['fetch', '--prune', 'origin']);
    await ops.execute(plan.id);
    expect(await local.git('branch', '-r')).not.toContain('short-lived');
  });
});

describe('credential prompts (askpass bridge)', () => {
  it('classifies prompts', () => {
    expect(askpassKind("Username for 'https://github.com': ")).toBe('username');
    expect(askpassKind("Password for 'https://alice@github.com': ")).toBe('password');
    expect(askpassKind("Enter passphrase for key '/home/a/.ssh/id_ed25519': ")).toBe('passphrase');
    expect(askpassKind('Are you sure you want to continue connecting (yes/no/[fingerprint])? ')).toBe(
      'confirm',
    );
  });

  it('answers git’s credential prompts through the helper script, and cancels cleanly', async () => {
    const prompts: string[] = [];
    let cancel = false;
    const server = await AskpassServer.start(async ({ prompt, kind }) => {
      prompts.push(prompt);
      if (cancel) return undefined;
      return kind === 'username' ? 'alice' : 's3cret';
    });
    const test = await TestRepo.create();
    try {
      const env = server.env(
        resolve('src/core/ipc/askpass.sh'),
        resolve('src/core/ipc/askpass-main.cjs'),
        process.execPath,
      );
      const runner = new GitRunner(await testGitBinary(), { env: { ...test.env, ...env } });
      const fill = (okExitCodes?: number[]) =>
        runner.run({
          cwd: test.path,
          args: ['credential', 'fill'],
          stdin: 'protocol=https\nhost=example.com\n\n',
          okExitCodes,
        });
      const { stdout } = await fill();
      expect(stdout).toContain('username=alice');
      expect(stdout).toContain('password=s3cret');
      expect(prompts).toEqual([
        "Username for 'https://example.com': ",
        "Password for 'https://alice@example.com': ",
      ]);
      cancel = true;
      const cancelled = await fill([0, 128]);
      expect(cancelled.exitCode).toBe(128);
    } finally {
      server.dispose();
      await test.dispose();
    }
  });

  it('answers only processes that know its token, and drops a prompt whose asker went away', async () => {
    let aborted = false;
    const server = await AskpassServer.start(
      (_request, signal) =>
        new Promise((resolveAnswer) => {
          signal.addEventListener('abort', () => {
            aborted = true;
            resolveAnswer(undefined);
          });
        }),
    );
    try {
      const post = (token: string | undefined) =>
        new Promise<{ status: number; request: ClientRequest }>((done, fail) => {
          const request = httpRequest(
            {
              socketPath: server.handle,
              path: '/',
              method: 'POST',
              headers: token ? { 'X-Lanefold-Token': token } : {},
            },
            (response) => done({ status: response.statusCode ?? 0, request }),
          );
          request.on('error', fail);
          request.end(JSON.stringify({ prompt: 'Password: ' }));
          if (token) setTimeout(() => request.destroy(), 100);
        });
      expect((await post(undefined)).status).toBe(403);
      expect((await post('not-the-token')).status).toBe(403);
      // With the token, the prompt waits for an answer; the client hanging up cancels it.
      const token = server.env('', '', '').LANEFOLD_ASKPASS_TOKEN!;
      await post(token).catch(() => undefined);
      await expect.poll(() => aborted).toBe(true);
    } finally {
      server.dispose();
    }
  });
});
