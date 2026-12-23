import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConsoleLog } from '../../src/core/console/consoleLog';
import type { FetchUpdate } from '../../src/core/ops/fetchTracker';
import { heldRemote, type HeldRemote } from '../fixtures/heldRemote';
import { openOps, type OpsHarness } from '../fixtures/opsHarness';
import { TestRepo } from '../fixtures/repoBuilder';

describe('how far a fetch is (real git)', () => {
  let origin: TestRepo;
  let local: TestRepo;
  let log: ConsoleLog;
  let remote: HeldRemote;
  let harness: OpsHarness;
  let updates: FetchUpdate[];

  const stages = () => updates.map(({ fetching }) => fetching?.stage);
  const fetchEntry = () => log.history().find((entry) => entry.args[0] === 'fetch');

  beforeEach(async () => {
    origin = await TestRepo.create();
    // Nothing git could compress, and over 100 objects (fewer are unpacked as they arrive).
    const files = Object.fromEntries(
      Array.from({ length: 150 }, (_, i) => [`data-${i}.txt`, randomBytes(2000).toString('hex')]),
    );
    await origin.commit('data', { files });
    remote = await heldRemote(origin.path);
    log = new ConsoleLog();
    // No proxy between git and the server.
    local = await TestRepo.create({
      runnerOptions: { listener: log, env: { NO_PROXY: '*', no_proxy: '*' } },
    });
    await local.commit('mine');
    harness = await openOps(local);
    updates = [];
    harness.ops.onDidFetch((update) => updates.push(update));
  });

  afterEach(async () => {
    remote.close();
    await harness.dispose();
    await origin.dispose();
  });

  it('says which remote it is and how much arrived, while a remote is added and fetched', async () => {
    const { ops, run } = harness;
    const running = run({ kind: 'addRemote', name: 'big', url: remote.url, fetch: true });
    // Half of the pack is here, and git waits for the rest.
    await expect.poll(() => ops.fetching?.stage).toBe('receiving');
    await expect.poll(() => ops.fetching?.percent).toBeGreaterThan(20);
    expect(ops.fetching).toMatchObject({ remote: 'big' });
    expect(ops.fetching!.percent).toBeLessThan(80);
    // The remote is there already, and whoever listens was told.
    expect(await local.git('remote')).toBe('big');
    expect(updates[0]).toMatchObject({ remoteAdded: true, fetching: { remote: 'big', stage: 'starting' } });

    remote.release();
    expect(await running).toMatchObject({ status: 'done', message: 'Fetched 1 remote branch.' });
    expect(ops.fetching).toBeUndefined();
    expect(stages().at(-1)).toBeUndefined();
    expect(updates.filter((update) => update.remoteAdded)).toHaveLength(1);
    // What the console shows is the command that was reviewed, and what it says without progress.
    expect(fetchEntry()!.args).toEqual(['fetch', 'big']);
    expect(fetchEntry()!.stderr).toMatch(/^From http.*\n \* \[new branch\]\s+main\s+-> big\/main\n$/);
  });

  it('still says why a fetch failed half-way, without the progress before it', async () => {
    await local.git('remote', 'add', 'big', remote.url);
    const { ops, run } = harness;
    const running = run({ kind: 'fetch', remote: 'big' });
    await expect.poll(() => ops.fetching?.stage).toBe('receiving');
    remote.drop();
    const result = await running;
    expect(result.status).toBe('failed');
    expect(result.message).not.toMatch(/objects:/);
    expect(fetchEntry()!.stderr).toMatch(/^(?:error|fatal): /m);
    expect(fetchEntry()!.stderr).not.toMatch(/Receiving objects/);
    expect(ops.fetching).toBeUndefined();
    expect(updates.at(-1)).toEqual({ fetching: undefined });
  });

  it('fetches every remote without a remote’s name', async () => {
    remote.release();
    await local.git('remote', 'add', 'big', remote.url);
    await local.git('remote', 'add', 'again', remote.url);
    expect((await harness.run({ kind: 'fetch' })).status).toBe('done');
    expect(updates[0]!.fetching).toMatchObject({ stage: 'starting' });
    expect(updates[0]!.fetching!.remote).toBeUndefined();
    expect(updates[0]!.remoteAdded).toBeUndefined();
  });
});
