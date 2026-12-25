import { describe, expect, it } from 'vitest';
import { checkRewriteTarget } from '../../src/core/backend/params';
import { validJournal } from '../../src/core/ops/journal';
import type { ReflogEntry, RewriteComparison, RewritePair, RewriteSide } from '../../src/shared/models';
import { compareTitle, restoreTabs, type CompareConfig } from '../../src/webview/state/tabs';
import {
  basisText,
  comparisonNotes,
  countsText,
  diffLines,
  pairLabel,
  statusSentence,
} from '../../src/webview/views/compare/rewriteText';
import { reflogBranches } from '../../src/webview/views/reflog/reflogText';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

const pair = (status: RewritePair['status'], old?: string, now?: string): RewritePair => ({
  status,
  ...(old ? { old: { sha: old, subject: 'Fix the lexer' } } : {}),
  ...(now ? { new: { sha: now, subject: 'Fix the lexer, again' } } : {}),
});

const side = (overrides: Partial<RewriteSide> = {}): RewriteSide => ({
  tip: A,
  base: C,
  commits: 3,
  merges: 0,
  capped: false,
  ...overrides,
});

const comparison = (overrides: Partial<RewriteComparison> = {}): RewriteComparison => ({
  a: A,
  b: 'feature',
  old: side(),
  new: side({ tip: B }),
  basis: 'trunk',
  basisName: 'main',
  cap: 200,
  pairs: [],
  ...overrides,
});

