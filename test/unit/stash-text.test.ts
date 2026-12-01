import { describe, expect, it } from 'vitest';
import type { StashEntry } from '../../src/shared/models';
import {
  restoresIndex,
  stashesByCommit,
  stashMarks,
  stashRef,
  stashSummary,
  stashTitle,
} from '../../src/webview/views/stash/stashText';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const NOW = 1_700_000_000;

function stash(index: number, extra: Partial<StashEntry> = {}): StashEntry {
  return {
    index,
    sha: sha(100 + index),
    subject: 'On main: Half done',
    message: 'Half done',
    generated: false,
    branch: 'main',
    base: sha(1),
    untracked: false,
    time: NOW - 3 * 86_400,
    ...extra,
  };
}

describe('what a stash is called', () => {
  it('names it by its message, or by the branch for git’s own messages', () => {
    expect(stashRef(stash(2))).toBe('stash@{2}');
    expect(stashTitle(stash(0))).toBe('Half done');
    expect(stashTitle(stash(0, { generated: true, message: '1a2b3c4 Add things' }))).toBe('WIP on main');
    expect(stashTitle(stash(0, { generated: true, branch: undefined }))).toBe('WIP on a detached HEAD');
  });

  it('sums it up for a tooltip: its name, what it is, where and when it was made', () => {
    expect(stashSummary(stash(1), NOW * 1000)).toBe('stash@{1}: Half done · on main · 3 days ago');
    expect(stashSummary(stash(0, { branch: undefined }), NOW * 1000)).toBe(
      'stash@{0}: Half done · on a detached HEAD · 3 days ago',
    );
    // git's own message says the branch already.
    expect(stashSummary(stash(0, { generated: true, time: NOW }), NOW * 1000)).toBe(
      'stash@{0}: WIP on main · just now',
    );
  });

  it('restores what was staged when the stash goes back onto its own commit, unless told otherwise', () => {
    expect(restoresIndex(stash(0), sha(1))).toBe(true);
    expect(restoresIndex(stash(0), sha(2))).toBe(false);
    expect(restoresIndex(stash(0), undefined)).toBe(false);
    expect(restoresIndex(stash(0), sha(1), false)).toBe(false);
    expect(restoresIndex(stash(0), sha(2), true)).toBe(true);
  });
});

describe('the stashes made on a commit', () => {
  const list = [
    stash(0, { base: sha(2), branch: 'topic', message: 'Elsewhere' }),
    stash(1, { message: 'Newer' }),
    stash(2, { message: 'Older' }),
  ];

  it('groups the list by the commit each was made on, newest first', () => {
    expect(stashesByCommit(undefined)).toBeUndefined();
    expect(stashesByCommit([])).toBeUndefined();
    const byCommit = stashesByCommit(list)!;
    expect([...byCommit.keys()]).toEqual([sha(2), sha(1)]);
    expect(byCommit.get(sha(1))!.map((entry) => entry.message)).toEqual(['Newer', 'Older']);
  });

  it('marks each of those commits with one pill: how many, and which in its tooltip', () => {
    expect(stashMarks(undefined)).toBeUndefined();
    const marks = stashMarks(stashesByCommit(list), NOW * 1000)!;
    expect(marks.get(sha(2))).toEqual({
      count: 1,
      title: 'A stash made on this commit\nstash@{0}: Elsewhere · on topic · 3 days ago',
    });
    expect(marks.get(sha(1))).toEqual({
      count: 2,
      title: [
        '2 stashes made on this commit',
        'stash@{1}: Newer · on main · 3 days ago',
        'stash@{2}: Older · on main · 3 days ago',
      ].join('\n'),
    });
  });
});
