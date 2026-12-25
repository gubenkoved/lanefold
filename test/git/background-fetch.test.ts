import { execFileSync } from 'node:child_process';
import { chmod } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HarnessPlatform } from '../../dev/harness/platform';
import { Backend } from '../../src/core/backend/backend';
import { BackgroundFetch, fetchQuietly } from '../../src/core/backend/backgroundFetch';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import { GitRunner } from '../../src/core/git/runner';
import { AskpassServer } from '../../src/core/ipc/askpass';
import { RepositoryRegistry } from '../../src/core/repo/registry';
import { Repository } from '../../src/core/repo/repository';
import type { ConsoleEntry } from '../../src/shared/models';
import type { RpcMessage, RpcTransport } from '../../src/shared/rpc';
import { openOps } from '../fixtures/opsHarness';
import { TestRepo, testGitBinary } from '../fixtures/repoBuilder';

const HOUR = 60 * 60_000;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** A web server that answers every request the way `answer` does: git fetches from it over http. */
async function httpServer(
  answer: Parameters<typeof createServer>[1],
): Promise<{ url: string; server: Server }> {
  const server = createServer(answer);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/repo.git`, server };
}

describe('fetching in the background (real git)', () => {
  let remote: TestRepo;
  let local: TestRepo;
  let repo: Repository;
  let log: ConsoleLog;
  let fetcher: BackgroundFetch | undefined;
  const servers: Server[] = [];
  /** How far the fetcher's clock is ahead of the real one. */
  let ahead: number;

  /** The background fetches git ran (or is running) for the local repository. */
  const fetches = (): ConsoleEntry[] => log.history().filter((entry) => entry.label === 'Background fetch');

  /** A commit pushed to the remote's main from a clone elsewhere, with a tag on it if one is named. */
  function pushFromElsewhere(message: string, tag?: string): string {
    const clone = `${remote.path}-clone`;
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=Bob', '-c', 'user.email=bob@x', ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...local.env },
      }).trim();
    git('clone', '-q', remote.path, clone);
    git('-C', clone, 'commit', '-q', '--allow-empty', '-m', message);
    if (tag) git('-C', clone, 'tag', tag);
    git('-C', clone, 'push', '-q', 'origin', 'main', ...(tag ? [tag] : []));
    const pushed = git('-C', clone, 'rev-parse', 'HEAD');
    execFileSync('rm', ['-rf', clone]);
    return pushed;
  }

  function start(quiet: (repo: Repository) => boolean | Promise<boolean> = () => true): BackgroundFetch {
    fetcher = new BackgroundFetch({
      repositories: () => [repo],
      quiet,
      now: () => Date.now() + ahead,
    });
    fetcher.start(HOUR);
    return fetcher;
  }

  beforeEach(async () => {
    ahead = 0;
    log = new ConsoleLog();
    remote = await TestRepo.create({ bare: true });
    // No proxy between git and the servers of these tests.
    local = await TestRepo.create({
      runnerOptions: { listener: log, env: { NO_PROXY: '*', no_proxy: '*' } },
    });
    await local.commits('one', 'two');
    await local.addRemote('origin', remote);
    await local.git('push', '-q', '-u', 'origin', 'main');
    repo = (await Repository.open(local.runner, local.path))!;
  });

  afterEach(async () => {
    fetcher?.dispose();
    fetcher = undefined;
    for (const server of servers.splice(0)) {
      server.closeAllConnections();
      server.close();
    }
    await local.dispose();
    await remote.dispose();
  });

  it('fetches what was last fetched an interval ago, as a background command, and not before', async () => {
    const first = pushFromElsewhere('first');
    const checks = start();
    // Never fetched: due at once.
    await checks.check();
    expect(await local.rev('origin/main')).toBe(first);
    expect(fetches()).toHaveLength(1);
    expect(fetches()[0]).toMatchObject({
      args: ['-c', 'core.askPass=', 'fetch', '--no-tags', 'origin'],
      background: true,
      readOnly: false,
      state: 'ok',
    });

    // Fetched a moment ago: nothing is fetched until an interval has passed.
    const second = pushFromElsewhere('second');
    await checks.check();
    ahead += HOUR / 2;
    await checks.check();
    expect(fetches()).toHaveLength(1);
    expect(await local.rev('origin/main')).toBe(first);
    ahead += HOUR / 2;
    await checks.check();
    expect(fetches()).toHaveLength(2);
    expect(await local.rev('origin/main')).toBe(second);
  });

  it('brings remote branches only, no tags: an Undo still works after it', async () => {
    // Something done here, then a tag and a commit pushed by someone else.
    const { ops, data } = await openOps(local);
    try {
      const plan = await ops.plan({ kind: 'createBranch', name: 'topic', at: 'HEAD' });
      expect((await ops.execute(plan.id)).status).toBe('done');
      const theirs = pushFromElsewhere('released', 'v1.0');
      await start().check();
      expect(await local.rev('origin/main')).toBe(theirs);
      // The tag is on the fetched commit, which git would follow: it is left for a fetch that
      // is asked for.
      expect(await local.git('tag', '--list')).toBe('');
      expect((await ops.undo()).status).toBe('done');
      expect(await local.git('branch', '--list', 'topic')).toBe('');
      await local.git('fetch', '-q', 'origin');
      expect(await local.git('tag', '--list')).toBe('v1.0');
    } finally {
      ops.dispose();
      data.dispose();
    }
  });

  it('counts a fetch by anything else: what git fetched lately is not fetched again', async () => {
    await local.git('fetch', '-q', 'origin');
    pushFromElsewhere('newer');
    await start().check();
    expect(fetches()).toHaveLength(0);
  });

  it('skips a repository where something goes on, and looks again at the next check', async () => {
    const theirs = pushFromElsewhere('incoming');
    let busy = true;
    const asked: string[] = [];
    const checks = start((which) => {
      asked.push(which.id);
      return !busy;
    });
    await checks.check();
    await checks.check();
    expect(asked).toEqual([repo.id, repo.id]);
    expect(fetches()).toHaveLength(0);
    // Over: no interval to wait for.
    busy = false;
    await checks.check();
    expect(await local.rev('origin/main')).toBe(theirs);
  });

  it('fetches a repository once for all its working trees, when none of them is busy', async () => {
    await local.git('worktree', 'add', '-q', '-b', 'side', `${local.path}-side`);
    const side = (await Repository.open(local.runner, `${local.path}-side`))!;
    expect(side.commonDir).toBe(repo.commonDir);
    pushFromElsewhere('incoming');
    let sideBusy = true;
    fetcher = new BackgroundFetch({
      repositories: () => [repo, side],
      quiet: (which) => which !== side || !sideBusy,
    });
    fetcher.start(HOUR);
    await fetcher.check();
    expect(fetches()).toHaveLength(0);
    sideBusy = false;
    await fetcher.check();
    expect(fetches()).toHaveLength(1);
  });

  it('never asks for credentials: it fails quietly, and tries again an interval later', async () => {
    // A remote that wants a user name and password.
    const { url, server } = await httpServer((_request, response) => {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="lanefold"' }).end();
    });
    servers.push(server);
    await local.git('remote', 'set-url', 'origin', url);
    const prompts: string[] = [];
    const askpass = await AskpassServer.start(async ({ prompt }) => {
      prompts.push(prompt);
      return undefined;
    });
    try {
      // As Lanefold runs git: prompts go to its askpass helper.
      const env = askpass.env(
        resolve('src/core/ipc/askpass.sh'),
        resolve('src/core/ipc/askpass-main.cjs'),
        process.execPath,
      );
      const asking = (await Repository.open(
        new GitRunner(await testGitBinary(), {
          listener: log,
          env: { ...local.env, ...env, NO_PROXY: '*', no_proxy: '*' },
        }),
        local.path,
      ))!;
      // A fetch that is asked for does prompt (and fails here: the prompt is cancelled).
      await expect(asking.git(['fetch', 'origin'])).rejects.toThrow();
      expect(prompts).toEqual([`Username for '${new URL(url).origin}': `]);

      // The background fetch asks nobody: not that helper, nor one git's settings name.
      await asking.git(['config', 'core.askPass', resolve('src/core/ipc/askpass.sh')]);
      await expect(fetchQuietly(asking)).rejects.toMatchObject({
        stderr: expect.stringContaining('terminal prompts disabled'),
      });
      expect(prompts).toHaveLength(1);
      expect(fetches().map((entry) => entry.state)).toEqual(['error']);

      // From the schedule it fails without a word, and is not tried again before an interval
      // has passed.
      ahead += HOUR;
      fetcher = new BackgroundFetch({
        repositories: () => [asking],
        quiet: () => true,
        now: () => Date.now() + ahead,
      });
      fetcher.start(HOUR);
      await fetcher.check();
      await fetcher.check();
      expect(fetches().map((entry) => entry.state)).toEqual(['error', 'error']);
      ahead += HOUR;
      await fetcher.check();
      expect(fetches()).toHaveLength(3);
      expect(prompts).toHaveLength(1);
    } finally {
      askpass.dispose();
    }
  });

  it('does not pile up, and makes way for an operation', async () => {
    // A remote that never answers: the fetch hangs.
    const { url, server } = await httpServer(() => undefined);
    servers.push(server);
    await local.git('remote', 'set-url', 'origin', url);
    const checks = start();
    const round = checks.check();
    await expect.poll(() => fetches().map((entry) => entry.state)).toEqual(['running']);
    // Checked again while it runs: no second fetch.
    expect(checks.check()).toBe(round);
    await sleep(50);
    expect(fetches()).toHaveLength(1);

    // An operation starts: the fetch is stopped at once, and none starts until it is over.
    const resume = await checks.makeWay(repo);
    expect(fetches().map((entry) => entry.state)).toEqual(['cancelled']);
    await round;
    await checks.check();
    expect(fetches()).toHaveLength(1);
    // Over: the fetch that was stopped is due again, without waiting an interval.
    resume();
    void checks.check();
    await expect.poll(() => fetches().map((entry) => entry.state)).toEqual(['cancelled', 'running']);
    // Closing the window stops it.
    checks.dispose();
    await expect.poll(() => fetches().map((entry) => entry.state)).toEqual(['cancelled', 'cancelled']);
  });
});

/** A webview as the backend sees it: it only tells what is under review. */
class View implements RpcTransport {
  private handler: ((message: RpcMessage) => void) | undefined;

  send(): void {}

  onMessage(handler: (message: RpcMessage) => void): () => void {
    this.handler = handler;
    return () => (this.handler = undefined);
  }

  reviewing(repoId: string | undefined): void {
    this.handler?.({ kind: 'evt', event: 'ui.reviewing', payload: { repoId } });
  }
}

describe('the backend fetches in the background as the settings ask (real git)', () => {
  let remote: TestRepo;
  let local: TestRepo;
  let log: ConsoleLog;
  let backend: Backend;
  let platform: HarnessPlatform;
  let registry: RepositoryRegistry;
  let view: View;
  let repoId: string;

  const fetches = () => log.history().filter((entry) => entry.label === 'Background fetch');
  /** Long enough for several checks at the interval these tests set (a tenth of a second apart). */
  const severalChecks = () => sleep(450);
  /** Fetch whatever was last fetched more than a few milliseconds ago. */
  const turnOn = () => platform.updateSettings({ fetchInterval: 0.0001 });

  beforeEach(async () => {
    log = new ConsoleLog();
    remote = await TestRepo.create({ bare: true });
    local = await TestRepo.create({ runnerOptions: { listener: log } });
    await local.commits('one', 'two');
    await local.addRemote('origin', remote);
    await local.git('push', '-q', '-u', 'origin', 'main');
    platform = new HarnessPlatform();
    registry = new RepositoryRegistry();
    backend = new Backend({ platform, registry, console: log });
    backend.setGit(local.runner);
    const repo = (await Repository.open(local.runner, local.path))!;
    registry.add(repo);
    repoId = repo.id;
    view = new View();
    backend.connect(view);
  });

  afterEach(async () => {
    backend.dispose();
    await local.dispose();
    await remote.dispose();
  });

  it('opening the log and creating a tag stay local, then a background fetch checks tags once', async () => {
    const calls = new Calls(backend);
    const tags = () => log.history().filter((entry) => entry.label === 'Tags of origin');
    await calls.call('repo.refs', { repoId });
    await local.git('tag', 'v2');
    registry.notifyChange(repoId, ['refs']);
    await calls.call('repo.refs', { repoId });
    await severalChecks();
    expect(tags()).toHaveLength(0);

    // One fetch, then its watcher notification. There is no separate tag schedule.
    platform.updateSettings({ fetchInterval: 0.05 });
    await expect.poll(() => tags().map((entry) => entry.state)).toEqual(['ok']);
    registry.notifyChange(repoId, ['fetchHead']);
    await severalChecks();
    expect(tags()).toHaveLength(1);
    expect(tags()[0]).toMatchObject({ background: true, readOnly: true });
    expect(fetches()).toHaveLength(1);
  });

  it('notes what a fetch brought, for every worktree', async () => {
    const calls = new Calls(backend);
    const theirs = await TestRepo.create();
    const other = `${local.path}-worktree`;
    try {
      await local.git('worktree', 'add', '-q', other);
      const worktree = (await Repository.open(local.runner, other))!;
      registry.add(worktree);
      const told = new Set<string>();
      registry.onDidChangeRepo(({ repo, kinds }) => {
        if (kinds.has('lastFetch')) told.add(repo.id);
      });
      await theirs.addRemote('origin', remote);
      await theirs.git('fetch', '-q', 'origin');
      await theirs.git('reset', '-q', '--hard', 'origin/main');
      const shas = await theirs.commits('three', 'four');
      await theirs.git('push', '-q', 'origin', 'HEAD:main');
      const count = (id: string) => calls.call('repo.lastFetch', { repoId: id });
      expect(await count(worktree.id)).toBe(0);
      turnOn();
      await expect.poll(() => count(worktree.id)).toBe(2);
      // More fetches, which bring nothing, leave it.
      await severalChecks();
      expect(await count(repoId)).toBe(2);
      expect(told).toEqual(new Set([repoId, worktree.id]));
      const found = await calls.call<{ shas: string[] }>('log.search', {
        repoId: worktree.id,
        view: { scope: { type: 'all' } },
        query: { fetched: true },
      });
      expect(new Set(found.shas)).toEqual(new Set(shas));
    } finally {
      await theirs.dispose();
      await local.git('worktree', 'remove', '--force', other);
    }
  });

  it('fetches nothing until the setting turns it on, and stops when it is turned off', async () => {
    await severalChecks();
    expect(fetches()).toHaveLength(0);
    turnOn();
    await expect.poll(() => fetches().length).toBeGreaterThan(0);
    expect(fetches()[0]).toMatchObject({ background: true, cwd: local.path });

    platform.updateSettings({ fetchInterval: 0 });
    await sleep(150);
    const ran = fetches().length;
    await severalChecks();
    expect(fetches()).toHaveLength(ran);
  });

  it('waits while an operation is under review in the repository', async () => {
    view.reviewing(repoId);
    turnOn();
    await severalChecks();
    expect(fetches()).toHaveLength(0);
    // A review of another repository's operation is no reason to wait; nor is one that closed.
    view.reviewing(`${repoId}-other`);
    await expect.poll(() => fetches().length).toBeGreaterThan(0);
  });

  it('waits while git is stopped in the middle of an operation', async () => {
    // A merge stopped on a conflict.
    await local.checkoutNew('side', 'main~1');
    await local.commit('theirs', { files: { 'shared.txt': 'theirs\n' } });
    await local.checkout('main');
    await local.commit('ours', { files: { 'shared.txt': 'ours\n' } });
    await expect(local.git('merge', 'side')).rejects.toThrow();
    turnOn();
    await severalChecks();
    expect(fetches()).toHaveLength(0);
    await local.git('merge', '--abort');
    await expect.poll(() => fetches().length).toBeGreaterThan(0);
  });

  it('is not started while an operation runs', async () => {
    // An operation that takes a while: a commit whose hook waits.
    await local.write('.git/hooks/pre-commit', '#!/bin/sh\nsleep 1\n');
    await chmod(join(local.path, '.git/hooks/pre-commit'), 0o755);
    await local.write('new.txt', 'new\n');
    await local.git('add', 'new.txt');
    const calls = new Calls(backend);
    const plan = await calls.call<{ id: string }>('op.plan', {
      repoId,
      operation: { kind: 'commit', message: 'Slow commit' },
    });
    const running = calls.call<{ status: string }>('op.execute', { repoId, planId: plan.id });
    await sleep(100);
    turnOn();
    await sleep(500);
    expect(fetches()).toHaveLength(0);
    expect((await running).status).toBe('done');
    await expect.poll(() => fetches().length).toBeGreaterThan(0);
  });
});

/** Calls the backend as a webview does. */
class Calls implements RpcTransport {
  private handler: ((message: RpcMessage) => void) | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, (message: RpcMessage) => void>();

  constructor(backend: Backend) {
    backend.connect(this);
  }

  send(message: RpcMessage): void {
    if (message.kind === 'res') this.pending.get(message.id)?.(message);
  }

  onMessage(handler: (message: RpcMessage) => void): () => void {
    this.handler = handler;
    return () => (this.handler = undefined);
  }

  call<T>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise((done, fail) => {
      this.pending.set(id, (message) => {
        if (message.kind !== 'res') return;
        if (message.ok) done(message.result as T);
        else fail(new Error(message.error.message));
      });
      this.handler?.({ kind: 'req', id, method, params });
    });
  }
}
