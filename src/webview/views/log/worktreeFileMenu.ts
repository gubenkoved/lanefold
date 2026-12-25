import type { ChangedFile } from '../../../shared/models';
import { pathsToDiscard, pathsToStage } from '../../../shared/paletteCommands';
import { openMenu, type MenuEntry, type MenuPoint } from '../../components/Menu';
import { NAMES } from '../../components/names';
import { runOperation } from '../../state/operations';
import { fileHistoryEntries, fileMenu, openChangesEntry, openFileEntry } from './fileMenus';
import { ignoreEntry, stopTrackingEntry } from './ignoreMenu';

/** The lists of uncommitted changes a file can be in. */
export type ChangeGroup = 'conflicts' | 'staged' | 'changes' | 'untracked';

interface WorktreeFileActions {
  readonly stage: (paths: string[]) => void;
  readonly unstage: (paths: string[]) => void;
  readonly discard: (paths: string[]) => void;
  readonly markResolved: (path: string) => void;
}

/** One of the lists of uncommitted changes, under its heading. */
export interface WorktreeGroup {
  readonly kind: ChangeGroup;
  readonly title: string;
  /** What its files are, all together ("Staged changes"). */
  readonly allTitle: string;
  readonly files: readonly ChangedFile[];
}

/** What “Stage all” above a list stages (see pathsToStage). */
export const stageable = (files: readonly ChangedFile[]) => pathsToStage({ unstaged: files, untracked: [] });

/** What “Discard all…” above the changed files discards (see pathsToDiscard). */
export const discardable = (files: readonly ChangedFile[]) => pathsToDiscard({ unstaged: files });

/**
 * The menu of a list's heading is that of its files, for all of them at once and in the same
 * order. Conflicts have nothing that resolves them all: each file is a decision.
 */
export function worktreeGroupMenu(
  { kind, title, allTitle, files }: WorktreeGroup,
  anchor: MenuPoint,
  openAll: () => void,
  /** Why nothing can be stashed now, if so. */
  unstashable: string | undefined,
  actions: Pick<WorktreeFileActions, 'stage' | 'unstage' | 'discard'>,
): void {
  const entries: MenuEntry[] = [{ kind: 'header', label: `${title} (${files.length.toLocaleString()})` }];
  if (kind === 'staged')
    entries.push({
      id: 'unstage-all',
      label: 'Unstage all',
      icon: 'remove',
      hint: 'git restore --staged',
      onSelect: () => actions.unstage(files.map((file) => file.path)),
    });
  else if (kind !== 'conflicts')
    entries.push({
      id: 'stage-all',
      label: 'Stage all',
      icon: 'add',
      hint: 'git add',
      onSelect: () => actions.stage(stageable(files)),
    });
  entries.push({
    id: 'open-all',
    ...NAMES.openAllChanges,
    hint: `Opens the ${allTitle.toLowerCase()} in one diff`,
    onSelect: openAll,
  });
  // Git's stash leaves submodules alone.
  const paths = files.filter((file) => !file.submodule).map((file) => file.path);
  if (kind !== 'conflicts' && paths.length > 0) {
    const staged = kind === 'staged';
    const untracked = kind === 'untracked';
    entries.push(
      { kind: 'separator' },
      {
        id: 'stash-group',
        label: staged
          ? 'Stash what is staged…'
          : paths.length === 1
            ? 'Stash this file…'
            : `Stash these ${paths.length.toLocaleString()} files…`,
        icon: 'git-stash',
        hint: staged ? 'git stash push --staged' : `git stash push ${untracked ? '-u ' : ''}<files>`,
        disabled: !!unstashable,
        reason: unstashable,
        onSelect: () =>
          void runOperation(
            staged
              ? { kind: 'stashPush', stagedOnly: true }
              : { kind: 'stashPush', paths, includeUntracked: untracked },
          ),
      },
    );
  }
  if (kind === 'changes') {
    const changed = discardable(files);
    entries.push(
      { kind: 'separator' },
      {
        id: 'discard-all',
        label: 'Discard all…',
        icon: NAMES.discard.icon,
        danger: true,
        hint: 'git restore --worktree',
        disabled: changed.length === 0,
        reason: 'Submodules are updated, not discarded',
        onSelect: () => actions.discard(changed),
      },
    );
  } else if (kind === 'untracked') {
    entries.push(
      { kind: 'separator' },
      {
        id: 'clean',
        label: 'Clean…',
        icon: 'trash',
        danger: true,
        hint: 'git clean',
        onSelect: () => void runOperation({ kind: 'clean' }),
      },
    );
  }
  openMenu(anchor, entries);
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
        onSelect: () => actions.markResolved(path),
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
        icon: untracked ? 'trash' : NAMES.discard.icon,
        danger: true,
        hint: untracked ? `git clean -f -- ${path}` : `git restore --worktree -- ${path}`,
        onSelect: () => actions.discard([path]),
      },
    );
  }
  openMenu(anchor, entries);
}
