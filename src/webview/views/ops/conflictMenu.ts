import type { ConflictFile, ConflictSide, OpState, SubmoduleConflict } from '../../../shared/operations';
import type { MenuEntry } from '../../components/Menu';
import { shortSha } from '../../graph/format';
import { count } from './conflictActions';
import type { ConflictSides } from './conflictSides';

/** What a choice in the menu of a file does. */
export interface ConflictChoices {
  readonly openEditor: () => void;
  readonly openFile: () => void;
  readonly take: (side: ConflictSide) => void;
  readonly mark: () => void;
  readonly reopen: () => void;
  /** Of a submodule: the commits of the two sides, compared. */
  readonly compare: () => void;
}

const SEPARATOR: MenuEntry = { kind: 'separator' };

/** Open, but no conflict is left in it: it only waits to be marked as resolved. */
export const onlyToConfirm = (file: ConflictFile): boolean =>
  !file.settled && file.marked === 0 && !file.missing && !file.binary && !file.submodule;

/**
 * A side's choice for a submodule: "Keep main" → "Keep main’s commit", "Use “Bump lib”" →
 * "Use the commit “Bump lib” records".
 */
function commitLabel(label: string): string {
  if (label === 'Keep current') return 'Keep the current commit';
  if (label === 'Use incoming') return 'Use the incoming commit';
  const named = /^(Keep|Use) (“.*”)$/.exec(label);
  return named ? `${named[1]} the commit ${named[2]} records` : `${label}’s commit`;
}

/** A submodule has no text to merge: a commit is recorded for it. */
function submoduleEntries(
  { ours, theirs, checkedOut }: SubmoduleConflict,
  sides: ConflictSides,
  choices: ConflictChoices,
): MenuEntry[] {
  const record = (side: ConflictSide, label: string, commit: string | undefined): MenuEntry => ({
    id: side,
    icon: 'git-commit',
    label: commitLabel(label),
    hint: `Records ${shortSha(commit)}`,
    disabled: !commit,
    reason: 'That side removed the submodule',
    onSelect: () => choices.take(side),
  });
  return [
    {
      id: 'compare',
      icon: 'git-compare',
      label: 'Compare the two commits',
      hint: 'Opens the submodule’s own history',
      disabled: !ours || !theirs,
      reason: 'One side removed the submodule',
      onSelect: choices.compare,
    },
    SEPARATOR,
    record('ours', sides.current, ours),
    record('theirs', sides.incoming, theirs),
    SEPARATOR,
    {
      id: 'mark',
      icon: 'check',
      label: 'Mark resolved as it is now',
      hint: `Records ${shortSha(checkedOut)}, which is checked out in it`,
      disabled: !checkedOut,
      reason: 'It is not checked out here',
      onSelect: choices.mark,
    },
  ];
}

/** The ways to settle a file git stopped on. What is most likely wanted comes first. */
export function resolveEntries(
  file: ConflictFile,
  submodule: SubmoduleConflict | undefined,
  sides: ConflictSides,
  choices: ConflictChoices,
): MenuEntry[] {
  if (submodule) return submoduleEntries(submodule, sides, choices);
  const { settled, marked, missing, binary } = file;
  const mark: MenuEntry = {
    id: 'mark',
    icon: 'check',
    label: settled ? 'Stage it as it is now' : 'Mark resolved as it is now',
    hint: marked > 0 ? `Asks first: ${count(marked, 'conflict')} still marked` : 'git add',
    onSelect: choices.mark,
  };
  const reopen: MenuEntry = {
    id: 'reopen',
    icon: 'refresh',
    label: 'Bring back the conflicts',
    hint: 'What the file has now is kept beside it, as .orig',
    onSelect: choices.reopen,
  };
  const openFile: MenuEntry = {
    id: 'open',
    icon: 'go-to-file',
    label: 'Open the file',
    hint: marked > 0 ? 'With its conflicts marked, to edit by hand' : 'As it is now',
    onSelect: choices.openFile,
  };
  // Changed after it was settled: what is staged lacks that.
  if (settled) return [mark, openFile, SEPARATOR, reopen];
  if (missing === 'both')
    return [
      {
        id: 'ours',
        icon: 'trash',
        label: 'Leave it out',
        hint: 'Neither side has the file any more',
        onSelect: () => choices.take('ours'),
      },
    ];
  const whole = (side: ConflictSide): MenuEntry => {
    const [label, other] =
      side === 'ours' ? [sides.current, sides.incomingShort] : [sides.incoming, sides.currentShort];
    return missing === side
      ? {
          id: side,
          icon: 'trash',
          label: `${label}: delete the file`,
          hint: 'That side has no such file',
          onSelect: () => choices.take(side),
        }
      : {
          id: side,
          icon: 'file',
          label,
          hint: `Leaves out all that ${other} changed in it`,
          onSelect: () => choices.take(side),
        };
  };
  const lines: MenuEntry[] =
    missing || binary
      ? [openFile]
      : [
          {
            id: 'editor',
            icon: 'git-merge',
            label: 'Open the merge editor',
            hint: 'Line by line, in VS Code’s 3-way editor',
            onSelect: choices.openEditor,
          },
          openFile,
        ];
  const wholeFile: MenuEntry[] = [
    SEPARATOR,
    { kind: 'header', label: 'Whole file' },
    whole('ours'),
    whole('theirs'),
    SEPARATOR,
  ];
  return onlyToConfirm(file)
    ? [mark, SEPARATOR, ...lines, ...wholeFile, reopen]
    : [...lines, ...wholeFile, mark];
}

/** One side for every file that is still open, and those that only wait for a yes. */
export function resolveAllEntries(
  { files = [], conflicts: open }: OpState,
  sides: ConflictSides,
  take: (side: ConflictSide, paths: readonly string[]) => void,
  mark: (paths: readonly string[]) => void,
): MenuEntry[] {
  const ready = files.filter(onlyToConfirm).map((file) => file.path);
  const settled = files.length - open.length;
  const others =
    settled === 0
      ? ''
      : settled === 1
        ? ' The resolved one stays as it is.'
        : ` The ${settled} resolved ones stay as they are.`;
  const whole = (side: ConflictSide): MenuEntry => ({
    id: side,
    icon: 'file',
    label: `${side === 'ours' ? sides.current : sides.incoming} in ${settled > 0 ? 'the' : 'all'} ${open.length} ${settled > 0 ? 'files left' : 'files'}`,
    hint: `Leaves out all that ${side === 'ours' ? sides.incomingShort : sides.currentShort} changed in them.${others}`,
    onSelect: () => take(side, open),
  });
  return [
    { kind: 'title', label: `${count(open.length, 'file')} to resolve` },
    ...(ready.length > 0
      ? [
          {
            id: 'mark',
            icon: 'check',
            label: `Mark the ${ready.length} without conflicts resolved`,
            hint: 'git add',
            onSelect: () => mark(ready),
          } satisfies MenuEntry,
          SEPARATOR,
        ]
      : []),
    { kind: 'header', label: 'Whole files' },
    whole('ours'),
    whole('theirs'),
  ];
}