describe('a rewrite comparison in words', () => {
  it('counts what became of the commits, in one order, leaving out what there is none of', () => {
    const pairs = [
      pair('dropped', A),
      pair('unchanged', A, B),
      pair('changed', A, B),
      pair('unchanged', A, B),
      pair('unchanged', A, A),
    ];
    expect(countsText(pairs)).toBe('5 commits: 3 unchanged, 1 changed, 1 dropped');
    expect(countsText([pair('message', A, B)])).toBe('1 commit: 1 message only');
    expect(
      countsText([
        pair('added', undefined, B),
        pair('author', A, B),
        pair('message', A, B),
        pair('added', undefined, A),
      ]),
    ).toBe('4 commits: 1 message only, 1 author only, 2 added');
    expect(countsText([])).toBe('0 commits');
  });

  it('says which commits were compared', () => {
    expect(basisText(comparison())).toBe('the commits main lacks');
    expect(basisText(comparison({ basis: 'upstream', basisName: 'origin/feature' }))).toBe(
      'the commits on top of origin/feature',
    );
    // An edit in place starts after one commit; a rebase puts the branch on another.
    expect(basisText(comparison({ basis: 'target', basisName: undefined }))).toBe(
      'the commits after cccccccc',
    );
    expect(basisText(comparison({ basis: 'target', new: side({ tip: B, base: B }) }))).toBe(
      'the commits replayed onto bbbbbbbb',
    );
    expect(basisText(comparison({ basis: 'ancestor' }))).toBe('the commits since the two part, at cccccccc');
    expect(basisText(comparison({ basis: 'none', old: side({ base: undefined }) }))).toBe(
      'every commit: the two share none',
    );
  });

  it('notes what was left out, and when nothing was rewritten', () => {
    expect(comparisonNotes(comparison())).toEqual([]);
    expect(
      comparisonNotes(
        comparison({
          old: side({ commits: 1240, capped: true }),
          new: side({ tip: B, commits: 1310, capped: true }),
        }),
      ),
    ).toEqual([
      'Only the newest 200 commits of a side are compared: there are 1,240 commits before and 1,310 commits after. Commits near the cut may show as added or only before.',
    ]);
    expect(comparisonNotes(comparison({ old: side({ merges: 1 }) }))).toEqual([
      '1 merge commit is left out: git compares the commits they brought in.',
    ]);
    expect(
      comparisonNotes(comparison({ old: side({ merges: 1 }), new: side({ tip: B, merges: 2 }) })),
    ).toEqual(['3 merge commits are left out: git compares the commits they brought in.']);
    // The branch only moved forward, or back.
    expect(comparisonNotes(comparison({ basis: 'ancestor', old: side({ base: A, commits: 0 }) }))).toEqual([
      'feature has every commit of aaaaaaaa: nothing was rewritten, commits were added.',
    ]);
    expect(
      comparisonNotes(comparison({ basis: 'ancestor', new: side({ tip: B, base: B, commits: 0 }) })),
    ).toEqual(['aaaaaaaa has every commit of feature: nothing was rewritten, commits were left behind.']);
    // The same commit on both sides: the view says so itself.
    expect(
      comparisonNotes(comparison({ basis: 'ancestor', old: side({ base: A }), new: side({ base: A }) })),
    ).toEqual([]);
  });

  it('names a pair for a screen reader, and says what its status means', () => {
    expect(pairLabel(pair('changed', A, B))).toBe(
      'Changed: aaaaaaaa Fix the lexer, now bbbbbbbb Fix the lexer, again',
    );
    expect(pairLabel(pair('dropped', A))).toBe('Dropped: aaaaaaaa Fix the lexer');
    expect(pairLabel({ ...pair('folded', A), into: { sha: B, subject: 'Add the lexer' } })).toBe(
      'Folded in: aaaaaaaa Fix the lexer, now in bbbbbbbb Add the lexer',
    );
    expect(pairLabel(pair('added', undefined, B))).toBe('Added: bbbbbbbb Fix the lexer, again');
    // Not rewritten at all: one commit, said once.
    expect(pairLabel(pair('unchanged', A, A))).toBe('Unchanged: aaaaaaaa Fix the lexer, again');
    expect(statusSentence(pair('unchanged', A, A))).toBe(
      'The same commit on both sides: it was not rewritten.',
    );
    expect(statusSentence(pair('unchanged', A, B))).toBe(
      'The same message and the same changes, as a new commit.',
    );
    expect(statusSentence(pair('message', A, B))).toMatch(/^Only its message changed/);
    expect(statusSentence(pair('author', A, B))).toMatch(/^Only its author changed/);
    expect(statusSentence(pair('dropped', A))).toBe('It was left out: no commit after is like it.');
    expect(statusSentence(pair('changed', A, B))).toBe('Its changes differ.');
    expect(statusSentence(pair('changed', A, B), 2)).toBe(
      'Its changes differ: 2 commits were folded into it.',
    );
    // Only git's word for it: both reasons there can be.
    expect(statusSentence(pair('before', A))).toBe(
      'No commit after is like it: it was dropped, or folded into another one.',
    );
    expect(statusSentence(pair('added', undefined, B))).toMatch(/^Only after/);
  });

  it('shows two messages as one text: the lines that went, and those that came', () => {
    const before = 'Document search\n\nHow the box behaves, for the handbook.';
    const after = 'Document the search box\n\nHow the box behaves, for the handbook.\n\nReviewed.';
    expect(diffLines(before, after)).toEqual([
      { kind: 'removed', text: 'Document search' },
      { kind: 'added', text: 'Document the search box' },
      { kind: 'same', text: '' },
      { kind: 'same', text: 'How the box behaves, for the handbook.' },
      { kind: 'added', text: '' },
      { kind: 'added', text: 'Reviewed.' },
    ]);
    expect(diffLines('same', 'same')).toEqual([{ kind: 'same', text: 'same' }]);
    expect(diffLines('a\nb\nc', 'a\nc')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'removed', text: 'b' },
      { kind: 'same', text: 'c' },
    ]);
    // Very long texts are not compared line by line: all of one, then all of the other.
    const long = Array.from({ length: 500 }, (_, index) => `line ${index}`).join('\n');
    const lines = diffLines(long, 'short');
    expect(lines).toHaveLength(501);
    expect(lines.at(-1)).toEqual({ kind: 'added', text: 'short' });
  });
});

