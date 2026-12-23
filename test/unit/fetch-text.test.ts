import { describe, expect, it } from 'vitest';
import type { FetchProgress } from '../../src/shared/operations';
import { elapsedText, fetchDescription, fetchStatus } from '../../src/webview/state/fetchText';

const at = (progress: Partial<FetchProgress>): FetchProgress => ({
  remote: 'origin',
  elapsedMs: 0,
  stage: 'starting',
  ...progress,
});

describe('what is said of a fetch', () => {
  it('while it downloads: how much, how far, how fast', () => {
    const progress = at({
      stage: 'receiving',
      percent: 43,
      done: 43,
      total: 100,
      received: '342.10 MiB',
      rate: '8.10 MiB/s',
    });
    expect(fetchStatus(progress)).toBe('Receiving 43%, 342 MiB');
    expect(fetchDescription(progress)).toBe(
      'Fetching origin: receiving objects, 43% (43 of 100), 342.10 MiB at 8.10 MiB/s',
    );
    expect(fetchStatus({ ...progress, received: '1.27 GiB' })).toBe('Receiving 43%, 1.3 GiB');
    // Too little to be worth a word.
    expect(fetchStatus({ ...progress, received: '180 bytes' })).toBe('Receiving 43%');
  });

  it('before anything is known, and while the remote counts', () => {
    expect(fetchStatus(at({}))).toBe('Fetching');
    expect(fetchDescription(at({}))).toBe('Fetching origin: waiting for the remote');
    expect(fetchStatus(at({ stage: 'counting', done: 12 }))).toBe('Counting objects 12');
    expect(fetchDescription(at({ remote: undefined }))).toBe('Fetching all remotes');
  });

  it('shows time as a clock does', () => {
    expect([0, 7_900, 102_000, 3_723_000, -5].map(elapsedText)).toEqual([
      '0:00',
      '0:07',
      '1:42',
      '1:02:03',
      '0:00',
    ]);
  });
});
