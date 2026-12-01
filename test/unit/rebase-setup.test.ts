import { describe, expect, it } from 'vitest';
import { parseRebaseConfig } from '../../src/core/rebase/setup';

/** `git config -z --get-regexp` output: `key\nvalue` records, each ending in NUL. */
const records = (...pairs: (readonly [string, string?])[]) =>
  pairs.map(([key, value]) => (value === undefined ? `${key}\0` : `${key}\n${value}\0`)).join('');

describe('rebase settings', () => {
  it('are off when nothing is set', () => {
    expect(parseRebaseConfig('')).toEqual({ rebaseMerges: false, updateRefs: false });
  });

  it('reads booleans, whatever their spelling, and a key without a value as on', () => {
    expect(parseRebaseConfig(records(['rebase.updaterefs', 'true'], ['rebase.rebasemerges']))).toEqual({
      rebaseMerges: true,
      updateRefs: true,
    });
    expect(parseRebaseConfig(records(['rebase.updaterefs', 'No'], ['rebase.rebasemerges', 'off']))).toEqual({
      rebaseMerges: false,
      updateRefs: false,
    });
  });

  it('takes a mode of rebase.rebaseMerges as keeping the merges', () => {
    expect(parseRebaseConfig(records(['rebase.rebasemerges', 'rebase-cousins'])).rebaseMerges).toBe(true);
    expect(parseRebaseConfig(records(['rebase.rebasemerges', 'no-rebase-cousins'])).rebaseMerges).toBe(true);
  });

  it('lets the last value of a key win, as git does', () => {
    expect(
      parseRebaseConfig(records(['rebase.updaterefs', 'true'], ['rebase.updaterefs', 'false'])).updateRefs,
    ).toBe(false);
  });
});
