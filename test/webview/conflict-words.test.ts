import { describe, expect, it } from 'vitest';
import type { ConflictFile, OpState } from '../../src/shared/operations';
import { openText, settledText } from '../../src/webview/views/ops/ConflictFiles';
import { sideLabels } from '../../src/webview/views/ops/conflictSides';
import { describeOperation } from '../../src/webview/views/ops/OpBanner';

const file = (rest: Partial<ConflictFile>): ConflictFile => ({ path: 'a.txt', marked: 0, ...rest });
const state = (rest: Partial<OpState>): OpState => ({ conflicts: ['a.txt'], branch: 'main', ...rest });

const STOPS: Record<string, OpState> = {
  merge: state({ kind: 'merge', incomingRef: 'docs/onboarding', commit: 'a'.repeat(40) }),
  // "Ours" is the branch that is rebased onto, "theirs" the commit that is replayed.
  rebase: state({
    kind: 'rebase',
    branch: 'feature',
    ontoRef: 'origin/main',
    commit: 'b'.repeat(40),
    commitSubject: 'Fix it',
  }),
  'history edit': state({
    kind: 'rebase',
    historyEdit: true,
    commit: 'c'.repeat(40),
    commitSubject: 'Fix it',
  }),
  'cherry-pick': state({ kind: 'cherry-pick', commit: 'd'.repeat(40), commitSubject: 'Fix it' }),
  revert: state({ kind: 'revert', commit: 'e'.repeat(40), commitSubject: 'Fix it' }),
  stash: state({ applied: 'stash' }),
  'changes brought along': state({ applied: 'carried' }),
  'applied elsewhere': state({ branch: undefined }),
};

describe('the words of a conflict', () => {
  it.each([
    ['merge', 'main’s version', 'docs/onboarding’s version'],
    ['rebase', 'origin/main’s version', 'the version of “Fix it”'],
    ['history edit', 'main’s version', 'the version of “Fix it”'],
    ['cherry-pick', 'main’s version', 'the version of “Fix it”'],
    ['revert', 'main’s version', 'the revert’s version'],
    ['stash', 'main’s version', 'the stash’s version'],
    ['changes brought along', 'main’s version', 'your version'],
    ['applied elsewhere', 'the current version', 'the incoming version'],
  ])('say whose version a file has: %s', (stop, ours, theirs) => {
    const sides = sideLabels(STOPS[stop]!);
    expect(settledText(file({ settled: 'ours' }), sides)).toBe(ours);
    expect(settledText(file({ settled: 'theirs' }), sides)).toBe(theirs);
  });

  it('say what became of a file that is gone, merged, or still has its markers', () => {
    const sides = sideLabels(STOPS.merge!);
    expect(settledText(file({ settled: 'theirs', missing: 'theirs' }), sides)).toBe(
      'removed, as in docs/onboarding',
    );
    expect(settledText(file({ settled: 'ours', missing: 'theirs' }), sides)).toBe('main’s version');
    expect(settledText(file({ settled: 'removed' }), sides)).toBe('removed');
    expect(settledText(file({ settled: 'edited' }), sides)).toBe('merged by hand');
    expect(settledText(file({ settled: 'edited', marked: 2 }), sides)).toBe(
      'resolved with 2 conflicts marked',
    );
    const submodule = { recorded: '1234567890'.repeat(4) };
    expect(settledText(file({ settled: 'ours', submodule }), sides)).toBe('main’s version, 12345678');
    expect(settledText(file({ settled: 'edited', submodule }), sides)).toBe('records 12345678');
  });

  it('say what is left to do', () => {
    const sides = sideLabels(STOPS.merge!);
    expect(openText(file({ marked: 1 }), sides)).toBe('1 conflict');
    expect(openText(file({ marked: 14 }), sides)).toBe('14 conflicts');
    expect(openText(file({ missing: 'theirs' }), sides)).toBe('removed in docs/onboarding');
    expect(openText(file({ missing: 'ours', added: true }), sides)).toBe('not in main');
    expect(openText(file({ missing: 'both' }), sides)).toBe('removed on both sides');
    expect(openText(file({ binary: true }), sides)).toBe('binary file');
    expect(openText(file({}), sides)).toBe('no conflicts left');
  });

  it('name what was applied, where nothing is in progress', () => {
    expect(describeOperation(STOPS.stash!)).toMatchObject({
      title: 'The stash you applied conflicts',
      detail: 'with main',
    });
    expect(describeOperation(STOPS['applied elsewhere']!).title).toBe('Applied changes conflict');
  });
});
