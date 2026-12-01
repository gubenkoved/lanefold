import type { StashEntry } from '../../../shared/models';
import { openMenu, type MenuAnchor, type MenuEntry } from '../../components/Menu';
import { runOperation } from '../../state/operations';
import { showStash } from '../../state/stashes';
import { showInLog, useApp } from '../../state/store';
import { copyWithToast } from '../log/parts';
import { restoresIndex, stashRef, stashTitle } from './stashText';

/*
 * What can be done with a stash, wherever it shows: in the Stashes tab, in the branches pane and
 * on the commit it was made on in the graph.
 */

export function applyStash(entry: StashEntry, options: { pop?: boolean; index?: boolean } = {}): void {
  void runOperation({ kind: 'stashApply', stash: entry.sha, pop: options.pop, index: options.index });
}

export function dropStash(entry: StashEntry): void {
  void runOperation({ kind: 'stashDrop', stash: entry.sha });
}

/** A branch at the commit the stash was made on, with its changes there: reviewed with a name. */
export function branchFromStash(entry: StashEntry): void {
  void runOperation({ kind: 'stashBranch', stash: entry.sha, name: '' });
}

export interface StashMenuOptions {
  /** Applying also restores which changes were staged (see {@link restoresIndex}). */
  readonly index: boolean;
  /**
   * Where the menu opens: the Stashes tab has the stash in front of it already, and the graph
   * opens it on the commit the stash was made on.
   */
  readonly where: 'stashes' | 'branches' | 'graph';
}

/** A stash's actions: the same wherever its menu opens, but for the ways to where it is not. */
export function stashMenuEntries(entry: StashEntry, { index, where }: StashMenuOptions): MenuEntry[] {
  const entries: MenuEntry[] = [
    {
      id: 'apply',
      label: 'Apply',
      icon: 'git-stash-apply',
      hint: `git stash apply${index ? ' --index' : ''} ${stashRef(entry)}`,
      onSelect: () => applyStash(entry, { index }),
    },
    {
      id: 'pop',
      label: 'Pop (apply and remove)',
      icon: 'git-stash-pop',
      hint: `git stash pop${index ? ' --index' : ''} ${stashRef(entry)}`,
      onSelect: () => applyStash(entry, { pop: true, index }),
    },
    {
      id: 'branch',
      label: 'Branch from this stash…',
      icon: 'git-branch-create',
      hint: `git stash branch <name> ${stashRef(entry)}`,
      onSelect: () => branchFromStash(entry),
    },
    { kind: 'separator' },
  ];
  if (where !== 'stashes')
    entries.push({
      id: 'show',
      label: 'Show in Stashes',
      icon: 'list-unordered',
      hint: 'What it holds, file by file',
      onSelect: () => showStash(entry),
    });
  if (where !== 'graph')
    entries.push({
      id: 'base',
      label: 'Show the commit it was made on',
      icon: 'go-to-file',
      shortcut: where === 'branches' ? 'Enter' : undefined,
      onSelect: () => showInLog(useApp.getState().activeRepoId ?? '', entry.base),
    });
  entries.push(
    {
      id: 'copy',
      label: 'Copy stash hash',
      icon: 'copy',
      onSelect: () => void copyWithToast(entry.sha, 'stash hash'),
    },
    { kind: 'separator' },
    {
      id: 'drop',
      label: 'Drop…',
      icon: 'trash',
      hint: `git stash drop ${stashRef(entry)}`,
      shortcut: where === 'graph' ? undefined : 'Delete',
      danger: true,
      onSelect: () => dropStash(entry),
    },
  );
  return entries;
}

/** Opens a stash's menu. */
export function openStashMenu(anchor: MenuAnchor, entry: StashEntry, options: StashMenuOptions): void {
  openMenu(anchor, [
    { kind: 'title', label: `${stashRef(entry)} ${stashTitle(entry)}` },
    ...stashMenuEntries(entry, options),
  ]);
}

/**
 * The menu of the stashes made on one commit (the graph's stash pill): the stash's own when
 * there is one, else each stash's under its name.
 */
export function openStashesMenu(
  anchor: MenuAnchor,
  stashes: readonly StashEntry[],
  head: string | undefined,
): void {
  const options = (entry: StashEntry): StashMenuOptions => ({
    index: restoresIndex(entry, head),
    where: 'graph',
  });
  const [only] = stashes;
  if (only && stashes.length === 1) {
    openStashMenu(anchor, only, options(only));
    return;
  }
  openMenu(anchor, [
    { kind: 'title', label: `${stashes.length} stashes made on this commit` },
    ...stashes.map((entry): MenuEntry => ({
      kind: 'submenu',
      id: `stash-${entry.sha}`,
      label: `${stashRef(entry)} ${stashTitle(entry)}`,
      icon: 'git-stash',
      entries: stashMenuEntries(entry, options(entry)),
    })),
  ]);
}
