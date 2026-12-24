import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommitStats } from '../../src/shared/models';
import type { HostRpc } from '../../src/webview/bridge/host';
import { SETTLE_MS } from '../../src/webview/graph/commitStats';
import { BranchChanges } from '../../src/webview/views/branches/branchChanges';

interface Call {
  readonly base: string;
  readonly tips: readonly string[];
  readonly lines: boolean;
  readonly signal: AbortSignal;
  answer(only?: readonly string[]): Promise<void>;
  fail(): Promise<void>;
}

function setup() {
  const calls: Call[] = [];
  const settled = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  const call = (
    _: string,
    { base, tips, lines }: { base: string; tips: readonly string[]; lines: boolean },
    { signal }: { signal: AbortSignal },
  ) =>
    new Promise<readonly CommitStats[]>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Cancelled')));
      const counts = (sha: string) => ({
        sha,
        added: 1,
        modified: 0,
        removed: 0,
        ...(lines ? { lines: { added: 2, removed: 0, binary: 0 } } : {}),
      });
      calls.push({
        base,
        tips,
        lines,
        signal,
        answer: (only = tips) => (resolve(only.map(counts)), settled()),
        fail: () => (reject(new Error('git failed')), settled()),
      });
    });
  const changes = new BranchChanges({ call } as unknown as HostRpc, 'repo');
  const want = (...params: Parameters<BranchChanges['want']>) => {
    changes.want(...params);
    vi.advanceTimersByTime(SETTLE_MS);
  };
  return { calls, changes, want, settled };
}

const tips = (count: number) => Array.from({ length: count }, (_, i) => `tip-${i}`);

describe('reading what branches change for the columns of the Branches view', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('asks git nothing while neither column shows', () => {
    const { calls, want } = setup();
    want('main', tips(20), 20, 'none');
    want('main', [], 0, 'none');
    expect(calls).toEqual([]);
  });

  it('asks for files a few branches at a time, and for no lines unless their column shows', async () => {
    const { calls, want } = setup();
    want('main', tips(30), 30, 'files');
    expect(calls.map((call) => call.tips.length)).toEqual([8, 8, 8]);
    await calls[1]!.answer();
    expect(calls[3]!.tips).toEqual(tips(30).slice(24));
    for (const call of calls) await call.answer();
    expect(calls.some((call) => call.lines)).toBe(false);
  });

  it('asks for the lines of each branch apart, of those in sight only', async () => {
    const { calls, changes, want } = setup();
    want('main', tips(8), 5, 'lines');
    await calls[0]!.answer();
    const lines = () => calls.filter((call) => call.lines);
    expect(lines().map((call) => call.tips)).toEqual([['tip-0'], ['tip-1'], ['tip-2']]);
    // One that takes long does not hold back the others.
    await lines()[1]!.answer();
    await lines()[2]!.answer();
    expect(lines().map((call) => call.tips[0])).toEqual(['tip-0', 'tip-1', 'tip-2', 'tip-3', 'tip-4']);
    expect(changes.of('tip-1')?.lines).toEqual({ added: 2, removed: 0, binary: 0 });
    expect(changes.of('tip-0')?.lines).toBeUndefined();
  });

  it('stops what is being read when the column goes', async () => {
    const { calls, want, settled } = setup();
    want('main', tips(4), 4, 'lines');
    await calls[0]!.answer();
    want('main', tips(4), 4, 'files');
    expect(calls.filter((call) => call.lines).every((call) => call.signal.aborted)).toBe(true);
    want('main', [], 0, 'none');
    await settled();
    expect(calls).toHaveLength(4);
  });

  it('says why a branch has no counts, until it has', async () => {
    const { calls, changes, want } = setup();
    want('main', tips(3), 3, 'files');
    await calls[0]!.answer(['tip-0']);
    expect(changes.uncounted('tip-0')).toBeUndefined();
    expect(changes.uncounted('tip-1')).toBe('apart');
    want('main', ['tip-9'], 1, 'files');
    await calls[1]!.fail();
    expect(changes.uncounted('tip-9')).toBe('failed');
    want('main', ['tip-9', 'tip-0'], 2, 'files');
    await calls[2]!.answer();
    expect(changes.uncounted('tip-9')).toBeUndefined();
  });

  it('shows what it has while it reads again, once the branch compared with moved on', async () => {
    const { calls, changes, want } = setup();
    want('main-1', tips(1), 1, 'files');
    await calls[0]!.answer();
    want('main-2', tips(1), 1, 'files');
    expect(calls[1]!).toMatchObject({ base: 'main-2', tips: ['tip-0'] });
    expect(changes.of('tip-0')).toBeDefined();
  });
});
