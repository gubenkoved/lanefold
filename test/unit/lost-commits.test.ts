import { describe, expect, it } from 'vitest';
import { isStashCommit, parseCommitRecords, parseDanglingCommits } from '../../src/core/repo/lostCommits';
import { lostTitle } from '../../src/webview/views/reflog/lostText';

const sha = (digit: string) => digit.repeat(40);

describe('finding lost commits', () => {
  it('takes the dangling commits out of what git fsck prints', () => {
    const stdout = [
      `dangling commit ${sha('a')}`,
      `dangling blob ${sha('b')}`,
      `dangling tree ${sha('c')}`,
      `dangling tag ${sha('d')}`,
      // SHA-256 repositories have longer names; Windows ends lines with a carriage return too.
      `dangling commit ${'e'.repeat(64)}\r`,
      `unreachable commit ${sha('f')}`,
      'dangling commit not-a-hash',
      `dangling commit ${'1'.repeat(12)}`,
      'Checking connectivity: 12, done.',
      '',
    ].join('\n');
    expect(parseDanglingCommits(stdout)).toEqual([sha('a'), 'e'.repeat(64)]);
    expect(parseDanglingCommits('')).toEqual([]);
  });

  it('reads commits with their parents, author, time and subject', () => {
    const stdout = [
      sha('a'),
      `${sha('1')} ${sha('2')} ${sha('3')}`,
      'Carol Chen',
      '1700000000',
      'On main: half an idea',
      sha('b'),
      '',
      'Dan Dubois',
      '1690000000',
      'Start: with a colon',
      '',
    ].join('\0');
    expect(parseCommitRecords(stdout)).toEqual([
      {
        sha: sha('a'),
        parents: [sha('1'), sha('2'), sha('3')],
        author: 'Carol Chen',
        time: 1700000000,
        subject: 'On main: half an idea',
      },
      { sha: sha('b'), parents: [], author: 'Dan Dubois', time: 1690000000, subject: 'Start: with a colon' },
    ]);
    expect(parseCommitRecords('')).toEqual([]);
  });

  it('tells a stash by its shape: the commit of the index as second parent, made on the first', () => {
    const base = sha('1');
    const index = { parents: [base], subject: 'index on main: 1111111 Base' };
    expect(isStashCommit({ parents: [base, sha('2')] }, index)).toBe(true);
    // With untracked files, a third parent holds them.
    expect(isStashCommit({ parents: [base, sha('2'), sha('3')] }, index)).toBe(true);
    // The ones Lanefold makes of changes git is about to discard.
    expect(
      isStashCommit({ parents: [base, sha('2')] }, { parents: [base], subject: 'index before Abort' }),
    ).toBe(true);
    // An ordinary commit, and a merge of a branch of one commit (the same parents, another name).
    expect(isStashCommit({ parents: [base] }, undefined)).toBe(false);
    expect(isStashCommit({ parents: [base, sha('2')] }, { parents: [base], subject: 'Side work' })).toBe(
      false,
    );
    // A merge whose second parent was made elsewhere, an octopus merge, a second parent not read.
    expect(isStashCommit({ parents: [base, sha('2')] }, { ...index, parents: [sha('9')] })).toBe(false);
    expect(isStashCommit({ parents: [base, sha('2'), sha('3'), sha('4')] }, index)).toBe(false);
    expect(isStashCommit({ parents: [base, sha('2')] }, undefined)).toBe(false);
  });

  it('calls a dropped stash what the stash list called it, and a commit by its subject', () => {
    expect(lostTitle({ subject: 'Hourly view: wind and rain' })).toBe('Hourly view: wind and rain');
    expect(
      lostTitle({
        subject: 'On main: half an idea',
        stash: { message: 'half an idea', generated: false, branch: 'main' },
      }),
    ).toBe('half an idea');
    expect(
      lostTitle({
        subject: 'WIP on topic: 1a2b3c4 Add things',
        stash: { message: '1a2b3c4 Add things', generated: true, branch: 'topic' },
      }),
    ).toBe('WIP on topic');
    expect(
      lostTitle({
        subject: 'WIP on (no branch): 1a2b3c4 x',
        stash: { message: '1a2b3c4 x', generated: true },
      }),
    ).toBe('WIP on a detached HEAD');
  });
});
