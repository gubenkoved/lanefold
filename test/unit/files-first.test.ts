import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filesFirst, LIST_AFTER_MS } from '../../src/webview/state/filesFirst';

/** The two reads, each ending when the test says so. */
function setup(show: ((data: string) => void) | undefined) {
  const reads: { readonly lines: boolean; end(data: string): void; fail(error: Error): void }[] = [];
  const result = filesFirst<string>(
    (lines) =>
      new Promise((resolve, reject) => {
        reads.push({ lines, end: resolve, fail: reject });
      }),
    show,
  );
  return { reads, result };
}

describe('files before the counts of their lines', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reads once where counting is quick', async () => {
    const show = vi.fn();
    const { reads, result } = setup(show);
    await vi.advanceTimersByTimeAsync(LIST_AFTER_MS - 1);
    reads[0]!.end('counted');
    expect(await result).toBe('counted');
    await vi.advanceTimersByTimeAsync(LIST_AFTER_MS);
    expect(reads.map(({ lines }) => lines)).toEqual([true]);
    expect(show).not.toHaveBeenCalled();
  });

  it('shows the files while a long count runs', async () => {
    const show = vi.fn();
    const { reads, result } = setup(show);
    await vi.advanceTimersByTimeAsync(LIST_AFTER_MS);
    expect(reads.map(({ lines }) => lines)).toEqual([true, false]);
    reads[1]!.end('listed');
    await vi.advanceTimersByTimeAsync(0);
    expect(show.mock.calls).toEqual([['listed']]);
    reads[0]!.end('counted');
    expect(await result).toBe('counted');
  });

  it('never shows the list after the counts, nor what it failed with', async () => {
    const show = vi.fn();
    const late = setup(show);
    const failing = setup(show);
    await vi.advanceTimersByTimeAsync(LIST_AFTER_MS);
    late.reads[0]!.end('counted');
    await late.result;
    late.reads[1]!.end('listed');
    failing.reads[1]!.fail(new Error('no list'));
    await vi.advanceTimersByTimeAsync(0);
    expect(show).not.toHaveBeenCalled();
    failing.reads[0]!.fail(new Error('no such commit'));
    await expect(failing.result).rejects.toThrow('no such commit');
  });

  it('only reads the whole for a view that has the files', async () => {
    const { reads, result } = setup(undefined);
    await vi.advanceTimersByTimeAsync(LIST_AFTER_MS * 10);
    expect(reads).toHaveLength(1);
    reads[0]!.end('counted');
    expect(await result).toBe('counted');
  });
});
