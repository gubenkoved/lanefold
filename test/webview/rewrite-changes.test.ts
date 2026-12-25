import { describe, expect, it } from 'vitest';
import type { RewriteAction, RewriteCommit } from '../../src/shared/rewrite';
import { planRows } from '../../src/webview/state/rewrite';
import { changesTitle, shownCommits } from '../../src/webview/views/rewrite/changes';

const sha = (letter: string) => letter.repeat(40);

function commit(letter: string, more: Partial<RewriteCommit> = {}): RewriteCommit {
  return {
    sha: sha(letter),
    parents: [],
    authorName: 'Alice',
    authorEmail: 'alice@lanefold.test',
    authorTime: 0,
    subject: `Commit ${letter}`,
    message: `Commit ${letter}`,
    ...more,
  };
}

/** What is shown with these commits (oldest first) selected, as “title: note”. */
function shown(actions: readonly (readonly [RewriteCommit, RewriteAction])[], selected: string): string[] {
  const rows = planRows({
    range: { base: null, commits: actions.map(([one]) => one), merges: 0 } as unknown as Parameters<
      typeof planRows
    >[0]['range'],
    entries: actions.map(([one, action]) => ({ sha: one.sha, action })),
  });
  return shownCommits(rows, new Set([...selected].map(sha)), (row) => row.commit.subject).map(
    ({ title, note }) => (note ? `${title}: ${note}` : title),
  );
}

describe('the changes shown in the history editor', () => {
  const [a, b, c, d] = [commit('a'), commit('b'), commit('c'), commit('d')];

  it('are those of the selected commits, in the order of the list', () => {
    const plan = [
      [a, 'pick'],
      [b, 'reword'],
      [c, 'edit'],
    ] as const;
    expect(shown(plan, '')).toEqual([]);
    expect(shown(plan, 'ac')).toEqual(['Commit c', 'Commit a']);
    expect(shown(plan, 'b')).toEqual(['Commit b']);
  });

  it('say what becomes of a commit that is dropped, folded in or split', () => {
    const plan = [
      [a, 'pick'],
      [b, 'fixup'],
      [c, 'drop'],
      [d, 'split'],
    ] as const;
    expect(shown(plan, 'abcd')).toEqual([
      'Commit d: Git stops here with these changes uncommitted, to commit in parts.',
      'Commit c: Dropped: the result goes without these changes.',
      'Commit b: These changes go into “Commit a”.',
      'Commit a: Only its own changes: 1 more commit goes into it.',
    ]);
    expect(
      shown(
        [
          [a, 'pick'],
          [b, 'fixup'],
          [c, 'squash'],
        ],
        'a',
      ),
    ).toEqual(['Commit a: Only its own changes: 2 more commits go into it.']);
  });

  it('say that they are what a merge changed itself, whatever becomes of it', () => {
    const own = commit('e', { fromMerge: { merge: sha('f'), files: ['x'], fileCount: 1 } });
    expect(shown([[own, 'pick']], 'e')).toEqual(['Commit e: What the merge ffffffff changed itself.']);
    expect(shown([[own, 'drop']], 'e')).toEqual([
      'Commit e: What the merge ffffffff changed itself. Dropped: the result goes without these changes.',
    ]);
  });

  it('go by the commit in the diff editor, but for a merge’s own', () => {
    expect(changesTitle(a)).toBe('aaaaaaaa Commit a');
    expect(changesTitle(commit('e', { fromMerge: { merge: sha('f'), files: ['x'], fileCount: 1 } }))).toBe(
      'Commit e',
    );
  });
});
