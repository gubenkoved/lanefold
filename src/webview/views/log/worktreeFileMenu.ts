import type { ChangedFile } from '../../../shared/models';
import { openMenu, type MenuEntry, type MenuPoint } from '../../components/Menu';
import { runOperation } from '../../state/operations';
import { fileHistoryEntries, fileMenu, openChangesEntry, openFileEntry } from './fileMenus';
import { ignoreEntry, stopTrackingEntry } from './ignoreMenu';

/** The lists of uncommitted changes a file can be in. */
export type ChangeGroup = 'conflicts' | 'staged' | 'changes' | 'untracked';

interface WorktreeFileActions {
  readonly stage: (paths: string[]) => void;
  readonly unstage: (paths: string[]) => void;
  readonly discard: (paths: string[]) => void;
  readonly markResolved: (paths: string[]) => void;
}

export function worktreeFileMenu(
  repoId: string,
  file: ChangedFile,
  group: ChangeGroup,
  anchor: MenuPoint,
  open: () => void,
  actions: WorktreeFileActions,
): void {
  if (file.submodule) return fileMenu(file, anchor, open);

  const { path } = file;
  const title: MenuEntry = { kind: 'title', label: path };
  const navigation = [
    openChangesEntry(open),
    openFileEntry(repoId, path, file.status === 'D' ? 'It is deleted: there is no file to open' : undefined),
  ];
  if (group === 'conflicts') {
    // Opening the conflict stays first. Resolving it requires an explicit choice.
    openMenu(anchor, [
      title,
      ...navigation,
      { kind: 'separator' },
      {
        id: 'mark-resolved',
        label: 'Mark resolved (stage)',
        icon: 'check',
        hint: `git add -- ${path}`,
        onSelect: () => actions.markResolved([path]),
      },
      { kind: 'separator' },
      ...fileHistoryEntries(file),
    ]);
    return;
  }

  const staged = group === 'staged';
  const untracked = group === 'untracked';
  const entries: MenuEntry[] = [
    title,
    staged
      ? {
          id: 'unstage',
          label: 'Unstage',
          icon: 'remove',
          hint: `git restore --staged -- ${path}`,
          onSelect: () => actions.unstage([path]),
        }
      : {
          id: 'stage',
          label: 'Stage',
          icon: 'add',
          hint: `git add -- ${path}`,
          onSelect: () => actions.stage([path]),
        },
    ...navigation,
    ...fileHistoryEntries(file),
    { kind: 'separator' },
    {
      id: 'stash-file',
      label: 'Stash this file…',
      icon: 'git-stash',
      hint: `git stash push -- ${path}`,
      onSelect: () => void runOperation({ kind: 'stashPush', paths: [path], includeUntracked: untracked }),
    },
    untracked ? ignoreEntry(repoId, file) : stopTrackingEntry(file, staged),
  ];
  if (!staged) {
    entries.push(
      { kind: 'separator' },
      {
        id: 'discard',
        label: untracked ? 'Delete file…' : 'Discard changes…',
        icon: untracked ? 'trash' : 'discard',
        danger: true,
        hint: untracked ? `git clean -f -- ${path}` : `git restore --worktree -- ${path}`,
        onSelect: () => actions.discard([path]),
      },
    );
  }
  openMenu(anchor, entries);
}
