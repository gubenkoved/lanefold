import { describe, expect, it } from 'vitest';
import { describeHookRefusal, hookOutput } from '../../src/core/ops/hooks';
import { rankAuthors } from '../../src/core/repo/authors';
import { parseIdentity, withCoAuthors } from '../../src/shared/commitMessage';

const BOB = 'Bob Builder <bob@example.com>';
const CAROL = 'Carol Chen <carol@example.com>';

describe('identities', () => {
  it('reads “Name <email>”, and nothing else', () => {
    expect(parseIdentity('Ada Lovelace <ada@example.com>')).toEqual({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
    });
    expect(parseIdentity('  Ada   <ada@example.com>  ')).toEqual({ name: 'Ada', email: 'ada@example.com' });
    expect(parseIdentity('O’Brien, Pat (Ops) <pat@example.com>')?.name).toBe('O’Brien, Pat (Ops)');
    for (const text of [
      '',
      'Ada',
      'ada@example.com',
      '<ada@example.com>',
      'Ada <>',
      'Ada <a b@example.com>',
      'Ada <ada@example.com> and more',
      'Ada <ada@example.com> <x@y>',
      'Ada\nLovelace <ada@example.com>',
    ])
      expect(parseIdentity(text), text).toBeUndefined();
  });
});

describe('co-author trailers', () => {
  it('adds them after one blank line', () => {
    expect(withCoAuthors('Subject', [BOB])).toBe(`Subject\n\nCo-authored-by: ${BOB}`);
    expect(withCoAuthors('Subject\n\nBody text.\n\n\n', [BOB, CAROL])).toBe(
      `Subject\n\nBody text.\n\nCo-authored-by: ${BOB}\nCo-authored-by: ${CAROL}`,
    );
  });

  it('joins the trailers a message already ends in', () => {
    const signed = 'Subject\n\nBody.\n\nSigned-off-by: Dan <dan@example.com>';
    expect(withCoAuthors(signed, [BOB])).toBe(`${signed}\nCo-authored-by: ${BOB}`);
    // A subject, or a body line, that only looks like a trailer is not a block of them.
    expect(withCoAuthors('Fix: the cache', [BOB])).toBe(`Fix: the cache\n\nCo-authored-by: ${BOB}`);
    expect(withCoAuthors('Subject\n\nNote: see below\nand more', [BOB])).toBe(
      `Subject\n\nNote: see below\nand more\n\nCo-authored-by: ${BOB}`,
    );
  });

  it('credits nobody twice, whatever the spelling', () => {
    expect(withCoAuthors('Subject', [BOB, 'Bobby <BOB@example.com>', CAROL, CAROL])).toBe(
      `Subject\n\nCo-authored-by: ${BOB}\nCo-authored-by: ${CAROL}`,
    );
    const credited = `Subject\n\nco-authored-by:  ${BOB}`;
    expect(withCoAuthors(credited, [BOB])).toBe(credited);
    expect(withCoAuthors(credited, [BOB, CAROL])).toBe(`${credited}\nCo-authored-by: ${CAROL}`);
  });

  it('leaves the message as it is without anyone to credit', () => {
    expect(withCoAuthors('Subject\n', [])).toBe('Subject\n');
    expect(withCoAuthors('Subject', ['not an identity'])).toBe('Subject');
    expect(withCoAuthors('', [BOB])).toBe(`Co-authored-by: ${BOB}`);
  });
});

describe('recent authors', () => {
  it('ranks people by commits, tells them apart by address, and leaves oneself out', () => {
    const log = [
      'Carol Chen\0carol@example.com',
      'Bob Builder\0bob@example.com',
      'Me\0me@example.com',
      'Robert\0BOB@example.com',
      'Dan Dubois\0dan@example.com',
      'Me\0me@example.com',
      // Nothing that could not be written back as “Name <email>”.
      '\0nobody@example.com',
      'No Address\0',
      'Odd <Name>\0odd@example.com',
      '',
    ].join('\n');
    expect(rankAuthors(log, 'ME@example.com')).toEqual([
      'Bob Builder <bob@example.com>',
      'Carol Chen <carol@example.com>',
      'Dan Dubois <dan@example.com>',
    ]);
    expect(rankAuthors(log)[0]).toBe('Bob Builder <bob@example.com>');
    expect(rankAuthors(log)).toContain('Me <me@example.com>');
    expect(rankAuthors('')).toEqual([]);
  });
});

describe('what a refusing hook printed', () => {
  it('is shown as text: no colour codes, no blank lines around it', () => {
    expect(hookOutput('\n\n\u001b[31merror\u001b[0m  Unexpected console statement  \n\n1 problem\n\n')).toBe(
      'error  Unexpected console statement\n\n1 problem',
    );
    expect(hookOutput('')).toBe('');
    // Progress that overwrites itself ends up as lines.
    expect(hookOutput('Linting 1/2\rLinting 2/2\r\nfailed\n')).toBe('Linting 1/2\nLinting 2/2\nfailed');
  });

  it('keeps the first lines of a long output, and says how many more there were', () => {
    const lines = Array.from({ length: 45 }, (_, index) => `problem ${index + 1}`);
    const shown = hookOutput(lines.join('\n')).split('\n');
    expect(shown).toHaveLength(41);
    expect(shown[39]).toBe('problem 40');
    expect(shown[40]).toBe('… and 5 more lines (the Git Console has them all)');
    expect(hookOutput('x'.repeat(500))).toBe(`${'x'.repeat(400)}…`);
  });

  it('names the hook, and the way past it only where there is one', () => {
    const refusal = { hooks: ['pre-commit'], output: 'lint failed', skippable: true };
    expect(describeHookRefusal(refusal, true)).toBe(
      'The pre-commit hook refused the commit. To commit anyway, tick “Skip hooks” under More options.',
    );
    // A commit some other operation makes has no such option.
    expect(describeHookRefusal(refusal, false)).toBe('The pre-commit hook refused the commit.');
    expect(
      describeHookRefusal(
        { hooks: ['pre-commit', 'prepare-commit-msg', 'commit-msg'], output: '', skippable: true },
        false,
      ),
    ).toBe('A hook (pre-commit, prepare-commit-msg or commit-msg) refused the commit. It printed nothing.');
  });
});
