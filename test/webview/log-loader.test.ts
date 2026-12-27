import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefsSnapshot } from '../../src/shared/models';
import type { HostRpc } from '../../src/webview/bridge/host';
import { forgetHistory, historyCache, MERGED_HISTORY } from '../../src/webview/graph/historyCache';
import { fetchCommitDetails, knowsCommitDetails } from '../../src/webview/state/queries';
import type { LogModel } from '../../src/webview/graph/logModel';
import { LogLoader } from '../../src/webview/views/log/useLogModel';

/** The refs a model reads: a tag, before and after its remote's tags were read. */
const TAG_HERE: RefsSnapshot = {
  refs: [{ name: 'refs/tags/v1', short: 'v1', kind: 'tag', target: 'a'.repeat(40) }],
  head: { sha: 'a'.repeat(40), detached: true, unborn: false },
};
const TAG_ONLY_HERE: RefsSnapshot = {
  ...TAG_HERE,
  refs: [{ ...TAG_HERE.refs[0]!, remotes: { origin: 'none' } }],
};

/** A log model whose loading the test plays out. */
class FakeModel {
  phase: 'opening' | 'streaming' | 'ready' = 'opening';
  outdated = false;
  readonly topology = { rowCount: 0 };
  complete: boolean | undefined;
  disposed = false;
  refs: RefsSnapshot = TAG_HERE;
  private missing: string[] = [];
  private readonly listeners = new Set<() => void>();

  open(options: { complete?: boolean }): Promise<void> {
    this.complete = options.complete;
    return Promise.resolve();
  }

  /** Streams `rows` rows; `missing` (refs a fast load left out) ends the log. */
  stream(rows: number, missing?: string[]): void {
    this.topology.rowCount = rows;
    this.phase = missing ? 'ready' : 'streaming';
    this.missing = missing ?? [];
    for (const listener of [...this.listeners]) listener();
  }

  setRefs(refs: RefsSnapshot): void {
    this.refs = refs;
  }

  updateRefs(refs: RefsSnapshot): void {
    this.refs = refs;
  }

  missingRefs(): string[] {
    return this.phase === 'ready' ? this.missing : [];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}

/** With a log on screen, or on its way to take the place of `before`, another view's. */
function setUp(rpc = {} as HostRpc, before?: FakeModel) {
  const models: FakeModel[] = [];
  const shown: FakeModel[] = [];
  const loader = new LogLoader(
    rpc,
    'aurora',
    { scope: { type: 'all' } },
    ({ model }) => shown.push(model as unknown as FakeModel),
    () => 0,
    () => {
      const model = new FakeModel();
      models.push(model);
      return model as unknown as LogModel;
    },
  );
  loader.start(before as unknown as LogModel | undefined);
  if (!before) models[0]!.stream(20, []);
  return { loader, models, shown };
}

describe('a reload of a log view', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('that missed old refs shows the complete history at once, so no branch blinks', () => {
    const { loader, models, shown } = setUp();
    // After a commit far newer than every other ref, the fast load starts from it alone.
    loader.refresh();
    models[1]!.stream(14, ['refs/remotes/origin/main']);
    expect(models[1]!.disposed).toBe(true);
    expect(models[2]!.complete).toBe(true);
    expect(shown).toEqual([models[0]]);
    models[2]!.stream(20, []);
    expect(shown).toEqual([models[0], models[2]]);
  });

  it('shows a long history as it streams, then the refs it missed', () => {
    const { loader, models, shown } = setUp();
    loader.refresh();
    models[1]!.stream(400);
    expect(shown).toEqual([models[0], models[1]]);
    models[1]!.stream(1000, ['refs/tags/v0.1']);
    expect(models[2]!.complete).toBe(true);
    models[2]!.stream(1010, []);
    expect(shown).toEqual([models[0], models[1], models[2]]);
  });

  it('leaves what is on screen until git has answered, however long that takes', async () => {
    const { loader, models, shown } = setUp();
    loader.refresh();
    await vi.advanceTimersByTimeAsync(5000);
    expect(shown).toEqual([models[0]]);
    // From then on it is not waited for any longer.
    models[1]!.stream(5);
    expect(shown).toEqual([models[0], models[1]]);
  });

  it('has the branches of the view before, where another view is slow to open', async () => {
    const before = new FakeModel();
    before.refs = TAG_ONLY_HERE;
    const { loader, models, shown } = setUp({} as HostRpc, before);
    expect(shown).toEqual([]);
    await vi.advanceTimersByTimeAsync(1500);
    expect(shown).toEqual([models[0]]);
    expect(models[0]!.refs).toBe(TAG_ONLY_HERE);
    expect(loader.active).toBe(true);
  });

  it('discards an old snapshot that arrives after newer tag status', async () => {
    let finish!: (refs: RefsSnapshot) => void;
    const slow = new Promise<RefsSnapshot>((resolve) => {
      finish = resolve;
    });
    const call = vi.fn().mockReturnValueOnce(slow).mockResolvedValueOnce(TAG_ONLY_HERE);
    const { loader, shown } = setUp({ call } as unknown as HostRpc);
    loader.onRepoChanged(['remoteTags']);
    await vi.advanceTimersByTimeAsync(200);
    loader.onRepoChanged(['remoteTags']);
    await vi.advanceTimersByTimeAsync(200);
    finish(TAG_HERE);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown[0]!.refs).toBe(TAG_ONLY_HERE);
  });

