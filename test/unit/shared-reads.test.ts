import { describe, expect, it } from 'vitest';
import { SharedReads } from '../../src/shared/sharedReads';

/** Reads that end when the test says so. */
function setup(limit = 10) {
  const reads = new SharedReads<string>(limit);
  const started: {
    readonly key: string;
    readonly signal: AbortSignal;
    readonly end: (value: string) => void;
    readonly fail: (error: Error) => void;
  }[] = [];
  const read = (key: string, signal?: AbortSignal) =>
    reads.read(
      key,
      (stop) =>
        new Promise<string>((resolve, reject) => {
          stop.addEventListener('abort', () => reject(new Error('stopped')));
          started.push({ key, signal: stop, end: resolve, fail: reject });
        }),
      signal,
    );
  return { read, started, has: (key: string) => reads.has(key) };
}

const settled = () => new Promise((resolve) => setTimeout(resolve));

describe('reads that are remembered and shared', () => {
  it('reads once for all who ask, and remembers', async () => {
    const { read, started } = setup();
    const both = [read('a'), read('a', new AbortController().signal)];
    started[0]!.end('A');
    expect(await Promise.all(both)).toEqual(['A', 'A']);
    expect(await read('a')).toBe('A');
    expect(started).toHaveLength(1);
  });

  it('knows what was read, not what is being read or failed', async () => {
    const { read, started, has } = setup();
    const [good, bad] = [read('a'), read('b')];
    expect(has('a')).toBe(false);
    started[0]!.end('A');
    started[1]!.fail(new Error('no'));
    await good;
    await expect(bad).rejects.toThrow('no');
    expect(has('a')).toBe(true);
    expect(has('b')).toBe(false);
  });

  it('stops a read nobody waits for any more, and reads again when asked again', async () => {
    const { read, started } = setup();
    const gone = new AbortController();
    const left = read('a', gone.signal);
    gone.abort();
    await expect(left).rejects.toMatchObject({ code: 'cancelled' });
    await settled();
    expect(started[0]!.signal.aborted).toBe(true);
    const again = read('a', new AbortController().signal);
    expect(started).toHaveLength(2);
    started[1]!.end('A');
    expect(await again).toBe('A');
  });

  it('goes on while somebody waits', async () => {
    const { read, started } = setup();
    const gone = new AbortController();
    const left = read('a', gone.signal);
    const stays = read('a', new AbortController().signal);
    // Without a signal: it waits to the end (a menu's action, say).
    const action = new AbortController();
    const other = read('b', action.signal);
    const waits = read('b');
    gone.abort();
    action.abort();
    await expect(left).rejects.toMatchObject({ code: 'cancelled' });
    await expect(other).rejects.toMatchObject({ code: 'cancelled' });
    await settled();
    expect(started.map(({ signal }) => signal.aborted)).toEqual([false, false]);
    started[0]!.end('A');
    started[1]!.end('B');
    expect(await Promise.all([stays, waits])).toEqual(['A', 'B']);
  });

  it('hands a read over from one view to the next', async () => {
    const { read, started } = setup();
    const first = new AbortController();
    void read('a', first.signal).catch(() => undefined);
    first.abort();
    const next = read('a', new AbortController().signal);
    await settled();
    expect(started).toHaveLength(1);
    started[0]!.end('A');
    expect(await next).toBe('A');
  });

  it('keeps what was read when those who asked leave afterwards', async () => {
    const { read, started } = setup();
    const view = new AbortController();
    const first = read('a', view.signal);
    started[0]!.end('A');
    await first;
    view.abort();
    await settled();
    expect(await read('a', new AbortController().signal)).toBe('A');
    expect(started).toHaveLength(1);
  });

  it('forgets a read that failed, and the ones asked for longest ago', async () => {
    const { read, started } = setup(2);
    const failing = read('a');
    started[0]!.fail(new Error('no such commit'));
    await expect(failing).rejects.toThrow('no such commit');
    for (const key of ['a', 'b', 'c']) {
      const value = read(key);
      started.at(-1)!.end(key.toUpperCase());
      await value;
    }
    expect(started.map(({ key }) => key)).toEqual(['a', 'a', 'b', 'c']);
    await read('b');
    void read('a');
    expect(started.map(({ key }) => key)).toEqual(['a', 'a', 'b', 'c', 'a']);
  });

  it('does not start for somebody who has left already', async () => {
    const { read, started } = setup();
    await expect(read('a', AbortSignal.abort())).rejects.toMatchObject({ code: 'cancelled' });
    expect(started).toHaveLength(0);
  });
});
