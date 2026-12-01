import { describe, expect, it } from 'vitest';
import type { BranchChoice } from '../../src/core/repo/branchChoices';
import { mergeSources, parseCommitChoices, tagChoices } from '../../src/core/repo/commandChoices';
import type { ChangedFile, RefInfo, StashEntry, WorktreeChanges } from '../../src/shared/models';
import {
  checkoutRun,
  cherryPickRun,
  createTagRun,
  discardRun,
  mergeRun,
  pathsToDiscard,
  pathsToStage,
  pathsToUnstage,
  stashChoice,
  stashRun,
  uncommittedRowId,
} from '../../src/shared/paletteCommands';
import { relativeLong } from '../../src/shared/time';

const file = (path: string, extra: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  status: 'M',
  additions: 0,
  deletions: 0,
  binary: false,
  ...extra,
});

const stash = (extra: Partial<StashEntry> = {}): StashEntry => ({
  index: 0,
  sha: 'a'.repeat(40),
  subject: 'On main: half a feature',
  message: 'half a feature',
  generated: false,
  branch: 'main',
  base: 'b'.repeat(40),
  untracked: false,
  time: 1_700_000_000,
  ...extra,
});

describe('what the palette’s commands ask the view for', () => {
  it('a merge opens its own review, with git choosing how to merge until one is chosen there', () => {
    expect(mergeRun('feature/search')).toEqual({
      operation: { kind: 'merge', source: 'feature/search', strategy: 'auto' },
      review: false,
    });
  });

  it('a cherry-pick is always reviewed, with the commits as they were picked', () => {
    // The planner orders them oldest first and leaves out those the branch has.
    expect(cherryPickRun(['c3', 'c1'])).toEqual({
      operation: { kind: 'cherryPick', commits: ['c3', 'c1'] },
      review: true,
    });
  });

  it('a tag is created at the commit checked out, its name asked for in the review', () => {
    expect(createTagRun()).toEqual({
      operation: { kind: 'createTag', name: '', at: 'HEAD' },
      review: false,
    });
  });

  it('a tag or a commit picked is checked out itself; what was typed is left to git’s rules', () => {
    expect(checkoutRun({ tag: 'v1.0' }).operation).toEqual({
      kind: 'checkout',
      target: 'v1.0',
      detach: true,
    });
    expect(checkoutRun({ commit: 'c'.repeat(40) }).operation).toEqual({
      kind: 'checkout',
      target: 'c'.repeat(40),
      detach: true,
    });
    // A branch typed is switched to, as Switch Branch… would: never detached unasked.
    expect(checkoutRun({ typed: 'main' })).toEqual({
      operation: { kind: 'checkout', target: 'main' },
      review: false,
    });
  });

  it('a stash is applied as the Stashes view applies it, staged changes back where it was made', () => {
    const entry = stash();
    expect(stashRun(entry, entry.base, false).operation).toEqual({
      kind: 'stashApply',
      stash: entry.sha,
      pop: undefined,
      index: true,
    });
    expect(stashRun(entry, 'c'.repeat(40), true).operation).toEqual({
      kind: 'stashApply',
      stash: entry.sha,
      pop: true,
      index: false,
    });
    // Before the first commit there is nothing it was made on.
    expect(stashRun(entry, undefined, false).operation).toMatchObject({ index: false });
  });

  it('discarding everything is always reviewed', () => {
    expect(discardRun(['a.txt', 'b.txt'])).toEqual({
      operation: { kind: 'discard', paths: ['a.txt', 'b.txt'] },
      review: true,
    });
  });

  it('names the row of the uncommitted changes by the repository’s kind of ID', () => {
    expect(uncommittedRowId('sha1')).toBe('0'.repeat(40));
    expect(uncommittedRowId('sha256')).toBe('0'.repeat(64));
  });
});

describe('the uncommitted changes the palette’s commands act on', () => {
  const changes: WorktreeChanges = {
    staged: [file('staged.txt'), file('both.txt')],
    unstaged: [
      file('both.txt'),
      file('edited.txt'),
      file('removed.txt', { status: 'D' }),
      file('lib', { submodule: { from: '1'.repeat(40), to: '2'.repeat(40) } }),
      file('gone-lib', { status: 'D', submodule: { from: '1'.repeat(40) } }),
    ],
    untracked: [file('new.txt', { status: 'A' })],
    conflicted: [file('conflict.txt', { status: 'U' })],
  };

  it('stages every changed and new file, but no conflict and no submodule whose folder is gone', () => {
    expect(pathsToStage(changes)).toEqual(['both.txt', 'edited.txt', 'removed.txt', 'lib', 'new.txt']);
  });

  it('unstages everything staged', () => {
    expect(pathsToUnstage(changes)).toEqual(['staged.txt', 'both.txt']);
  });

  it('discards the unstaged changes to tracked files: new files and submodules stay', () => {
    expect(pathsToDiscard(changes)).toEqual(['both.txt', 'edited.txt', 'removed.txt']);
  });

  it('finds nothing to do in a clean working tree', () => {
    const clean: WorktreeChanges = { staged: [], unstaged: [], untracked: [], conflicted: [] };
    expect([pathsToStage(clean), pathsToUnstage(clean), pathsToDiscard(clean)]).toEqual([[], [], []]);
  });
});

