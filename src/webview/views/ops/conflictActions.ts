import type { ConflictSide, OpState, SubmoduleConflict } from '../../../shared/operations';
import { errorText } from '../../bridge/errorText';
import { pathLabel } from '../../components/PathText';
import { toast } from '../../components/Toast';
import { shortSha } from '../../graph/format';
import { hostRpc } from '../../state/store';
import { refreshOpState } from '../../state/operations';
import type { ConflictSides } from './conflictSides';

export const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** Files git is at work on: another click on them does nothing until it is done. */
const busy = new Set<string>();

/**
 * Runs an action on conflicted files, and shows what git's index says then (not when it answers
 * false: it has something to ask first, and did nothing).
 */
export async function onConflicts(
  repoId: string,
  paths: readonly string[],
  failure: string,
  action: () => Promise<unknown>,
): Promise<void> {
  const keys = paths.map((path) => `${repoId}\0${path}`);
  if (keys.some((key) => busy.has(key))) return;
  for (const key of keys) busy.add(key);
  try {
    // Until the rows say what came of it, the files are not to be pressed again.
    if ((await action()) !== false) await refreshOpState(repoId);
  } catch (error) {
    toast(failure, { kind: 'error', detail: errorText(error) });
    await refreshOpState(repoId);
  }
  for (const key of keys) busy.delete(key);
}

const copiesText = (copies: readonly string[]) =>
  copies.length === 1
    ? `Your edited version is kept as ${pathLabel(copies[0]!)}.`
    : `Your edited versions of ${copies.length} files are kept beside them, as .orig.`;

function sayCopies(copies: readonly string[]): void {
  if (copies.length === 0) return;
  toast(copiesText(copies).slice(0, -1), {
    detail: 'What had changed since git stopped is in there.',
  });
}

/** Brings the conflicts of these files back, as git left them. */
export const reopenConflicts = (repoId: string, paths: readonly string[]) =>
  onConflicts(
    repoId,
    paths,
    paths.length === 1 ? 'Could not bring the conflict back' : 'Could not bring the conflicts back',
    async () => sayCopies((await hostRpc().call('conflict.reopen', { repoId, paths })).copies),
  );

/** The file gets one side's version whole (or goes, where that side has none), and is settled. */
export const takeSide = (repoId: string, path: string, side: ConflictSide) =>
  onConflicts(repoId, [path], 'Could not take that side', async () =>
    sayCopies((await hostRpc().call('conflict.take', { repoId, paths: [path], side })).copies),
  );

/**
 * Settles files that have no conflicts left as they are now. One of them may have got some since:
 * then none is settled, and which it is gets said.
 */
export const markAllResolved = (repoId: string, paths: readonly string[]) =>
  onConflicts(repoId, paths, 'Could not mark them resolved', async () => {
    const { left } = await hostRpc().call('conflict.markResolved', { repoId, paths });
    if (left.length > 0)
      toast('No file was marked resolved', {
        kind: 'error',
        detail: `${left.map(({ path }) => pathLabel(path)).join(', ')} still ${left.length === 1 ? 'has' : 'have'} conflicts marked.`,
      });
  });

/** Records one side's commit for a submodule, which resolves its conflict. */
export const recordCommit = (
  repoId: string,
  kind: OpState['kind'],
  { path }: SubmoduleConflict,
  side: ConflictSide,
) =>
  onConflicts(repoId, [path], 'Could not record that commit', async () => {
    const { recorded, checkedOut } = await hostRpc().call('conflict.recordSubmodule', { repoId, path, side });
    const done =
      kind === 'am'
        ? 'once the patches are applied'
        : kind
          ? `once the ${kind} is done`
          : 'once this is committed';
    toast(`${path} records ${shortSha(recorded)}`, {
      kind: 'success',
      detail:
        checkedOut === recorded
          ? 'Resolved: that is the commit checked out in it.'
          : checkedOut
            ? `Resolved. Its folder has ${shortSha(checkedOut)} checked out: update it ${done}, or check out ${shortSha(recorded)} in it.`
            : 'Resolved. It is not checked out here.',
      durationMs: checkedOut === recorded ? undefined : 9000,
    });
  });

export const openConflicted = (repoId: string, path: string) =>
  void hostRpc()
    .call('file.open', { repoId, path })
    .catch((error: unknown) => toast('Could not open the file', { kind: 'error', detail: errorText(error) }));

/** VS Code's 3-way editor, with the sides named as Lanefold names them. */
export const openMergeEditor = (repoId: string, path: string, sides: ConflictSides) =>
  void hostRpc()
    .call('conflict.mergeEditor', {
      repoId,
      path,
      current: { title: sides.currentName, detail: sides.currentTitle },
      incoming: { title: sides.incomingName, detail: sides.incomingTitle },
    })
    .catch((error: unknown) =>
      toast('Could not open the merge editor', { kind: 'error', detail: errorText(error) }),
    );

/** One side for all open files, held up by files that were edited since git stopped. */
export interface AskedSide {
  readonly side: ConflictSide;
  readonly paths: readonly string[];
  readonly edited: readonly string[];
}

/**
 * Settles files with one side in one go. `edited`: 'ask' does nothing while some of them were
 * edited since git stopped, and says so (the answer is what to ask about); 'leave' takes the
 * others only.
 */
export async function takeForAll(
  repoId: string,
  { side, paths }: Omit<AskedSide, 'edited'>,
  sides: ConflictSides,
  edited?: 'ask' | 'leave',
): Promise<AskedSide | undefined> {
  let ask: AskedSide | undefined;
  await onConflicts(repoId, paths, 'Could not take that side', async () => {
    const result = await hostRpc().call('conflict.take', { repoId, paths, side, edited });
    if (result.edited?.length) {
      ask = { side, paths, edited: result.edited };
      return false;
    }
    const { taken, copies, open } = result;
    if (taken.length === 0 && open.length === 0) return true;
    const [version, name] =
      side === 'ours'
        ? [sides.currentVersion, sides.currentShort]
        : [sides.incomingVersion, sides.incomingShort];
    const details = [
      copies.length > 0 ? copiesText(copies) : '',
      open.length > 0
        ? `${open.map(pathLabel).join(', ')} ${open.length === 1 ? 'is' : 'are'} left open: ${name} has no such submodule.`
        : '',
    ];
    toast(`${count(taken.length, 'file')} resolved with ${version}`, {
      kind: 'success',
      detail: details.filter(Boolean).join(' ') || undefined,
      action:
        taken.length > 0
          ? {
              label: taken.length === 1 ? 'Reopen it' : 'Reopen them',
              run: () => void reopenConflicts(repoId, taken),
            }
          : undefined,
      durationMs: 8000,
      repoId,
    });
    return true;
  });
  return ask;
}
