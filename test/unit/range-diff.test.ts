import { describe, expect, it } from 'vitest';
import { parseRangeDiff } from '../../src/core/parsers/rangeDiff';
import { comparablePatch, parseCommitChanges } from '../../src/core/repo/commitChanges';
import { rewriteStatus, type Fingerprint } from '../../src/core/repo/rewriteCompare';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const D = 'd'.repeat(40);

describe('git range-diff output', () => {
  it('reads each kind of pair: the same, different, only before, only after', () => {
    const stdout = [
      `1:  ${A} = 1:  ${B} Add the parser`,
      `2:  ${B} ! 2:  ${C} Fix the lexer`,
      `3:  ${C} < -:  ${'-'.repeat(40)} Work in progress`,
      `-:  ${'-'.repeat(40)} > 3:  ${D} Add tests`,
      '',
    ].join('\n');
    expect(parseRangeDiff(stdout)).toEqual([
      { old: A, new: B, mark: '=', subject: 'Add the parser' },
      { old: B, new: C, mark: '!', subject: 'Fix the lexer' },
      { old: C, mark: '<', subject: 'Work in progress' },
      { new: D, mark: '>', subject: 'Add tests' },
    ]);
  });

  it('keeps subjects as they are: quotes, markers, hashes, spaces, none at all', () => {
    const subjects = [
      'two "quoted" <b> & more',
      '= ! < > are only marks before a subject',
      `1:  ${A} = 1:  ${B} a subject that looks like a pair`,
      'Ünïcödé — 日本語 🎉',
      '  indented, and trailing spaces  ',
      '-:  ------- > 9:  1a2b3c4',
    ];
    const stdout = subjects.map((subject, index) => `${index + 1}:  ${A} ! ${index + 1}:  ${B} ${subject}`);
    expect(parseRangeDiff(stdout.join('\n')).map((pair) => pair.subject)).toEqual(subjects);
    // A commit without a message: git prints nothing after the hash (or just the space).
    expect(parseRangeDiff(`1:  ${A} = 1:  ${B}\n2:  ${A} = 2:  ${B} \n`)).toEqual([
      { old: A, new: B, mark: '=', subject: '' },
      { old: A, new: B, mark: '=', subject: '' },
    ]);
  });

  it('reads padded numbers, abbreviated and SHA-256 hashes, and Windows line ends', () => {
    const long = 'e'.repeat(64);
    const stdout = [
      ` 9:  1a2b3c4 =  9:  5d6e7f8 nine`,
      `10:  2b3c4d5 ! 10:  6e7f8a9 ten`,
      ` -:  ------- > 11:  7f8a9b0 eleven`,
      `11:  3c4d5e6 <  -:  ------- gone\r`,
      `1:  ${long} = 1:  ${long} sha256`,
    ].join('\n');
    expect(parseRangeDiff(stdout)).toEqual([
      { old: '1a2b3c4', new: '5d6e7f8', mark: '=', subject: 'nine' },
      { old: '2b3c4d5', new: '6e7f8a9', mark: '!', subject: 'ten' },
      { new: '7f8a9b0', mark: '>', subject: 'eleven' },
      { old: '3c4d5e6', mark: '<', subject: 'gone' },
      { old: long, new: long, mark: '=', subject: 'sha256' },
    ]);
  });

  it('skips the diff between two patches, should git print it', () => {
    const stdout = [
      `1:  ${A} ! 1:  ${B} one: change c`,
      '    @@ Commit message',
      '     ',
      '      ## f.txt ##',
      '     @@',
      '    - a',
      '    + A',
      '      b',
      '     -c',
      '     +C',
      // A line of a message that reads like a pair is indented like the rest of the diff.
      `    -1:  ${A} = 1:  ${B} quoted in a message`,
      `2:  ${C} = 2:  ${D} two`,
      '',
    ].join('\n');
    expect(parseRangeDiff(stdout).map((pair) => pair.subject)).toEqual(['one: change c', 'two']);
    expect(parseRangeDiff('')).toEqual([]);
    expect(parseRangeDiff('fatal: not a range\n')).toEqual([]);
  });
});