describe('a stash in a picker', () => {
  const now = (1_700_000_000 + 3 * 3600) * 1000;
  // “3 hours ago”, in the words of the machine’s language.
  const age = relativeLong(1_700_000_000, now);

  it('reads as its message, with the branch it was made on and its age', () => {
    expect(stashChoice(stash({ index: 2 }), now)).toEqual({
      title: 'half a feature',
      description: `stash@{2} · on main · ${age}`,
      detail: undefined,
    });
  });

  it('is named after its branch when git wrote the message, with the commit it was made on', () => {
    const generated = stash({
      subject: 'WIP on feature/x: 1a2b3c4 Add things',
      message: '1a2b3c4 Add things',
      generated: true,
      branch: 'feature/x',
      untracked: true,
    });
    expect(stashChoice(generated, now)).toEqual({
      title: 'WIP on feature/x',
      description: `stash@{0} · with untracked files · ${age}`,
      detail: `${'b'.repeat(8)} Add things`,
    });
  });

  it('says so when it was made on no branch', () => {
    expect(stashChoice(stash({ branch: undefined }), now).description).toBe(
      `stash@{0} · on a detached HEAD · ${age}`,
    );
    expect(stashChoice(stash({ branch: undefined, generated: true }), now).title).toBe(
      'WIP on a detached HEAD',
    );
  });
});

describe('what the palette’s pickers list', () => {
  const ref = (short: string, kind: RefInfo['kind'], date?: number): RefInfo => ({
    name: `refs/${kind === 'tag' ? 'tags' : 'heads'}/${short}`,
    short,
    kind,
    target: short.padEnd(40, '0'),
    date,
  });
  const branch = (name: string, extra: Partial<BranchChoice> = {}): BranchChoice => ({
    name,
    kind: 'branch',
    sha: name.padEnd(40, '0'),
    time: 0,
    subject: `tip of ${name}`,
    current: false,
    ...extra,
  });

  it('tags come newest first, those without a date last, by name', () => {
    const tags = tagChoices([
      ref('v1.0', 'tag', 100),
      ref('main', 'branch', 900),
      ref('v2.0', 'tag', 300),
      ref('zeta', 'tag'),
      ref('alpha', 'tag'),
      ref('v1.1', 'tag', 200),
    ]);
    expect(tags.map((tag) => tag.name)).toEqual(['v2.0', 'v1.1', 'v1.0', 'alpha', 'zeta']);
    expect(tags[0]).toEqual({ name: 'v2.0', sha: 'v2.0'.padEnd(40, '0'), time: 300 });
  });

  it('merge sources leave out the branch checked out and start with the branches used recently', () => {
    const choices = [
      branch('main', { current: true }),
      branch('newest'),
      branch('older'),
      branch('used'),
      branch('origin/main', { kind: 'remote' }),
      branch('origin/topic', { kind: 'remote' }),
    ];
    const tags = [{ name: 'v1.0', sha: '1'.repeat(40), time: 5 }];
    const sources = mergeSources(choices, ['used', 'gone', 'older'], tags);
    expect(sources.current).toBe('main');
    expect(sources.recent.map((choice) => choice.name)).toEqual(['used', 'older']);
    expect(sources.branches.map((choice) => choice.name)).toEqual(['newest']);
    expect(sources.remotes.map((choice) => choice.name)).toEqual(['origin/main', 'origin/topic']);
    expect(sources.tags).toBe(tags);
    // On no branch: every branch is offered, and no tags unless they are given.
    const detached = mergeSources(choices.slice(1), []);
    expect(detached.current).toBeUndefined();
    expect(detached.branches.map((choice) => choice.name)).toEqual(['newest', 'older', 'used']);
    expect(detached.tags).toEqual([]);
  });

  it('parses the commits git lists, subjects with unusual characters whole', () => {
    const a = 'a'.repeat(40);
    const b = 'b'.repeat(40);
    const stdout = [a, 'Alice Archer', '1700000100', 'Fix: tabs\tand %s | here', b, 'Bob', '1700000000', '']
      .map((field) => `${field}\0`)
      .join('');
    expect(parseCommitChoices(stdout)).toEqual([
      { sha: a, author: 'Alice Archer', time: 1700000100, subject: 'Fix: tabs\tand %s | here' },
      { sha: b, author: 'Bob', time: 1700000000, subject: '' },
    ]);
    expect(parseCommitChoices('')).toEqual([]);
  });
});
