import { describe, expect, it } from 'vitest';
import {
  checkCount,
  checkFilePaths,
  checkLook,
  checkOneOf,
  checkReflogRef,
  checkRev,
} from '../../src/core/backend/params';
import { validJournal } from '../../src/core/ops/journal';

const SHA = 'a'.repeat(40);

describe('request checks', () => {
  it('clamps counts and rejects what is not a number', () => {
    expect(checkCount(undefined, 5000, 500)).toBe(500);
    expect(checkCount(12.7, 5000)).toBe(12);
    expect(checkCount(0, 5000)).toBe(1);
    expect(checkCount(1e9, 5000)).toBe(5000);
    expect(checkCount(Infinity, 5000)).toBe(5000);
    expect(() => checkCount('5', 5000)).toThrow('Not a count');
    expect(() => checkCount(Number.NaN, 5000)).toThrow('Not a count');
  });

  it('takes revisions that git never reads as options', () => {
    expect(checkRev('main...feature')).toBe('main...feature');
    expect(() => checkRev('--output=/tmp/x')).toThrow('looks like an option');
    expect(() => checkRev(42)).toThrow('Not a revision');
    expect(() => checkRev('')).toThrow('Empty revision');
    expect(() => checkRev('main\nHEAD')).toThrow('control characters');
  });

  it('takes HEAD or a branch’s full name as the ref of a reflog', () => {
    expect(checkReflogRef(undefined)).toBe('HEAD');
    expect(checkReflogRef('HEAD')).toBe('HEAD');
    expect(checkReflogRef('refs/heads/feature/login')).toBe('refs/heads/feature/login');
    expect(checkReflogRef('refs/remotes/origin/main')).toBe('refs/remotes/origin/main');
    for (const ref of [
      'main',
      'refs/tags/v1',
      'refs/stash',
      'refs/heads/',
      'refs/heads/-x',
      'refs/heads/a..b',
      'refs/heads/a b',
      'refs/heads/main\n--all',
      '--all',
      7,
    ])
      expect(() => checkReflogRef(ref)).toThrow('Not a branch');
  });

  it('takes one of the allowed values', () => {
    const modes = ['three-dot', 'two-dot'] as const;
    expect(checkOneOf(undefined, modes, 'three-dot')).toBe('three-dot');
    expect(checkOneOf('two-dot', modes, 'three-dot')).toBe('two-dot');
    expect(() => checkOneOf('four-dot', modes, 'three-dot')).toThrow('Not one of three-dot, two-dot');
  });

  it('takes the settings View options offers, with their own values only', () => {
    expect(checkLook('density', 'compact')).toEqual(['density', 'compact']);
    expect(() => checkLook('density', 'curved')).toThrow('Not one of compact, comfortable, spacious');
    expect(() => checkLook('density', ['compact'])).toThrow('Not one of');
    expect(() => checkLook('confirm', 'never')).toThrow('Not a setting Lanefold changes: confirm');
    expect(() => checkLook('constructor', 'compact')).toThrow('Not a setting');
  });

  it('takes lists of file paths only', () => {
    expect(checkFilePaths(['a.txt', 'src/b.ts'])).toEqual(['a.txt', 'src/b.ts']);
    expect(() => checkFilePaths('abc')).toThrow('Not a list of file paths');
    expect(() => checkFilePaths(['/etc/passwd'])).toThrow('Not a list of file paths');
    expect(() => checkFilePaths(['a\0b'])).toThrow('Not a list of file paths');
    expect(() => checkFilePaths([7])).toThrow('Not a list of file paths');
  });
});

describe('validJournal', () => {
  const state = { branch: 'main', head: SHA, refs: { 'refs/heads/main': SHA } };
  const entry = { id: '1', title: 'Commit', before: state, after: state };

  it('keeps a well-formed journal', () => {
    const journal = { id: 'j', undo: [entry], redo: [] };
    expect(validJournal(journal)).toEqual({ ...journal, pending: undefined, stop: undefined });
  });

  it('drops journals with entries that do not check out, without throwing on nulls', () => {
    expect(validJournal(null)).toBeUndefined();
    expect(validJournal({ undo: [{ ...entry, stash: null }], redo: [] })).toBeUndefined();
    expect(validJournal({ undo: [{ ...entry, stash: { removed: null } }], redo: [] })).toBeUndefined();
    expect(validJournal({ undo: [{ ...entry, snapshot: 'a'.repeat(50) }], redo: [] })).toBeUndefined();
    expect(
      validJournal({ undo: [{ ...entry, after: { refs: { 'refs/heads/-x': SHA } } }], redo: [] }),
    ).toBeUndefined();
  });

  it('keeps where a removed stash was on the list, when that is a count', () => {
    const removed = (below: unknown) => ({
      undo: [{ ...entry, stash: { removed: { sha: SHA, subject: 'On main: x', below } } }],
      redo: [],
    });
    expect(validJournal(removed(2))?.undo[0]?.stash?.removed).toEqual({
      sha: SHA,
      subject: 'On main: x',
      below: 2,
    });
    // Journals written before positions were kept have none.
    expect(validJournal(removed(undefined))?.undo).toHaveLength(1);
    for (const below of [-1, 1.5, '2', null]) expect(validJournal(removed(below))).toBeUndefined();
  });

  it('keeps the settings of deleted branches only for branch names, as pairs of text', () => {
    const settings = {
      'feature/x': [
        ['remote', 'origin'],
        ['merge', 'refs/heads/feature/x'],
      ],
    };
    expect(validJournal({ undo: [{ ...entry, branchSettings: settings }], redo: [] })?.undo).toHaveLength(1);
    for (const branchSettings of [
      { '-x': [['remote', 'origin']] },
      { 'a..b': [['remote', 'origin']] },
      { x: [['remote']] },
      { x: [['remote', 7]] },
      { x: 'remote=origin' },
      null,
    ])
      expect(validJournal({ undo: [{ ...entry, branchSettings }], redo: [] })).toBeUndefined();
  });

  it('drops a pending entry or stop record that does not check out, keeping the rest', () => {
    const journal = validJournal({ undo: [], redo: [], pending: { title: 7 }, stop: null });
    expect(journal).toEqual({ id: undefined, undo: [], redo: [], pending: undefined, stop: undefined });
  });
});
