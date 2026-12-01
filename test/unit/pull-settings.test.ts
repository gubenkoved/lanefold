import { describe, expect, it } from 'vitest';
import { parsePullSettings } from '../../src/core/repo/pullSettings';

/** `git config -z --get-regexp` output: `key\nvalue` records, each ending in NUL. */
const config = (...records: string[]) => records.map((record) => `${record}\0`).join('');

describe('how git is set to pull', () => {
  it('decides nothing when nothing is set', () => {
    expect(parsePullSettings('', 'main')).toEqual({ ffOnly: false });
  });

  it('reads pull.rebase: any kind of rebase is a rebase, false is a merge', () => {
    for (const value of ['true', 'True', 'yes', 'on', '1', 'merges', 'm', 'interactive', 'i', 'preserve'])
      expect(parsePullSettings(config(`pull.rebase\n${value}`), 'main').configured).toEqual({
        mode: 'rebase',
        setting: 'pull.rebase',
      });
    for (const value of ['false', 'FALSE', 'no', 'off', '0', ''])
      expect(parsePullSettings(config(`pull.rebase\n${value}`), 'main').configured).toEqual({
        mode: 'merge',
        setting: 'pull.rebase',
      });
  });

  it('reads a key without a value as on, and the last value of a key', () => {
    expect(parsePullSettings(config('pull.rebase'), 'main').configured?.mode).toBe('rebase');
    expect(
      parsePullSettings(config('pull.rebase\ntrue', 'pull.rebase\nfalse'), 'main').configured?.mode,
    ).toBe('merge');
  });

  it('lets the branch’s own setting win over pull.rebase, for that branch only', () => {
    const output = config(
      'pull.rebase\nfalse',
      'branch.topic.rebase\ntrue',
      'branch.release/1.0.rebase\ntrue',
    );
    expect(parsePullSettings(output, 'topic').configured).toEqual({
      mode: 'rebase',
      setting: 'branch.topic.rebase',
    });
    expect(parsePullSettings(output, 'release/1.0').configured).toEqual({
      mode: 'rebase',
      setting: 'branch.release/1.0.rebase',
    });
    expect(parsePullSettings(output, 'main').configured).toEqual({ mode: 'merge', setting: 'pull.rebase' });
    // A branch's name is as it is written: another case is another branch.
    expect(parsePullSettings(output, 'Topic').configured?.setting).toBe('pull.rebase');
  });

  it('lets pull.ff=only win over a configured rebase, as git does', () => {
    expect(parsePullSettings(config('pull.ff\nonly'), 'main')).toEqual({
      configured: { mode: 'ff-only', setting: 'pull.ff' },
      ffOnly: true,
    });
    expect(
      parsePullSettings(config('branch.main.rebase\ntrue', 'pull.ff\nonly', 'pull.rebase\ntrue'), 'main')
        .configured,
    ).toEqual({ mode: 'ff-only', setting: 'pull.ff' });
    // Other values of pull.ff say how a merge is made, not whether to merge.
    expect(parsePullSettings(config('pull.ff\nfalse'), 'main')).toEqual({ ffOnly: false });
    expect(parsePullSettings(config('pull.ff\ntrue', 'pull.rebase\ntrue'), 'main').configured?.setting).toBe(
      'pull.rebase',
    );
  });

  it('lets a value git would not understand decide nothing', () => {
    expect(parsePullSettings(config('pull.rebase\nbanana'), 'main')).toEqual({ ffOnly: false });
    expect(
      parsePullSettings(config('branch.main.rebase\nbanana', 'pull.rebase\nfalse'), 'main').configured,
    ).toEqual({ mode: 'merge', setting: 'pull.rebase' });
    // git reads these words as written.
    expect(parsePullSettings(config('pull.rebase\nMerges'), 'main').configured).toBeUndefined();
    expect(parsePullSettings(config('pull.ff\nOnly'), 'main').ffOnly).toBe(false);
  });
});
