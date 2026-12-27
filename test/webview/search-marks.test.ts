import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommitMeta, SearchQuery } from '../../src/shared/models';
import type { CommitMatch } from '../../src/shared/searchMatch';
import type { HostRpc } from '../../src/webview/bridge/host';
import { rowQuotes, SearchMarks } from '../../src/webview/graph/searchMarks';

const sha = (index: number) => index.toString(16).padStart(40, '0');

const commit = (index: number, parts: Partial<CommitMeta> = {}): CommitMeta =>
  ({
    sha: sha(index),
    subject: 'Fix the parser',
    author: 'Alice Doe',
    authorEmail: 'alice@example.com',
    ...parts,
  }) as CommitMeta;

/** A search over a host that answers with `matches` (or fails, for a repository named `broken`). */
function setup(query: SearchQuery & { hash?: string }, matches: readonly CommitMatch[] = []) {
  const calls: { repoId: string; shas: readonly string[] }[] = [];
  const rpc = {
    call: (method: string, params: { repoId: string; shas: readonly string[] }) => {
      expect(method).toBe('log.matches');
      calls.push({ repoId: params.repoId, shas: params.shas });
      if (params.repoId === 'broken') return Promise.reject(new Error('gone'));
      return Promise.resolve(
        params.shas.map((id) => matches.find((match) => match.sha === id) ?? { sha: id }),
      );
    },
  } as unknown as HostRpc;
  const marks = new SearchMarks(query, rpc);
  let changes = 0;
  marks.subscribe(() => changes++);
  return {
    marks,
    calls,
    changes: () => changes,
    settle: () => vi.advanceTimersByTimeAsync(100),
  };
}

const all = { author: true, sha: true };

describe('reading where a search matched', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('asks git only for what the log does not have', () => {
    expect(setup({ text: 'parser' }).marks.asks(commit(1))).toBe(false);
    expect(setup({ text: 'lexer' }).marks.asks(commit(1))).toBe(true);
    expect(setup({ author: 'alice' }).marks.asks(commit(1))).toBe(false);
    expect(setup({ author: 'alice', paths: ['src/'] }).marks.asks(commit(1))).toBe(true);
    expect(setup({ text: 'parser', changed: 'x' }).marks.asks(commit(1))).toBe(true);
  });

  it('batches Boolean file and line marks and requests missing description terms', async () => {
    expect(setup({ highlights: [{ author: 'Alice' }, { message: 'Fix' }] }).marks.asks(commit(1))).toBe(
      false,
    );
    expect(setup({ highlights: [{ message: 'Fix' }, { message: 'lexer' }] }).marks.asks(commit(1))).toBe(
      true,
    );
    expect(setup({ highlights: [{ paths: ['src'] }] }).marks.asks(commit(1))).toBe(true);
    const { marks, calls, settle } = setup({ highlights: [{ changed: 'log' }, { changed: 'graph' }] });
    expect(marks.asks(commit(1))).toBe(true);
    marks.wantDetail({ repoId: 'one', sha: sha(2) });
    marks.want([sha(1)], () => 'one');
    await settle();
    expect(calls).toEqual([{ repoId: 'one', shas: [sha(2), sha(1)] }]);
  });

  it('reads the rows once they settle, each from its repository, and remembers them', async () => {
    const { marks, calls, changes, settle } = setup({ text: 'lexer' }, [
      { sha: sha(1), description: { text: 'the lexer', marks: [[4, 9]] } },
    ]);
    const repoOf = (id: string) => (id === sha(2) ? 'broken' : 'one');
    marks.want([sha(9)], repoOf);
    marks.want([sha(1), sha(2), sha(3)], repoOf);
    expect(calls).toEqual([]);
    await settle();
    expect(calls).toEqual([
      { repoId: 'one', shas: [sha(1), sha(3)] },
      { repoId: 'broken', shas: [sha(2)] },
    ]);
    expect(changes()).toBe(1);
    expect(marks.of(sha(1))?.description?.text).toBe('the lexer');
    // The same rows are not asked for again, not even the one that failed; others are.
    marks.want([sha(1), sha(2), sha(3)], repoOf);
    await settle();
    expect(calls).toHaveLength(2);
    marks.want([sha(1), sha(3), sha(4)], repoOf);
    await settle();
    expect(calls.slice(2)).toEqual([{ repoId: 'one', shas: [sha(4)] }]);
  });

  it('reads the commit in the details first, for changed lines only, and stops when told to', async () => {
    const changed = setup({ changed: 'x' });
    changed.marks.wantDetail({ repoId: 'two', sha: sha(7) });
    changed.marks.want([sha(1)], () => 'one');
    await changed.settle();
    expect(changed.calls).toEqual([
      { repoId: 'two', shas: [sha(7)] },
      { repoId: 'one', shas: [sha(1)] },
    ]);
    changed.marks.want([sha(2)], () => 'one');
    changed.marks.stop();
    await changed.settle();
    expect(changed.calls).toHaveLength(2);

    const text = setup({ text: 'lexer' });
    text.marks.wantDetail({ repoId: 'two', sha: sha(7) });
    await text.settle();
    expect(text.calls).toEqual([]);
  });
});