describe('what a rewrite made of a pair', () => {
  const commit = (overrides: Partial<Fingerprint> = {}): Fingerprint => ({
    message: 'Fix the lexer',
    author: 'Alice <alice@example.com>',
    changes: 'x',
    ...overrides,
  });

  it('follows git for pairs that are the same, and for commits alone', () => {
    expect(rewriteStatus('=', undefined, undefined)).toBe('unchanged');
    expect(rewriteStatus('<', undefined, undefined)).toBe('dropped');
    expect(rewriteStatus('>', undefined, undefined)).toBe('added');
  });

  it('tells a pair git found different by what differs', () => {
    expect(rewriteStatus('!', commit(), commit({ changes: 'y' }))).toBe('changed');
    // The changes differ: that is what it says, whatever else does.
    expect(rewriteStatus('!', commit(), commit({ changes: 'y', message: 'Reworded' }))).toBe('changed');
    expect(rewriteStatus('!', commit(), commit({ message: 'Reworded' }))).toBe('message');
    expect(rewriteStatus('!', commit(), commit({ message: 'Reworded', author: 'Bob <b@x>' }))).toBe(
      'message',
    );
    expect(rewriteStatus('!', commit(), commit({ author: 'Bob <bob@example.com>' }))).toBe('author');
    // Nothing Lanefold compares differs.
    expect(rewriteStatus('!', commit(), commit())).toBe('unchanged');
    // The commits could not be read: git's word stands.
    expect(rewriteStatus('!', undefined, commit())).toBe('changed');
  });
});

