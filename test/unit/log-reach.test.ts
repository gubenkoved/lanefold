import { describe, expect, it } from 'vitest';
import type { HeadInfo, RefInfo } from '../../src/shared/models';
import {
  amendBlocker,
  anyContains,
  containsCommits,
  editBlocker,
  editReach,
  headContains,
  lastMerge,
  mergeSince,
  type HistoryGraph,
} from '../../src/webview/views/log/reach';
import { buildTopology, fakeOid, type CommitSpec } from './graph-helpers';

/*
 * main (m3 m2 m1) on top of a merge (mg) of a side branch (s1) into the trunk (t1), then the
 * root. feature/x (f2 f1) branches off m1; origin/feature/y (y1) off m2.
 */
const HISTORY: CommitSpec[] = [
  ['m3', ['m2']],
  ['y1', ['m2']],
  ['f2', ['f1']],
  ['m2', ['m1']],
  ['f1', ['m1']],
  ['m1', ['mg']],
  ['mg', ['t1', 's1']],
  ['t1', ['root']],
  ['s1', ['root']],
  ['root', []],
];

const sha = fakeOid;

function ref(short: string, target: string, kind: RefInfo['kind'] = 'branch', isHead = false): RefInfo {
  const prefix = kind === 'branch' ? 'refs/heads/' : kind === 'remote' ? 'refs/remotes/' : 'refs/tags/';
  return { name: `${prefix}${short}`, short, kind, target: sha(target), isHead };
}

const REFS: RefInfo[] = [
  ref('main', 'm3', 'branch', true),
  ref('feature/x', 'f2'),
  ref('origin/feature/y', 'y1', 'remote'),
  ref('origin/main', 'm2', 'remote'),
  ref('v1', 'm1', 'tag'),
];

function graph(
  options: { head?: Partial<HeadInfo>; refs?: RefInfo[]; history?: CommitSpec[] } = {},
): HistoryGraph {
  const { topo } = buildTopology(options.history ?? HISTORY);
  const head: HeadInfo = { branch: 'main', sha: sha('m3'), detached: false, unborn: false, ...options.head };
  return { topology: topo, refs: { refs: options.refs ?? REFS, head } };
}

/** What amending reaches from m3: back to the merge (as entryPoints' amendableHistory). */
const AMENDABLE = new Map([sha('m3'), sha('m2'), sha('m1')].map((s, distance) => [s, distance]));

describe('containsCommits', () => {
  const g = graph();
  const containsCommit = (tip: string, sha: string) => containsCommits(g, tip, [sha]);

  it('follows every parent down, merged sides too', () => {
    expect(containsCommit(sha('m3'), sha('m3'))).toBe(true);
    expect(containsCommit(sha('m3'), sha('m1'))).toBe(true);
    expect(containsCommit(sha('m3'), sha('t1'))).toBe(true);
    expect(containsCommit(sha('m3'), sha('s1'))).toBe(true);
    expect(containsCommit(sha('m3'), sha('root'))).toBe(true);
  });

  it('says no for other branches and for newer commits', () => {
    expect(containsCommit(sha('m3'), sha('f1'))).toBe(false);
    expect(containsCommit(sha('m3'), sha('y1'))).toBe(false);
    expect(containsCommit(sha('f2'), sha('m3'))).toBe(false);
    expect(containsCommit(sha('m1'), sha('m2'))).toBe(false);
  });

  it('cannot tell for commits not loaded, or a way down that leaves the history', () => {
    expect(containsCommit(sha('m3'), sha('elsewhere'))).toBeUndefined();
    const cut = graph({
      history: [
        ['a', ['gone']],
        ['b', []],
      ],
    });
    expect(containsCommits(cut, sha('a'), [sha('b')])).toBeUndefined();
  });

  it('answers for several commits at once: all of them', () => {
    expect(containsCommits(g, sha('m3'), [sha('m1'), sha('s1'), sha('root')])).toBe(true);
    expect(containsCommits(g, sha('m3'), [sha('m1'), sha('f1')])).toBe(false);
    expect(containsCommits(g, sha('m3'), [])).toBe(true);
    expect(headContains(graph(), [sha('m2'), sha('t1')])).toBe(true);
  });

  it('reads a filtered model through its source', () => {
    const filtered: HistoryGraph = { ...graph({ history: [['m3', []]] }), source: g };
    expect(containsCommits(filtered, sha('m3'), [sha('s1')])).toBe(true);
  });
});

