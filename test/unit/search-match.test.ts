import { describe, expect, it } from 'vitest';
import { readSearchMatches } from '../../src/core/log/searchMatches';
import type { Repository } from '../../src/core/repo/repository';
import { parseSearch } from '../../src/shared/models';
import {
  around,
  pieces,
  quoteDescription,
  quoteLine,
  searchMatcher,
  within,
  wordMatcher,
  type Span,
} from '../../src/shared/searchMatch';

/** The matcher of what is typed in the search box. */
const typed = (search: string, regex = false) => searchMatcher({ ...parseSearch(search), regex });

/** A text with its marks written into it. */
const shown = (text: string, marks: readonly Span[]) =>
  pieces(text, marks)
    .map((piece) => (piece.mark ? `[${piece.text}]` : piece.text))
    .join('');

const inMessage = (search: string, text: string, regex = false) =>
  shown(text, typed(search, regex).message(text));

describe('where a search matched', () => {
  it('reads one set of files and one patch for all positive leaves in a batch', async () => {
    const sha = 'a'.repeat(40);
    const calls: string[][] = [];
    const repo = {
      async git(args: string[]) {
        calls.push(args);
        return { stdout: `${sha}\0:100644 100644 a b M\0src/file.ts\0` };
      },
      async gitStream(args: string[], push: (chunk: Buffer) => void) {
        calls.push(args);
        push(
          Buffer.from(`${sha}\ndiff --git a/test b/test\n--- a/test\n+++ b/test\n@@ -0,0 +1 @@\n+one two\n`),
        );
      },
    } as unknown as Repository;
    const [match] = await readSearchMatches(repo, [{ sha, message: 'one', parents: [] }], {
      highlights: [{ paths: ['src'] }, { paths: ['docs'] }, { changed: 'one' }, { changed: 'two' }],
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]?.slice(-3)).toEqual(['--', 'src', 'docs']);
    expect(calls[1]).not.toContain('--');
    expect(match?.files).toEqual({ first: 'src/file.ts', count: 1 });
    expect(match?.changed?.[0]?.line).toEqual({
      text: 'one two',
      marks: [
        [0, 3],
        [4, 7],
      ],
    });
    // Only the path inside the same term limits that term's pickaxe.
    await readSearchMatches(repo, [{ sha, message: 'one', parents: [] }], {
      highlights: [{ changed: 'one', paths: ['src'] }, { paths: ['docs'] }],
    });
    expect(calls[3]?.slice(-3)).toEqual(['-Sone', '--', 'src']);
  });

  it('merges positive Boolean leaves within each field, even when their spans overlap', () => {
    const matcher = searchMatcher({
      highlights: [
        { message: 'gra', author: 'ali', paths: ['src'], hash: 'abcd', changed: 'retry' },
        { message: 'aph', author: ['lice', 'test'], paths: ['*.ts'], hash: 'abcdef', changed: 'tryCount' },
        { text: 'main' },
      ],
    });
    expect(matcher.message('Graph by Alice')).toEqual([[0, 5]]);
    expect(matcher.author('Alice', 'bob@test')).toEqual({ name: [[0, 5]], email: [[4, 8]] });
    expect(shown('src/a.ts', matcher.path('src/a.ts'))).toBe('[src]/a[.ts]');
    expect(matcher.changed('retryCount')).toEqual([[0, 10]]);
    expect(matcher.hash('abcdef12')).toEqual([[0, 6]]);
    expect(matcher.ref('origin/main')).toBe(true);
    expect(matcher.ref('origin/aph')).toBe(false);
    expect(matcher.needsDescription('Graph')).toBe(true);
    expect(matcher.needsDescription('Main graph')).toBe(false);
  });

  it('applies the regex switch to each positive expression and skips an empty set of leaves', () => {
    const matcher = searchMatcher({
      highlights: [{ message: '^log' }, { message: '[[:digit:]]+$' }],
      regex: true,
    });
    expect(shown('Log item 12', matcher.message('Log item 12'))).toBe('[Log] item [12]');
    const none = searchMatcher({ highlights: [] });
    expect(none.inMessages).toBe(false);
    expect(none.needsDescription('any')).toBe(false);
    expect(none.message('any')).toEqual([]);
  });

  it('marks the words of a message as git finds them: letter case aside, nothing else', () => {
    expect(inMessage('message:history', 'Keep History, and the history of it')).toBe(
      'Keep [History], and the [history] of it',
    );
    expect(inMessage('fix the log', 'fix: Fix the log')).toBe('fix: [Fix the log]');
    // As words, a pattern is only its characters.
    expect(inMessage('a.c', 'abc a.c')).toBe('abc [a.c]');
    expect(inMessage('message:(#12)', 'Retry (#12)')).toBe('Retry [(#12)]');
    // Two parts of a search are both marked, as one where they meet.
    expect(inMessage('message:graph view', 'The graph view')).toBe('The [graph] [view]');
    expect(inMessage('message:view iew', 'view')).toBe('[view]');
    // Characters whose capital is longer keep the marks in place.
    expect(inMessage('message:log', 'İİ log 😀 LOG')).toBe('İİ [log] 😀 [LOG]');
  });

  it('reads the parts of a search each in its own field', () => {
    const matcher = typed('file:src/webview author:alice message:fix #1a2b3c');
    expect(matcher.message('alice: fix src/webview')).toEqual([[7, 10]]);
    expect(matcher.path('src/webview/fix.ts')).toEqual([[0, 11]]);
    expect(matcher.hash('1a2b3c4d')).toEqual([[0, 6]]);
    expect(matcher.changed('fix')).toEqual([]);
    expect(matcher.inMessages).toBe(true);
    expect(typed('changed:fix').inMessages).toBe(false);
    // Nothing of a date is a word.
    expect(typed('after:2024-01-01').message('2024-01-01')).toEqual([]);
  });

  it('marks an author in the name, the email or both', () => {
    const at = (search: string, name: string, email: string, regex = false) => {
      const found = typed(search, regex).author(name, email);
      return [shown(name, found.name), shown(email, found.email)];
    };
    expect(at('@ali', 'Alice Doe', 'alice@example.com')).toEqual(['[Ali]ce Doe', '[ali]ce@example.com']);
    expect(at('@alice author:"Bob Builder"', 'Alice', 'a@x')).toEqual(['[Alice]', 'a@x']);
    expect(at('@alice author:"Bob Builder"', 'Bob Builder', 'b@x')).toEqual(['[Bob Builder]', 'b@x']);
    expect(at('author:example.com', 'Bob', 'bob@example.com')).toEqual(['Bob', 'bob@[example.com]']);
    // git matches “Name <email>” as one text.
    expect(at('author:"doe <al"', 'Alice Doe', 'alice@x.org')).toEqual(['Alice [Doe]', '[al]ice@x.org']);
    expect(at('author:^bob', 'Bob', 'bob@x.org', true)).toEqual(['[Bob]', 'bob@x.org']);
    // Plain text names an author too, unless the search has one of its own.
    expect(at('bob', 'Bob', 'b@x.org')).toEqual(['[Bob]', 'b@x.org']);
    expect(at('bob @alice', 'Alice Bob', 'a@x.org')).toEqual(['[Alice] Bob', 'a@x.org']);
  });

  it('marks a hash that starts so, typed as one or not', () => {
    const sha = '1a2b3c4d5e6f';
    expect(typed('#1a2b').hash(sha)).toEqual([[0, 4]]);
    expect(typed('1A2B3C4').hash(sha)).toEqual([[0, 7]]);
    // Too short to be taken for a hash.
    expect(typed('1a2b').hash(sha)).toEqual([]);
    expect(typed('#2b3c').hash(sha)).toEqual([]);
  });

  it('knows a branch or tag by its whole name', () => {
    const matcher = typed('main');
    expect(matcher.ref('main')).toBe(true);
    expect(matcher.ref('origin/main')).toBe(true);
    expect(matcher.ref('maintenance')).toBe(false);
    expect(typed('message:main').ref('main')).toBe(false);
  });

  it('marks what a path was found by: a folder, a file, the written part of a pattern', () => {
    const at = (search: string, path: string) => shown(path, typed(search).path(path));
    expect(at('file:src/', 'src/app/main.ts')).toBe('[src]/app/main.ts');
    expect(at('file:./src/app', 'src/app/main.ts')).toBe('[src/app]/main.ts');
    expect(at('file:src/app/main.ts', 'src/app/main.ts')).toBe('[src/app/main.ts]');
    expect(at('file::(literal)app/[slug]/a.ts', 'app/[slug]/a.ts')).toBe('[app/[slug]/a.ts]');
    expect(at('file::(literal)app/[slug]/a.ts', 'app/s/a.ts')).toBe('app/s/a.ts');
    // Never a part of a name, which git would not find either.
    expect(at('file:src/app', 'src/application.ts')).toBe('src/application.ts');
    expect(at('file:*.css', 'src/app/main.css')).toBe('src/app/main[.css]');
    expect(at('file:src/*/ma?n.[jt]s', 'src/app/x/main.ts')).toBe('[src/]app/x[/ma]i[n.]t[s]');
    expect(at('file:src file:*.ts', 'src/a.ts')).toBe('[src]/a[.ts]');
    // git's magic is not guessed at.
    expect(at('file:":(icase)SRC"', 'src/a.ts')).toBe('src/a.ts');
  });
});