describe('a compare tab as a rewrite', () => {
  const rewrite: CompareConfig = { a: A, b: 'feature', mode: 'rewrite', onto: { sha: C, tip: B } };

  it('is titled before → after, and survives a reload with what it knows of the target', () => {
    expect(compareTitle(rewrite)).toBe(`Rewrite from ${A} to feature`);
    expect(compareTitle({ ...rewrite, mode: 'three-dot' })).toBe(`${A} compared with feature`);
    expect(compareTitle({ ...rewrite, b: '' })).toBe('Compare');
    const tabs = { activeTabId: 't1', tabs: [{ id: 't1', kind: 'compare', title: 'x', compare: rewrite }] };
    expect(restoreTabs(tabs)?.tabs[0]?.compare).toEqual(rewrite);
    const plain = { ...tabs, tabs: [{ ...tabs.tabs[0]!, compare: { a: A, b: 'feature', mode: 'rewrite' } }] };
    expect(restoreTabs(plain)?.tabs).toHaveLength(1);
  });

  it('drops a stored tab whose target is no commit hash, or whose mode is unknown', () => {
    const tab = (compare: unknown) => ({
      activeTabId: 't1',
      tabs: [
        { id: 't1', kind: 'compare', title: 'x', compare },
        { id: 't2', kind: 'console', title: 'Console' },
      ],
    });
    expect(
      restoreTabs(tab({ ...rewrite, onto: { sha: '--exec=x', tip: B } }))?.tabs.map((t) => t.id),
    ).toEqual(['t2']);
    expect(restoreTabs(tab({ ...rewrite, onto: 'main' }))?.tabs.map((t) => t.id)).toEqual(['t2']);
    expect(restoreTabs(tab({ ...rewrite, mode: 'range-diff' }))?.tabs.map((t) => t.id)).toEqual(['t2']);
  });
});

describe('the branch HEAD was on at each reflog entry', () => {
  const entry = (index: number, action: string, detail: string): ReflogEntry => ({
    index,
    sha: String(index).repeat(40),
    action,
    detail,
    time: 0,
    subject: 'subject',
    lost: false,
  });

  it('follows checkouts and rebases back from the branch checked out now', () => {
    const entries = [
      entry(0, 'rebase (finish)', 'returning to refs/heads/feature'),
      entry(1, 'rebase (pick)', 'two'),
      entry(2, 'rebase (start)', 'checkout main'),
      entry(3, 'commit', 'two'),
      entry(4, 'checkout', 'moving from main to feature'),
      entry(5, 'commit (amend)', 'one'),
      entry(6, 'checkout', `moving from ${'f'.repeat(40)} to main`),
      entry(7, 'commit', 'detached work'),
    ];
    // During the rebase HEAD was on no branch; before it, on the branch it replayed.
    expect(reflogBranches(entries, 'feature')).toEqual([
      'feature',
      null,
      null,
      'feature',
      'feature',
      'main',
      'main',
      null,
    ]);
    expect(reflogBranches([], 'main')).toEqual([]);
  });
});

describe('what a rewrite replayed a branch onto, as it travels', () => {
  it('reaches git as two commit hashes or not at all', () => {
    expect(checkRewriteTarget(undefined)).toBeUndefined();
    expect(checkRewriteTarget({ sha: C, tip: B, more: 1 })).toEqual({ sha: C, tip: B });
    expect(() => checkRewriteTarget({ sha: 'main', tip: B })).toThrow('Not an object ID');
    expect(() => checkRewriteTarget({ sha: C })).toThrow('Not an object ID');
    expect(() => checkRewriteTarget('--exec=x')).toThrow('Not an object ID');
  });

  it('is kept in the journal, for an operation that is done and one that stopped', () => {
    const state = { branch: 'main', head: A, refs: { 'refs/heads/main': A } };
    const entry = { id: '1', title: 'Rebase main onto x', kind: 'rebase', before: state, after: state };
    const pending = { title: 'Rebase main onto x', kind: 'rebase', time: 1, before: state };
    const journal = validJournal({
      undo: [{ ...entry, onto: C }],
      redo: [],
      pending: { ...pending, onto: C },
    });
    expect(journal?.undo[0]?.onto).toBe(C);
    expect(journal?.pending?.onto).toBe(C);
    // What an edit made of its commits comes back too, if it is that.
    const fates = { became: { [A]: B }, folded: [A], split: [], dropped: [C] };
    expect(validJournal({ undo: [{ ...entry, fates }], redo: [] })?.undo[0]?.fates).toEqual(fates);
    for (const wrong of [{}, { ...fates, folded: 'A' }, { ...fates, became: { [A]: 'main' } }])
      expect(validJournal({ undo: [{ ...entry, fates: wrong }], redo: [] })).toBeUndefined();
    // Read back from storage: anything but a commit hash is not taken.
    expect(validJournal({ undo: [{ ...entry, onto: 'main' }], redo: [] })).toBeUndefined();
    expect(
      validJournal({ undo: [], redo: [], pending: { ...pending, onto: '-x' } })?.pending,
    ).toBeUndefined();
  });
});