  it('leaves the history on screen outdated until the new one shows, from the change on', async () => {
    const { loader, models, shown } = setUp();
    expect(models[0]!.outdated).toBe(false);
    loader.onRepoChanged(['refs']);
    // Before the reload, which waits for more changes.
    expect(models).toHaveLength(1);
    expect(models[0]!.outdated).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    models[1]!.stream(21, []);
    expect(shown).toEqual([models[0], models[1]]);
    expect(models[1]!.outdated).toBe(false);
  });

  it('out of sight, stays outdated until it is shown again and has reloaded', async () => {
    const { loader, models, shown } = setUp();
    loader.setActive(false);
    loader.onRepoChanged(['head', 'refs']);
    await vi.advanceTimersByTimeAsync(200);
    expect(models).toHaveLength(1);
    loader.setActive(true);
    expect(models[0]!.outdated).toBe(true);
    models[1]!.stream(21, []);
    expect(shown).toEqual([models[0], models[1]]);
    expect(models[1]!.outdated).toBe(false);
  });

  it('does not reload for which commits came last, which only a search asks', async () => {
    const { loader, models } = setUp();
    loader.onRepoChanged(['lastFetch']);
    await vi.advanceTimersByTimeAsync(200);
    expect(models).toHaveLength(1);
    expect(models[0]!.outdated).toBe(false);
  });

  it.each(['config', 'mailmap', 'history'] as const)('reloads metadata on %s changes', async (kind) => {
    const { loader, models } = setUp();
    loader.onRepoChanged([kind]);
    expect(models[0]!.outdated).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    expect(models).toHaveLength(2);
  });

  it('replaces graph and detail caches for the changed repository and merged rows only', async () => {
    const rpc = { call: vi.fn().mockResolvedValue({}) } as unknown as HostRpc;
    const old = historyCache('aurora');
    const other = historyCache('borealis');
    const merged = historyCache(MERGED_HISTORY);
    await fetchCommitDetails(rpc, 'aurora', 'sha');
    expect(knowsCommitDetails('aurora', 'sha')).toBe(true);
    forgetHistory('aurora');
    expect(historyCache('aurora').meta).not.toBe(old.meta);
    expect(historyCache('aurora').stats).not.toBe(old.stats);
    expect(knowsCommitDetails('aurora', 'sha')).toBe(false);
    expect(historyCache('borealis')).toBe(other);
    expect(historyCache(MERGED_HISTORY)).not.toBe(merged);
  });

  it('is not outdated by changes the history on screen takes in', () => {
    const { loader, models } = setUp();
    loader.onRepoChanged(['remoteTags', 'index', 'worktree']);
    expect(models[0]!.outdated).toBe(false);
  });

  it('reads the refs again once it shows, when they changed in place while it was on its way', async () => {
    // What the remotes have of tags was read while the reload after a fetch was still coming.
    const rpc = { call: vi.fn(() => Promise.resolve(TAG_ONLY_HERE)) } as unknown as HostRpc;
    const { loader, models, shown } = setUp(rpc);
    loader.refresh();
    loader.onRepoChanged(['remoteTags']);
    await vi.advanceTimersByTimeAsync(200);
    expect(rpc.call).toHaveBeenCalledTimes(1);
    models[1]!.stream(20, []);
    expect(shown).toEqual([models[0], models[1]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(rpc.call).toHaveBeenCalledTimes(2);
    expect(models[1]!.refs).toBe(TAG_ONLY_HERE);
  });
});
