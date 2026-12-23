import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  forgetSignatures,
  rememberSignatures,
  SIGNATURE_BATCH,
  SIGNATURE_SETTLE_MS,
  signatureEpoch,
  SignatureLoader,
  signatureOf,
} from '../../src/webview/graph/signatures';

const shas = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => (from + i).toString(16).padStart(40, '0'));

/** A loader over a host that answers when the test says so. */
function setup() {
  const known = new Set<string>();
  const calls: {
    readonly shas: readonly string[];
    readonly signal: AbortSignal;
    /** Ends the check with verdicts for these commits (all of them, unless given). */
    answer(only?: readonly string[]): Promise<void>;
  }[] = [];
  const settled = async () => void (await vi.advanceTimersByTimeAsync(0));
  const loader = new SignatureLoader(
    (sha) => known.has(sha),
    (list, signal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Cancelled')));
        calls.push({
          shas: list,
          signal,
          answer: (only = list) => {
            for (const sha of only) known.add(sha);
            resolve();
            return settled();
          },
        });
      }),
  );
  return { loader, calls, settle: () => vi.advanceTimersByTimeAsync(SIGNATURE_SETTLE_MS) };
}

describe('checking the signatures of the commits on screen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('waits for the rows to settle, then checks a few at a time', async () => {
    const { loader, calls, settle } = setup();
    loader.want(shas(0, 5));
    await vi.advanceTimersByTimeAsync(SIGNATURE_SETTLE_MS - 1);
    // Scrolled on: nothing was asked for the rows passed.
    loader.want(shas(100, SIGNATURE_BATCH + 3));
    await settle();
    expect(calls.map((call) => call.shas)).toEqual([shas(100, SIGNATURE_BATCH)]);
    await calls[0]!.answer();
    expect(calls[1]!.shas).toEqual(shas(100 + SIGNATURE_BATCH, 3));
    await calls[1]!.answer();
    expect(calls).toHaveLength(2);
  });

  it('does not ask again for what a check left out, until the rows change', async () => {
    const { loader, calls, settle } = setup();
    loader.want(shas(0, 2));
    await settle();
    await calls[0]!.answer(shas(0, 1));
    expect(calls).toHaveLength(1);
    loader.want(shas(0, 3));
    await settle();
    expect(calls[1]!.shas).toEqual(shas(1, 2));
  });

  it('stops a check that no commit on screen needs, and goes on with those that are', async () => {
    const { loader, calls, settle } = setup();
    loader.want(shas(0, 3));
    await settle();
    loader.want(shas(2, 3));
    await settle();
    // One of them is still on screen.
    expect(calls[0]!.signal.aborted).toBe(false);
    loader.want(shas(50, 3));
    await settle();
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(calls[1]!.shas).toEqual(shas(50, 3));
    // The column went.
    loader.want([]);
    expect(calls[1]!.signal.aborted).toBe(true);
    await settle();
    expect(calls).toHaveLength(2);
  });

  it('checks again the commits of a check that was stopped', async () => {
    const { loader, calls, settle } = setup();
    loader.want(shas(0, 2));
    await settle();
    loader.stop();
    loader.want(shas(0, 2));
    await settle();
    expect(calls.map((call) => call.shas)).toEqual([shas(0, 2), shas(0, 2)]);
    loader.dispose();
    expect(calls[1]!.signal.aborted).toBe(true);
  });
});

describe('what signatures were found to be worth', () => {
  it('is kept by repository, until it is forgotten', () => {
    const [sha] = shas(1, 1) as [string];
    rememberSignatures('a', [{ object: sha, status: { verdict: 'good' } }]);
    rememberSignatures('b', [{ object: sha, status: { verdict: 'bad' } }]);
    const epoch = signatureEpoch();
    forgetSignatures('a');
    expect(signatureOf('a', sha)).toBeUndefined();
    expect(signatureOf('b', sha)).toEqual({ verdict: 'bad' });
    expect(signatureEpoch()).toBeGreaterThan(epoch);
    forgetSignatures();
    expect(signatureOf('b', sha)).toBeUndefined();
  });
});