describe('a commit’s changes, made to compare', () => {
  it('drops what a rebase changes although the change is the same', () => {
    const patch = [
      'diff --git a/src/app.ts b/src/app.ts',
      'index 71ac1b5791204c80666ab1a4f9886b79e982739c..3f899ea7ab51da801dbacbf633c168b0591d7765 100644',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -10,7 +12,8 @@ export function start() {',
      ' context',
      '-index of the old line',
      '+@@ -1 +1 @@ not a hunk header: a line of the file',
      '@@ -40 +42,0 @@',
      '-similarity index 90%',
      '\\ No newline at end of file',
      '',
    ].join('\n');
    expect(comparablePatch(patch).split('\n')).toEqual([
      'diff --git a/src/app.ts b/src/app.ts',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ export function start() {',
      ' context',
      '-index of the old line',
      '+@@ -1 +1 @@ not a hunk header: a line of the file',
      '@@',
      '-similarity index 90%',
      '\\ No newline at end of file',
      '',
    ]);
  });

  it('keeps a rename’s paths and modes, not how alike the files are', () => {
    const patch = [
      'diff --git a/old name.txt b/new name.txt',
      'old mode 100644',
      'new mode 100755',
      'similarity index 87%',
      'rename from old name.txt',
      'rename to new name.txt',
      'index 1111111111111111111111111111111111111111..2222222222222222222222222222222222222222',
      '--- a/old name.txt\t',
      '+++ b/new name.txt\t',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      '',
    ].join('\n');
    expect(comparablePatch(patch).split('\n').slice(0, 7)).toEqual([
      'diff --git a/old name.txt b/new name.txt',
      'old mode 100644',
      'new mode 100755',
      'rename from old name.txt',
      'rename to new name.txt',
      '--- a/old name.txt\t',
      '+++ b/new name.txt\t',
    ]);
  });

  it('keeps the hashes of a binary file: they are all its patch says', () => {
    const patch = [
      'diff --git a/logo.png b/logo.png',
      'index 20b5be91886d0b6f26dc98a225c0dac05fe2c86e..88f37001cec36655decf891d4244853aaa51a00a 100644',
      'Binary files a/logo.png and b/logo.png differ',
      '',
    ].join('\n');
    expect(comparablePatch(patch)).toBe(patch);
  });

  it('reads commits apart, each with its author, message, files and their patches', () => {
    const zeros = '0'.repeat(40);
    const stdout = [
      // Two files, one renamed; a message of several lines.
      `\0\0${A}\0Alice Archer <alice@example.com>\0four\n\nbody line\n\0\0\n`,
      `:000000 120000 ${zeros} ${B} A\0link\0`,
      `:100644 100644 ${C} ${C} R100\0n.txt\0m Ã¶.txt\0`,
      '1\t0\tlink\0',
      '0\t0\t\0n.txt\0m Ã¶.txt\0',
      '\0',
      `diff --git a/link b/link\nnew file mode 120000\nindex ${zeros}..${B}\n--- /dev/null\n+++ b/link\n@@ -0,0 +1 @@\n+f.txt\n\\ No newline at end of file\n`,
      'diff --git a/n.txt b/m Ã¶.txt\nsimilarity index 100%\nrename from n.txt\nrename to m Ã¶.txt\n',
      // A commit without changes, and without a message.
      `\0\0${B}\0Bob <bob@example.com>\0\0\0\n`,
      // A link that became a file: one file, two pieces of patch.
      `\0\0${C}\0Carol <carol@example.com>\0five typechange\n\0\0\n`,
      `:120000 100644 ${B} ${D} T\0link\0`,
      '1\t1\tlink\0',
      '\0',
      `diff --git a/link b/link\ndeleted file mode 120000\nindex ${B}..${zeros}\n--- a/link\n+++ /dev/null\n@@ -1 +0,0 @@\n-f.txt\n\\ No newline at end of file\n`,
      `diff --git a/link b/link\nnew file mode 100644\nindex ${zeros}..${D}\n--- /dev/null\n+++ b/link\n@@ -0,0 +1 @@\n+now a file\n`,
    ].join('');
    const commits = parseCommitChanges(stdout);
    expect(commits.map((commit) => [commit.sha, commit.author, commit.message])).toEqual([
      [A, 'Alice Archer <alice@example.com>', 'four\n\nbody line'],
      [B, 'Bob <bob@example.com>', ''],
      [C, 'Carol <carol@example.com>', 'five typechange'],
    ]);
    // Paths are read as the UTF-8 they are; patches keep git's bytes.
    expect(
      commits[0]!.files.map((change) => [change.file.status, change.file.oldPath, change.file.path]),
    ).toEqual([
      ['A', undefined, 'link'],
      ['R', 'n.txt', 'm ö.txt'],
    ]);
    expect(commits[0]!.files[0]!.patch).toBe(
      'diff --git a/link b/link\nnew file mode 120000\n--- /dev/null\n+++ b/link\n@@\n+f.txt\n\\ No newline at end of file\n',
    );
    expect(commits[0]!.files[1]!.patch).toBe(
      'diff --git a/n.txt b/m Ã¶.txt\nrename from n.txt\nrename to m Ã¶.txt\n',
    );
    expect(commits[1]!.files).toEqual([]);
    expect(commits[2]!.files).toHaveLength(1);
    expect(commits[2]!.files[0]!.file).toMatchObject({
      status: 'T',
      path: 'link',
      additions: 1,
      deletions: 1,
    });
    expect(commits[2]!.files[0]!.patch.match(/^diff --git /gm)).toHaveLength(2);
  });

  it('refuses a patch whose pieces do not match the files', () => {
    const stdout = [
      `\0\0${A}\0Alice <a@x>\0one\n\0\0\n`,
      `:100644 100644 ${B} ${C} M\0a.txt\0`,
      '1\t1\ta.txt\0',
      '\0',
      'diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-a\n+b\n',
      'diff --git a/b.txt b/b.txt\n--- a/b.txt\n+++ b/b.txt\n@@ -1 +1 @@\n-a\n+b\n',
    ].join('');
    expect(() => parseCommitChanges(stdout)).toThrow(/could not tell the files/);
  });
});
