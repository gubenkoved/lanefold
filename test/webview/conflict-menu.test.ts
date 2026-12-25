import { describe, expect, it } from 'vitest';
import type { ConflictFile, ConflictSide, OpState } from '../../src/shared/operations';
import type { MenuEntry } from '../../src/webview/components/Menu';
import {
  onlyToConfirm,
  resolveAllEntries,
  resolveEntries,
  type ConflictChoices,
} from '../../src/webview/views/ops/conflictMenu';
import { sideLabels } from '../../src/webview/views/ops/conflictSides';

const [OURS, THEIRS, THERE] = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)];
const MERGE: OpState = { kind: 'merge', branch: 'main', incomingRef: 'side', conflicts: ['a.txt'] };
const sides = sideLabels(MERGE);
const file = (rest: Partial<ConflictFile> = {}): ConflictFile => ({ path: 'a.txt', marked: 2, ...rest });

/** Menu entries that note what they do. */
function choices(done: string[]): ConflictChoices {
  const note = (what: string) => () => void done.push(what);
  return {
    openEditor: note('editor'),
    openFile: note('open'),
    take: (side: ConflictSide) => void done.push(side),
    mark: note('mark'),
    reopen: note('reopen'),
    compare: note('compare'),
  };
}

type Item = Extract<MenuEntry, { label: string; onSelect: unknown }>;
const items = (entries: readonly MenuEntry[]) =>
  entries.filter((entry): entry is Item => 'onSelect' in entry);
const labels = (entries: readonly MenuEntry[]) => items(entries).map(({ label }) => label);
const menuOf = (one: ConflictFile, done: string[] = []) =>
  resolveEntries(one, undefined, sides, choices(done));

describe('the ways to resolve a file', () => {
  it('starts with the merge editor while there are conflicts, and says what a side leaves out', () => {
    const entries = menuOf(file());
    expect(labels(entries)).toEqual([
      'Open the merge editor',
      'Open the file',
      'Keep main',
      'Use side',
      'Mark resolved as it is now',
    ]);
    const hints = items(entries).map(({ hint }) => hint);
    expect(hints[2]).toBe('Leaves out all that side changed in it');
    expect(hints[3]).toBe('Leaves out all that main changed in it');
    expect(hints[4]).toBe('Asks first: 2 conflicts still marked');
  });

  it('starts with marking a file that has no conflicts left, and can bring them back', () => {
    const one = file({ marked: 0 });
    expect(onlyToConfirm(one)).toBe(true);
    const found = labels(menuOf(one));
    expect(found[0]).toBe('Mark resolved as it is now');
    expect(found.at(-1)).toBe('Bring back the conflicts');
  });

  it('merges no lines where a side has none, and says that taking it deletes the file', () => {
    expect(labels(menuOf(file({ marked: 0, missing: 'theirs' })))).toEqual([
      'Open the file',
      'Keep main',
      'Use side: delete the file',
      'Mark resolved as it is now',
    ]);
    expect(labels(menuOf(file({ marked: 0, missing: 'ours' })))).toContain('Keep main: delete the file');
    expect(labels(menuOf(file({ marked: 0, missing: 'both' })))).toEqual(['Leave it out']);
    expect(labels(menuOf(file({ marked: 0, binary: true })))).not.toContain('Open the merge editor');
    for (const rest of [{ missing: 'ours' }, { missing: 'both' }, { binary: true }] as const)
      expect(onlyToConfirm(file({ marked: 0, ...rest }))).toBe(false);
  });

  it('stages once more what was changed after it was resolved', () => {
    expect(labels(menuOf(file({ marked: 0, settled: 'edited', changedSince: true })))).toEqual([
      'Stage it as it is now',
      'Open the file',
      'Bring back the conflicts',
    ]);
  });

  it('does what it says', () => {
    const done: string[] = [];
    for (const entry of items(menuOf(file(), done))) entry.onSelect();
    expect(done).toEqual(['editor', 'open', 'ours', 'theirs', 'mark']);
  });

  it('records a commit for a submodule, where there is one', () => {
    const one = file({ marked: 0, submodule: {} });
    const menu = (rest: object) =>
      resolveEntries(one, { path: 'a.txt', ours: OURS, theirs: THEIRS, ...rest }, sides, choices([]));
    expect(labels(menu({ checkedOut: THERE }))).toEqual([
      'Compare the two commits',
      'Keep main’s commit',
      'Use side’s commit',
      'Mark resolved as it is now',
    ]);
    expect(items(menu({ checkedOut: THERE })).some(({ disabled }) => disabled)).toBe(false);
    // Not checked out there is nothing to record as it is; a side without it has no commit.
    const off = (entries: readonly MenuEntry[]) =>
      items(entries).flatMap(({ id, disabled, reason }) => (disabled ? [`${id}: ${reason}`] : []));
    expect(off(menu({}))).toEqual(['mark: It is not checked out here']);
    expect(off(menu({ checkedOut: THERE, theirs: undefined }))).toEqual([
      'compare: One side removed the submodule',
      'theirs: That side removed the submodule',
    ]);
  });
});

describe('the ways to resolve all files', () => {
  const taken: string[] = [];
  const all = (files: readonly ConflictFile[]) =>
    resolveAllEntries(
      { ...MERGE, files, conflicts: files.filter((one) => !one.settled).map((one) => one.path) },
      sides,
      (side, paths) => void taken.push(`${side} ${paths.join(' ')}`),
      (paths) => void taken.push(`mark ${paths.join(' ')}`),
    );

  it('takes one side for those that are open', () => {
    const files = [file({ path: 'a' }), file({ path: 'b' }), file({ path: 'c' })];
    expect(labels(all(files))).toEqual(['Keep main in all 3 files', 'Use side in all 3 files']);
    const left = all([file({ path: 'z', settled: 'ours' }), ...files.slice(1)]);
    expect(labels(left)).toEqual(['Keep main in the 2 files left', 'Use side in the 2 files left']);
    expect(items(left)[0]!.hint).toBe(
      'Leaves out all that side changed in them. The resolved one stays as it is.',
    );
    items(left)[1]!.onSelect();
    expect(taken).toEqual(['theirs b c']);
  });

  it('marks those without conflicts first, and leaves the others', () => {
    taken.length = 0;
    const menu = all([file({ path: 'a', marked: 0 }), file({ path: 'b' }), file({ path: 'c', marked: 0 })]);
    expect(labels(menu)[0]).toBe('Mark the 2 without conflicts resolved');
    items(menu)[0]!.onSelect();
    expect(taken).toEqual(['mark a c']);
  });
});
