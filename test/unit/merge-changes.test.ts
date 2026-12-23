import { describe, expect, it } from 'vitest';
import { mergeChangeSubject, parseMerges } from '../../src/core/rebase/mergeChanges';
import { describeFiles, mergeChangesLeftOut, type RewriteCommit } from '../../src/shared/rewrite';

describe('mergeChangeSubject', () => {
  it.each([
    ["Merge branch 'feature/search'", 'Changes from merging feature/search'],
    ["Merge branch 'feature/search' into main", 'Changes from merging feature/search'],
    ["Merge remote-tracking branch 'origin/main' into x", 'Changes from merging origin/main'],
    ["Merge branch 'main' of https://example.com/a.git", 'Changes from merging main'],
    ["Merge branch 'main' of https://example.com/a.git into x", 'Changes from merging main'],
    ["Merge branches 'a' and 'b'", 'Changes from merging a and b'],
    ["Merge branches 'a', 'b' and 'c' into x", 'Changes from merging a, b and c'],
    ["Merge tag 'v1.2'", 'Changes from merging v1.2'],
    [`Merge commit '${'ab12'.repeat(10)}'`, 'Changes from merging ab12ab12'],
    ['Merge pull request #7 from someone/fix', 'Changes from merging pull request #7'],
    ['Bring the search in', 'Changes made in merge "Bring the search in"'],
    ['', 'Changes made in merge ""'],
  ])('%s', (subject, expected) => {
    expect(mergeChangeSubject(subject)).toBe(expected);
  });
});

describe('parseMerges', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const clean = (tree: string) => `1\0${tree}\0\0`;

  it('reads clean merges and merges in conflict', () => {
    const conflicted = `0\0${B}\0one.txt\0\0${['1', 'one.txt', 'Auto-merging', 'Auto-merging one.txt\n'].join('\0')}\0${['1', 'one.txt', 'CONFLICT (contents)', 'CONFLICT (content): …\n'].join('\0')}\0\0`;
    expect(parseMerges(clean(A) + conflicted + clean(A), 3)).toEqual([
      { tree: A, conflicts: new Set() },
      { tree: B, conflicts: new Set(['one.txt']) },
      { tree: A, conflicts: new Set() },
    ]);
  });

  it('takes every path of a conflict, not only the unmerged ones', () => {
    const renamed = `0\0${A}\0new.txt\0\0${['2', 'new.txt', 'old.txt', 'CONFLICT (rename/delete)', '…\n'].join('\0')}\0\0`;
    expect(parseMerges(renamed, 1)[0]!.conflicts).toEqual(new Set(['new.txt', 'old.txt']));
  });

  it('refuses what it does not know, rather than guess', () => {
    for (const text of ['', '1\0', `2\0${A}\0\0`, `1\0nothing\0\0`, `0\0${A}\0\0\0`, `1\0${A}\0x\0\0`])
      expect(() => parseMerges(text, 1), JSON.stringify(text)).toThrow(/git merge-tree/);
    expect(() => parseMerges(clean(A) + clean(B), 1)).toThrow('more than expected');
    expect(() => parseMerges(clean(A), 2)).toThrow('ended early');
  });
});

describe('describeFiles', () => {
  it('names two files, and counts the rest', () => {
    expect(describeFiles({ files: ['a'], fileCount: 1 })).toBe('a');
    expect(describeFiles({ files: ['a', 'b'], fileCount: 2 })).toBe('a and b');
    expect(describeFiles({ files: ['a', 'b', 'c'], fileCount: 3 })).toBe('a, b and 1 more file');
    expect(describeFiles({ files: ['a', 'b', 'c'], fileCount: 250 })).toBe('a, b and 248 more files');
  });
});

describe('mergeChangesLeftOut', () => {
  const commit = (sha: string, merge?: string) =>
    ({ sha, ...(merge ? { fromMerge: { merge, files: ['x'], fileCount: 1 } } : {}) }) as RewriteCommit;
  const commits = [commit('a'), commit('own1', 'm1'), commit('b'), commit('own2', 'm2')];

  it('has only what merges changed, and only where dropped', () => {
    const left = (...dropped: string[]) =>
      mergeChangesLeftOut(
        commits.map(({ sha }) => ({ sha, action: dropped.includes(sha) ? 'drop' : 'pick' })),
        commits,
      ).map(({ sha }) => sha);
    expect(left()).toEqual([]);
    expect(left('a', 'b')).toEqual([]);
    expect(left('a', 'own2')).toEqual(['own2']);
    expect(left('own2', 'own1')).toEqual(['own1', 'own2']);
  });
});