describe('what a row quotes', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** The quotes of a commit whose matches git told, as "icon place: text [matched] rest". */
  const quotes = async (
    query: SearchQuery & { hash?: string },
    match: Omit<CommitMatch, 'sha'> = {},
    meta = commit(1),
    shows = all,
  ) => {
    const { marks, settle } = setup(query, [{ sha: meta.sha, ...match }]);
    marks.want([meta.sha], () => 'one');
    await settle();
    return rowQuotes(marks, meta, shows).map(({ icon, place, text, marks: found, rest }) =>
      [`${icon} ${place}:`, text, `[${found.map(([a, b]) => text.slice(a, b)).join('|')}]`, rest]
        .filter(Boolean)
        .join(' '),
    );
  };
  const description = { text: 'the lexer and the parser', marks: [[4, 9]] } as const;

  it('nothing the row shows itself', async () => {
    expect(await quotes({ text: 'parser' }, { description })).toEqual([]);
    expect(await quotes({ author: 'doe' })).toEqual([]);
    expect(await quotes({ hash: '0000' })).toEqual([]);
  });

  it('the description, where the subject does not match', async () => {
    expect(await quotes({ text: 'lexer' }, { description })).toEqual([
      'note Description: the lexer and the parser [lexer]',
    ]);
  });

  it('quotes a second message term in the body when the first is visible in the subject', async () => {
    expect(await quotes({ highlights: [{ message: 'Fix' }, { message: 'lexer' }] }, { description })).toEqual(
      ['note Description: the lexer and the parser [lexer]'],
    );
  });

  it('an address, and a name or a hash whose column is hidden', async () => {
    expect(await quotes({ author: 'example.com' })).toEqual([
      'mail Author’s email: alice@example.com [example.com]',
    ]);
    expect(await quotes({ author: 'alice' }, {}, commit(1), { author: false, sha: true })).toEqual([
      'person Author: Alice Doe [Alice]',
    ]);
    const meta = commit(1, { sha: 'abcdef0123'.repeat(4) });
    expect(await quotes({ hash: 'abcd' }, {}, meta, { author: true, sha: false })).toEqual([
      'git-commit Hash: abcdef01 [abcd]',
    ]);
  });

  it('a changed line first, then files, then the description', async () => {
    const line = { path: 'src/a.ts', added: false, line: { text: 'let lexer;', marks: [[4, 9]] } } as const;
    expect(
      await quotes(
        { text: 'lexer', paths: ['src/'], changed: 'lexer' },
        { description, files: { first: 'src/a.ts', count: 3 }, changed: [line] },
      ),
    ).toEqual([
      'diff-single Removed line in src/a.ts: let lexer; [lexer]',
      'file Files: src/a.ts [src] and 2 more',
      'note Description: the lexer and the parser [lexer]',
    ]);
  });
});
