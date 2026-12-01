import type { ChangedFile } from '../../../shared/models';
import type { MenuEntry } from '../../components/Menu';
import { runOperation } from '../../state/operations';
import { hostRpc } from '../../state/store';
import { ignoreEntry, stopTrackingEntry } from './ignoreMenu';

/** The lists of uncommitted changes a file can be in. */
export type ChangeGroup = 'conflicts' | 'staged' | 'changes' | 'untracked';

/** What the buttons of a file's row do, for its menu to do too. */
export interface WorktreeFileActions {
  readonly stage: (paths: string[]) => void;
  readonly unstage: (paths: string[]) => void;
  readonly discard: (paths: string[]) => void;
  readonly markResolved: (paths: string[]) => void;
}

/**
 * What the menu of an uncommitted file offers between “Open changes” and its history: the file
 * itself, what its row's buttons do (so the keyboard's menu key reaches them), then setting it
 * aside and keeping it out of git: stash, and ignore or stop tracking.
 */
export function worktreeFileEntries(
  repoId: string,
  file: ChangedFile,
  group: ChangeGroup,
  actions: WorktreeFileActions,
): MenuEntry[] {
  const { path } = file;
  const gone = file.status === 'D';
  const entries: MenuEntry[] = [
    {
      id: 'open-file',
      label: 'Open file',
      icon: 'go-to-file',
      disabled: gone,
      reason: 'It is deleted: there is no file to open',
      onSelect: () =>
        void hostRpc()
          .call('file.open', { repoId, path })
          .catch(() => undefined),
    },
    { kind: 'separator' },
  ];
  if (group === 'conflicts') {
    entries.push({
      id: 'mark-resolved',
      label: 'Mark resolved (stage)',
      icon: 'check',
      hint: `git add -- ${path}`,
      onSelect: () => actions.markResolved([path]),
    });
    return entries;
  }
  if (group === 'staged')
    entries.push({
      id: 'unstage',
      label: 'Unstage',
      icon: 'remove',
      hint: `git restore --staged -- ${path}`,
      onSelect: () => actions.unstage([path]),
    });
  else
    entries.push(
      {
        id: 'stage',
        label: 'Stage',
        icon: 'add',
        hint: `git add -- ${path}`,
        onSelect: () => actions.stage([path]),
      },
      group === 'untracked'
        ? {
            id: 'discard',
            label: 'Delete file…',
            icon: 'trash',
            danger: true,
            hint: `git clean -f -- ${path}`,
            onSelect: () => actions.discard([path]),
          }
        : {
            id: 'discard',
            label: 'Discard changes…',
            icon: 'discard',
            danger: true,
            hint: `git restore --worktree -- ${path}`,
            onSelect: () => actions.discard([path]),
          },
    );
  entries.push(
    {
      id: 'stash-file',
      label: 'Stash this file…',
      icon: 'git-stash',
      hint: `git stash push -- ${path}`,
      onSelect: () =>
        void runOperation({ kind: 'stashPush', paths: [path], includeUntracked: group === 'untracked' }),
    },
    // No ignore rule hides a file git tracks: that one is taken out of the index.
    group === 'untracked' ? ignoreEntry(repoId, file) : stopTrackingEntry(file, group === 'staged'),
  );
  return entries;
}