describe('anyContains', () => {
  const g = graph();

  it('tells whether any tip has the commit, in one pass', () => {
    // origin/main (m2) and origin/feature/y (y1): what the remote has.
    const remote = [sha('m2'), sha('y1')];
    expect(anyContains(g, remote, sha('m1'))).toBe(true);
    expect(anyContains(g, remote, sha('s1'))).toBe(true);
    expect(anyContains(g, remote, sha('m3'))).toBe(false);
    expect(anyContains(g, remote, sha('f1'))).toBe(false);
    expect(anyContains(g, [], sha('m1'))).toBe(false);
  });

  it('cannot tell for commits or tips not loaded', () => {
    expect(anyContains(g, [sha('m2')], sha('elsewhere'))).toBeUndefined();
    expect(anyContains(g, [sha('elsewhere')], sha('m3'))).toBeUndefined();
  });
});

describe('headContains and lastMerge', () => {
  it('ask from HEAD', () => {
    expect(headContains(graph(), sha('root'))).toBe(true);
    expect(headContains(graph(), sha('f2'))).toBe(false);
    expect(headContains(graph({ head: { sha: sha('f2'), branch: 'feature/x' } }), sha('f1'))).toBe(true);
    expect(lastMerge(graph())).toBe(sha('mg'));
    expect(lastMerge(graph({ head: { sha: sha('f2') } }))).toBe(sha('mg'));
  });

  it('an unborn branch has nothing yet', () => {
    const unborn = graph({ head: { sha: undefined, unborn: true } });
    expect(headContains(unborn, sha('m3'))).toBe(false);
    expect(lastMerge(unborn)).toBeUndefined();
  });

  it('a line without merges has none', () => {
    const line = graph({
      history: [
        ['m3', ['m2']],
        ['m2', []],
      ],
    });
    expect(lastMerge(line)).toBeUndefined();
  });
});

describe('mergeSince', () => {
  const g = graph();

  it('tells whether a merge lies between HEAD and a commit it holds, on its own line', () => {
    // Up to the merge the line is straight: a rebase onto these has nothing to do.
    expect(mergeSince(g, sha('m3'))).toBe(false);
    expect(mergeSince(g, sha('m1'))).toBe(false);
    // The merge itself is where the line stops being straight, not what comes after it.
    expect(mergeSince(g, sha('mg'))).toBe(false);
    // Below it, either side: a rebase lays the commits after it out in a straight line.
    expect(mergeSince(g, sha('t1'))).toBe(true);
    expect(mergeSince(g, sha('s1'))).toBe(true);
    expect(mergeSince(g, sha('root'))).toBe(true);
  });

  it('has none on a line without merges, or without commits', () => {
    const line = graph({
      head: { sha: sha('m3') },
      history: [
        ['m3', ['m2']],
        ['m2', []],
      ],
    });
    expect(mergeSince(line, sha('m2'))).toBe(false);
    expect(mergeSince(graph({ head: { sha: undefined, unborn: true } }), sha('m1'))).toBeUndefined();
  });
});

