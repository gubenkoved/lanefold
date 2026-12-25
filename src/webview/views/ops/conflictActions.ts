import type { ConflictSide } from '../../../shared/operations';
import { errorText } from '../../bridge/errorText';
import { pathLabel } from '../../components/PathText';
import { toast } from '../../components/Toast';
import { hostRpc } from '../../state/store';
import { refreshOpState } from '../../state/operations';
import type { ConflictSides } from './SubmoduleConflict';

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

export function sayCopies(copies: readonly string[]): void {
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
    toast(`${count(taken.length, 'file')} settled with ${version}`, {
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