describe('regular expressions as git reads them', () => {
  const at = (pattern: string, text: string) =>
    shown(text, searchMatcher({ message: pattern, regex: true }).message(text));

  it('are POSIX extended ones', () => {
    expect(at('^fix(es)?: ', 'Fixes: the log')).toBe('[Fixes: ]the log');
    expect(at('\\(#[0-9]+\\)$', 'Retry (#1) (#12)')).toBe('Retry (#1) [(#12)]');
    expect(at('[[:digit:]]{2,}', 'v1 v22 v333')).toBe('v1 v[22] v[333]');
    expect(at('[[:alpha:]_]+[[:space:]]', 'été_x y')).toBe('[été_x ]y');
    expect(at('\\<log\\>', 'the log, a logger')).toBe('the [log], a logger');
    // In brackets a backslash is itself, and so is “]” when it comes first.
    expect(at('[\\.]', 'a.b\\c')).toBe('a[.]b[\\]c');
    expect(at('[]x]', 'a]xb')).toBe('a[]x]b');
    // “\d” is a “d” to git, whatever JavaScript thinks of it.
    expect(at('\\d', 'd1')).toBe('[d]1');
    expect(at('a\\-b\\@c', 'a-b@c')).toBe('[a-b@c]');
    expect(at('x{,2}y', 'xxy')).toBe('[xxy]');
    expect(at('a{', 'a{b')).toBe('[a{]b');
    expect(at('ab+?c', 'ac abbc')).toBe('ac [abbc]');
    expect(at('/src/', 'in /src/x')).toBe('in [/src/]x');
  });

  it('match line by line: an expression does not reach over the end of one', () => {
    expect(at('^b.*$', 'a\nbc\nd')).toBe('a\n[bc]\nd');
    expect(at('a[^x]*', 'a1\n2')).toBe('[a1]\n2');
    // One that can match nothing marks nothing, and ends.
    expect(at('x*', 'aaa 😀')).toBe('aaa 😀');
  });

  it('mark nothing rather than fail or hang where JavaScript cannot follow', () => {
    for (const pattern of ['(', '*a', 'a\\', '[[.a.]]', '[[:nope:]]', '(?=a)', 'a)'])
      expect(at(pattern, 'a (b) [c]'), pattern).toBe('a (b) [c]');
    const long = 'a'.repeat(5000);
    const started = performance.now();
    for (const pattern of [
      '(a+)+b',
      '(a|a)*b',
      '(a|aa){2,}b',
      '((a*)x?)*b',
      '.*.*.*.*b',
      'a*a*a*b',
      '.*a.*b',
    ])
      expect(at(pattern, long), pattern).toBe(long);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('quoting the words around a match', () => {
  const quote = (search: string, message: string) => {
    const found = quoteDescription(message, typed(search));
    return found && shown(found.text, found.marks);
  };

  it('joins the lines of the paragraph, never the subject', () => {
    const message =
      'Keep the history\n\nA first paragraph.\n\nThe pane showed the\nhistory of one file\nand no more.\n\nBye.';
    expect(quote('message:history', message)).toBe('The pane showed the [history] of one file and no more.');
    expect(quote('message:keep', message)).toBeUndefined();
    expect(quote('message:nothing', message)).toBeUndefined();
  });

  it('keeps to the item of a list, and to a trailer', () => {
    const message =
      'Subject\n\n- one thing\n- another log\n  that goes on\n- a third\n\nReviewed-by: Al\nSigned-off-by: Log';
    expect(quote('message:log', message)).toBe('- another [log] that goes on');
    expect(quote('message:goes', message)).toBe('- another log that [goes] on');
    expect(quote('message:signed', message)).toBe('[Signed]-off-by: Log');
  });

  it('starts a few words before a match far into a long line', () => {
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
    const found = quoteDescription(`Subject\n\n${words} needle ${words}`, typed('needle'))!;
    expect(found.text).toMatch(/^…word\d+ /);
    expect(found.text.endsWith('…')).toBe(true);
    const [start, end] = found.marks[0]!;
    expect(found.text.slice(start, end)).toBe('needle');
    expect(start).toBeLessThanOrEqual(81);
  });

  it('leaves the indentation of a changed line out', () => {
    const line = '\t\tconst rowHeight = 26;';
    const found = quoteLine(line, typed('changed:rowheight').changed(line));
    expect(shown(found.text, found.marks)).toBe('const [rowHeight] = 26;');
  });

  it('cuts at a word, a folder, or never through a character', () => {
    const cut = (text: string, word: string, before: number, after = 100) => {
      const start = text.indexOf(word);
      const found = around({ text, marks: [[start, start + word.length]] }, before, after);
      return shown(found.text, found.marks);
    };
    expect(cut('one two three four', 'four', 7)).toBe('…three [four]');
    expect(cut('src/webview/graph/GraphView.css', '.css', 12)).toBe('…GraphView[.css]');
    expect(cut('abcdefghij', 'j', 3)).toBe('…ghi[j]');
    expect(cut('😀😀😀x', 'x', 3)).toBe('…😀😀[x]');
    expect(cut('one two', 'one', 0, 5)).toBe('[one] t…');
    // A match longer than there is room for is cut too.
    expect(cut('abcdefghij', 'cdefghij', 5, 4)).toBe('ab[cdef]…');
  });

  it('takes marks along with a part of a text', () => {
    expect(within([[2, 6], [8, 9]], 4, 8)).toEqual([[0, 2]]); // prettier-ignore
  });
});

describe('words a filter looks for', () => {
  const marked = (text: string, ...words: string[]) =>
    pieces(text, wordMatcher(words)(text))
      .map((piece) => (piece.mark ? `[${piece.text}]` : piece.text))
      .join('');

  it('are marked as they are, every time, in any case, those that touch in one', () => {
    expect(marked('Fix-fix.fixed', 'fix')).toBe('[Fix]-[fix].[fix]ed');
    expect(marked('abc', 'ab', 'bc')).toBe('[abc]');
    expect(marked('a.b a-b', 'a.b')).toBe('[a.b] a-b');
    expect(marked('main', '', 'zzz')).toBe('main');
    expect(marked('main')).toBe('main');
  });
});