describe('editReach', () => {
  const g = graph();

  it('starts an edit right before a commit of the branch’s own line', () => {
    expect(editReach(g, sha('m3'))).toEqual({ base: sha('m2'), commits: 1, merges: 0 });
    expect(editReach(g, sha('m1'))).toEqual({ base: sha('mg'), commits: 3, merges: 0 });
  });

  it('goes past a merge, and counts what comes along', () => {
    // m3 m2 m1, then what the merge joined: t1 and s1.
    expect(editReach(g, sha('t1'))).toEqual({ base: sha('root'), commits: 5, merges: 1 });
    // The very first commit: everything.
    expect(editReach(g, sha('root'))).toEqual({ base: null, commits: 6, merges: 1 });
  });

  it('starts before the merge that brought a commit in', () => {
    expect(editReach(g, sha('s1'))).toEqual({ base: sha('t1'), commits: 4, merges: 1 });
  });

  it('covers several commits at once', () => {
    expect(editReach(g, [sha('m3'), sha('m1')])).toEqual({ base: sha('mg'), commits: 3, merges: 0 });
    expect(editReach(g, [sha('s1'), sha('t1')])).toEqual({ base: sha('root'), commits: 5, merges: 1 });
    expect(editReach(g, [sha('m3'), sha('f1')])).toBeUndefined();
    expect(editReach(g, [])).toBeUndefined();
  });

  it('finds the start past merges of merges, and in a branch merged twice', () => {
    //   h - n - b2 - n1 - a - r      n merges y (which merged x), n1 merged b1
    const nested = graph({
      head: { sha: sha('h') },
      refs: [],
      history: [
        ['h', ['n']],
        ['n', ['b2', 'y2']],
        ['y2', ['y1', 'x1']],
        ['x1', ['a']],
        ['y1', ['n1']],
        ['b2', ['n1']],
        ['n1', ['a', 'b1']],
        ['b1', ['r']],
        ['a', ['r']],
        ['r', []],
      ],
    });
    // In a merge inside the branch that n merged.
    expect(editReach(nested, sha('x1'))).toEqual({ base: sha('b2'), commits: 3, merges: 2 });
    expect(editReach(nested, sha('y1'))).toEqual({ base: sha('b2'), commits: 3, merges: 2 });
    expect(editReach(nested, sha('b1'))).toEqual({ base: sha('a'), commits: 5, merges: 3 });
    expect(editReach(nested, sha('b2'))).toEqual({ base: sha('n1'), commits: 4, merges: 2 });
    expect(editReach(nested, sha('r'))).toEqual({ base: null, commits: 7, merges: 3 });
  });

  it('starts after a commit that is not loaded', () => {
    const cut = graph({
      refs: [],
      history: [
        ['m3', ['m2']],
        ['m2', ['older']],
      ],
    });
    expect(editReach(cut, sha('m2'))).toEqual({ base: sha('older'), commits: 2, merges: 0 });
  });

  it('takes no merges, commits of other branches, or commits not loaded', () => {
    expect(editReach(g, sha('mg'))).toBeUndefined();
    expect(editReach(g, sha('f1'))).toBeUndefined();
    expect(editReach(g, sha('elsewhere'))).toBeUndefined();
    expect(editReach(graph({ head: { sha: undefined, unborn: true } }), sha('m3'))).toBeUndefined();
  });

  it('takes as many commits as the editor does', () => {
    const line = (length: number) =>
      graph({
        head: { sha: sha('c0') },
        refs: [],
        history: Array.from({ length }, (_, i): CommitSpec => [`c${i}`, i + 1 < length ? [`c${i + 1}`] : []]),
      });
    expect(editReach(line(1001), sha('c999'))).toEqual({ base: sha('c1000'), commits: 1000, merges: 0 });
    expect(editReach(line(1001), sha('c1000'))).toBeUndefined();
    expect(editBlocker(line(1001), sha('c1000'))).toBe('Editing reaches back 1,000 commits');
  });

  it('reads a filtered model through its source', () => {
    const filtered: HistoryGraph = { ...graph({ history: [['m3', []]] }), source: g };
    expect(editReach(filtered, sha('s1'))).toEqual({ base: sha('t1'), commits: 4, merges: 1 });
  });
});

describe('editBlocker', () => {
  const g = graph();

  it('lets the editor have what it reaches, past merges too', () => {
    for (const name of ['m2', 't1', 's1', 'root']) expect(editBlocker(g, sha(name)), name).toBeUndefined();
  });

  it('says that a merge cannot be edited', () => {
    expect(editBlocker(g, sha('mg'))).toBe('Merge commits can’t be edited here');
  });

  it('names the branch to check out for commits elsewhere, local ones first', () => {
    expect(editBlocker(g, sha('f1'))).toBe('Check out feature/x to edit it');
    expect(editBlocker(g, sha('y1'))).toBe('Check out origin/feature/y to edit it');
    const both = graph({ refs: [...REFS, ref('origin/feature/x', 'f2', 'remote')] });
    expect(editBlocker(both, sha('f1'))).toBe('Check out feature/x to edit it');
  });

  it('falls back to what can be edited when it knows no better', () => {
    expect(editBlocker(g, sha('elsewhere'))).toBe('Only commits of main can be edited');
    expect(editBlocker(graph({ head: { sha: undefined, unborn: true } }), sha('m3'))).toBe(
      'main has no commits yet',
    );
  });
});

describe('amendBlocker', () => {
  const g = graph();

  it('stops at the last merge', () => {
    expect(amendBlocker(g, sha('m2'), AMENDABLE)).toBeUndefined();
    for (const name of ['s1', 't1'])
      expect(amendBlocker(g, sha(name), AMENDABLE)).toBe(
        `Amending reaches back to the last merge, ${sha('mg').slice(0, 8)}`,
      );
    expect(amendBlocker(g, sha('mg'), AMENDABLE)).toBe('Merge commits can’t be amended here');
  });

  it('names the branch to check out, or what can be amended', () => {
    expect(amendBlocker(g, sha('f1'), AMENDABLE)).toBe('Check out feature/x to amend it');
    expect(amendBlocker(g, sha('elsewhere'), AMENDABLE)).toBe(
      'Only commits of main since its last merge can be amended',
    );
  });
});
