import { describe, expect, it } from 'vitest';
import { validJournal } from '../../src/core/ops/journal';
import { cleanCount, parseCleanDryRun } from '../../src/core/ops/plans/tidy';
import { actionLabel, pastTense } from '../../src/core/ops/verbs';
import { appendIgnorePatterns, ignorePattern } from '../../src/shared/ignore';

describe('ignore patterns', () => {
  it('anchors a file and its folder at the root, and matches an extension anywhere', () => {
    expect(ignorePattern('logs/today/debug.log', 'file')).toBe('/logs/today/debug.log');
    expect(ignorePattern('logs/today/debug.log', 'folder')).toBe('/logs/today/');
    expect(ignorePattern('logs/today/debug.log', 'extension')).toBe('*.log');
    expect(ignorePattern('debug.log', 'file')).toBe('/debug.log');
  });

  it('has no pattern where there is nothing to name', () => {
    // At the root there is no folder to ignore but the repository itself.
    expect(ignorePattern('debug.log', 'folder')).toBeUndefined();
    expect(ignorePattern('Makefile', 'extension')).toBeUndefined();
    expect(ignorePattern('config/.env', 'extension')).toBeUndefined();
    expect(ignorePattern('notes.', 'extension')).toBeUndefined();
    expect(ignorePattern('archive.tar.gz', 'extension')).toBe('*.gz');
    expect(ignorePattern('.env.local', 'extension')).toBe('*.local');
    // A pattern is one line.
    expect(ignorePattern('odd\nname.txt', 'file')).toBeUndefined();
  });

  it('escapes what gitignore would read as a wildcard, and spaces at the end', () => {
    expect(ignorePattern('notes/[draft] what?.md', 'file')).toBe('/notes/\\[draft] what\\?.md');
    expect(ignorePattern('a*b/c.txt', 'folder')).toBe('/a\\*b/');
    expect(ignorePattern('back\\slash.txt', 'file')).toBe('/back\\\\slash.txt');
    expect(ignorePattern('my file.txt', 'file')).toBe('/my file.txt');
    expect(ignorePattern('trailing  ', 'file')).toBe('/trailing\\ \\ ');
    expect(ignorePattern('report.old ', 'extension')).toBe('*.old\\ ');
    // Anchored, a name that starts like a comment or a negation needs no escape.
    expect(ignorePattern('#notes', 'file')).toBe('/#notes');
    expect(ignorePattern('!important', 'file')).toBe('/!important');
  });
});

describe('adding patterns to an ignore file', () => {
  it('appends each pattern on its own line, after what is there', () => {
    expect(appendIgnorePatterns('node_modules/\n', ['/debug.log'])).toEqual({
      text: 'node_modules/\n/debug.log\n',
      added: ['/debug.log'],
    });
    expect(appendIgnorePatterns('', ['/a', '/b/']).text).toBe('/a\n/b/\n');
  });

  it('does not add a pattern twice', () => {
    const text = '# build output\ndist/\n*.log\n';
    expect(appendIgnorePatterns(text, ['*.log'])).toEqual({ text, added: [] });
    expect(appendIgnorePatterns(text, ['*.log', '/x', '/x']).added).toEqual(['/x']);
    // git drops spaces at the end of a line, unless they are escaped.
    expect(appendIgnorePatterns('*.log  \n', ['*.log']).added).toEqual([]);
    expect(appendIgnorePatterns('/name\\ \n', ['/name']).added).toEqual(['/name']);
    expect(appendIgnorePatterns('/name\\ \n', ['/name\\ ']).added).toEqual([]);
    // A comment that mentions it, or a longer pattern, is not it.
    expect(appendIgnorePatterns('# *.log\nlogs/*.log\n', ['*.log']).added).toEqual(['*.log']);
  });

  it('keeps the file’s line endings', () => {
    expect(appendIgnorePatterns('dist/\r\n*.tmp\r\n', ['/a', '/b']).text).toBe(
      'dist/\r\n*.tmp\r\n/a\r\n/b\r\n',
    );
    expect(appendIgnorePatterns('dist/\r\n*.tmp\r\n', ['*.tmp']).added).toEqual([]);
  });

  it('ends with a line break only if the file did', () => {
    expect(appendIgnorePatterns('dist/', ['/a']).text).toBe('dist/\n/a');
    expect(appendIgnorePatterns('dist/\r\nout/', ['/a']).text).toBe('dist/\r\nout/\r\n/a');
    expect(appendIgnorePatterns('dist/\n\n', ['/a']).text).toBe('dist/\n\n/a\n');
  });

  it('reads past a byte order mark', () => {
    expect(appendIgnorePatterns('﻿*.log\n', ['*.log']).added).toEqual([]);
  });
});

describe('what a clean would delete', () => {
  it('reads git’s dry run: files, folders, and names git quotes', () => {
    const entries = parseCleanDryRun(
      [
        'Would remove .env.local',
        'Would remove build/',
        'Would remove new file.txt',
        'Would remove "quo\\"te.txt"',
        'Would remove "tab\\tname.txt"',
        'Would skip repository nested/',
        '',
      ].join('\n'),
    );
    expect(entries).toEqual(['.env.local', 'build/', 'new file.txt', 'quo"te.txt', 'tab\tname.txt']);
    expect(parseCleanDryRun('')).toEqual([]);
  });

  it('counts files and folders apart', () => {
    expect(cleanCount(['a.txt'])).toBe('1 file');
    expect(cleanCount(['a.txt', 'b.txt', 'build/'])).toBe('2 files and 1 folder');
    expect(cleanCount(['build/', 'tmp/'])).toBe('2 folders');
  });
});

describe('stop tracking and clean, in words and in the journal', () => {
  it('names their buttons and their confirmations', () => {
    expect(actionLabel({ kind: 'stopTracking', paths: ['a.txt'] })).toBe('Stop tracking');
    expect(actionLabel({ kind: 'clean' })).toBe('Delete files');
    expect(pastTense('Stop tracking logs/')).toBe('Stopped tracking logs/');
    expect(pastTense('Clean the working tree')).toBe('Cleaned the working tree');
  });

  it('keeps what Undo needs of them, when it checks out', () => {
    const sha = 'a'.repeat(40);
    const state = { branch: 'main', head: sha, refs: { 'refs/heads/main': sha } };
    const entry = { id: '1', title: 'Stop tracking a.txt', before: state, after: state, snapshot: sha };
    const kept = validJournal({
      undo: [
        { ...entry, paths: ['.gitignore'], stoppedTracking: ['a.txt', 'logs'] },
        { ...entry, paths: [], cleaned: true },
      ],
      redo: [],
    });
    expect(kept?.undo.map((item) => [item.stoppedTracking, item.cleaned])).toEqual([
      [['a.txt', 'logs'], undefined],
      [undefined, true],
    ]);
    // Paths go to git: nothing but paths inside the repository.
    for (const stoppedTracking of ['a.txt', ['/etc/passwd'], [''], [7], null])
      expect(validJournal({ undo: [{ ...entry, stoppedTracking }], redo: [] })).toBeUndefined();
    expect(validJournal({ undo: [{ ...entry, cleaned: 'yes' }], redo: [] })).toBeUndefined();
  });
});
