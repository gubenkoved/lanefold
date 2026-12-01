import {
  extensionOf,
  folderOf,
  ignorePattern,
  type IgnoreScope,
  type IgnoreWhat,
} from '../../../shared/ignore';
import type { ChangedFile } from '../../../shared/models';
import { errorText } from '../../bridge/errorText';
import type { MenuEntry } from '../../components/Menu';
import { toast } from '../../components/Toast';
import { runOperation } from '../../state/operations';
import { hostRpc } from '../../state/store';

/** The ignore files, as the menu and the confirmation name them. */
const SCOPES: readonly { scope: IgnoreScope; label: string; file: string; note: string }[] = [
  { scope: 'shared', label: 'for everyone', file: '.gitignore', note: 'which is committed with the rest' },
  {
    scope: 'local',
    label: 'only in this clone',
    file: '.git/info/exclude',
    note: 'which stays on this computer',
  },
];

/** Adds the rule, and says what was added and where (or that it was there). */
async function ignore(repoId: string, path: string, what: IgnoreWhat, scope: IgnoreScope): Promise<void> {
  try {
    const { pattern, file, added } = await hostRpc().call('ignore.add', { repoId, path, what, scope });
    if (added) toast(`Added “${pattern}” to ${file}`, { kind: 'success' });
    else toast(`${file} has “${pattern}” already`, { kind: 'info' });
  } catch (error) {
    toast('Could not add the ignore rule', { kind: 'error', detail: errorText(error) });
  }
}

/**
 * “Ignore”, for an untracked file: the file, the folder it is in or every file with its
 * extension, each for everyone (.gitignore) or only in this clone (.git/info/exclude).
 */
export function ignoreEntry(repoId: string, file: ChangedFile): MenuEntry {
  const { path } = file;
  const folder = folderOf(path);
  const extension = extensionOf(path);
  const choices: readonly { what: IgnoreWhat; label: string }[] = [
    { what: 'file', label: 'This file' },
    ...(folder === undefined ? [] : [{ what: 'folder' as const, label: `The folder ${folder}/` }]),
    ...(extension === undefined ? [] : [{ what: 'extension' as const, label: `Every .${extension} file` }]),
  ];
  const entries = SCOPES.flatMap(({ scope, label, file: target, note }, index): MenuEntry[] => [
    ...(index > 0 ? [{ kind: 'separator' } as const] : []),
    ...choices.flatMap((choice): MenuEntry[] => {
      const pattern = ignorePattern(path, choice.what);
      // A name no pattern can hold (a line break in it) is not offered.
      if (pattern === undefined) return [];
      return [
        {
          id: `ignore-${choice.what}-${scope}`,
          label: `${choice.label}, ${label}`,
          hint: `Adds “${pattern}” to ${target}, ${note}`,
          onSelect: () => void ignore(repoId, path, choice.what, scope),
        },
      ];
    }),
  ]);
  const possible = entries.some((entry) => entry.kind !== 'separator');
  return {
    kind: 'submenu',
    id: 'ignore',
    label: 'Ignore',
    icon: 'eye-closed',
    disabled: !possible,
    reason: 'Its name has a line break, which no ignore rule can hold',
    entries,
  };
}

/**
 * “Stop tracking…”, for a tracked file: no ignore rule hides one, so this is how it leaves the
 * repository while staying on disk.
 */
export function stopTrackingEntry(file: ChangedFile, staged: boolean): MenuEntry {
  const deleted = file.status === 'D';
  return {
    id: 'stop-tracking',
    label: 'Stop tracking…',
    icon: 'exclude',
    hint: `git rm --cached -- ${file.path}`,
    disabled: deleted,
    reason: staged ? 'It is staged as deleted already' : 'It is deleted: stage that instead',
    onSelect: () => void runOperation({ kind: 'stopTracking', paths: [file.path], ignore: true }),
  };
}
