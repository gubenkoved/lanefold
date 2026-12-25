import type { WorktreeChanges } from '../../shared/models';
import {
  discardRun,
  pathsToDiscard,
  pathsToStage,
  pathsToUnstage,
  type ViewCommand,
} from '../../shared/paletteCommands';
import { errorText } from '../bridge/errorText';
import { toast } from '../components/Toast';
import { isWorkingTreeSha } from '../graph/format';
import { changeIndex } from './indexChanges';
import { runOperation, whenActive } from './operations';
import { hostRpc, showBranches, showInLog, showReflog, showStashes, tabsLoaded } from './store';

/*
 * The commands of the Command Palette that the view runs itself (see ViewCommand): they show one
 * of its views, or do what its buttons above the uncommitted changes do.
 */

const files = (count: number) => `${count} file${count === 1 ? '' : 's'}`;

/** What a command has to say: the latest takes the place of the one before. */
const say = (message: string, options: Omit<NonNullable<Parameters<typeof toast>[1]>, 'group'> = {}) =>
  toast(message, { ...options, group: 'palette' });

/** Stages or unstages every file `paths` names among the uncommitted changes, and says so. */
async function changeAll(
  repoId: string,
  method: 'index.stage' | 'index.unstage',
  paths: (changes: WorktreeChanges) => string[],
): Promise<void> {
  const staging = method === 'index.stage';
  try {
    const rpc = hostRpc();
    const changes = await rpc.call('repo.worktreeChanges', { repoId });
    const all = paths(changes);
    if (all.length === 0) {
      say(staging ? 'There are no changes to stage' : 'Nothing is staged', {
        detail:
          staging && changes.conflicted.length > 0
            ? 'Files with conflicts are staged one by one, as they are resolved.'
            : undefined,
      });
      return;
    }
    await changeIndex(repoId, rpc.call(method, { repoId, paths: all }));
    say(`${staging ? 'Staged' : 'Unstaged'} ${files(all.length)}`, { kind: 'success' });
  } catch (error) {
    say(staging ? 'Could not stage the changes' : 'Could not unstage the changes', {
      kind: 'error',
      detail: errorText(error),
    });
  }
}

/** The review of throwing away every unstaged change, as “Discard all…” above them opens it. */
export async function discardAll(repoId: string): Promise<void> {
  try {
    const changes = await hostRpc().call('repo.worktreeChanges', { repoId });
    const paths = pathsToDiscard(changes);
    if (paths.length === 0) {
      say('There are no unstaged changes to discard', {
        detail:
          changes.staged.length > 0
            ? 'Staged changes are kept: unstage them first.'
            : changes.untracked.length > 0
              ? 'New files are deleted one by one.'
              : undefined,
      });
      return;
    }
    const { operation, review } = discardRun(paths);
    await runOperation(operation, { review });
  } catch (error) {
    say('Could not read the uncommitted changes', { kind: 'error', detail: errorText(error) });
  }
}

/** The uncommitted changes (the row `sha`) with the cursor in the commit box, if there are any. */
async function commitChanges(repoId: string, sha: string): Promise<void> {
  try {
    const tree = await hostRpc().call('repo.workingTree', { repoId });
    if (tree.staged + tree.unstaged + tree.untracked + tree.conflicted === 0) {
      say('There are no changes to commit');
      return;
    }
  } catch {
    // The view says what is wrong with the repository.
  }
  showInLog(repoId, sha, 'commitBox');
}

/** The view's commands that show one of its views. */
const SHOWS: Partial<Record<ViewCommand, () => void>> = {
  showBranches: () => showBranches(),
  showStashes: () => showStashes(),
  // The reflog the tab showed last: HEAD's, or a branch's.
  showReflog: () => showReflog(),
};

/** Its commands on a repository's uncommitted changes (`sha`: their row, for the one that shows it). */
const ON_CHANGES: Partial<Record<ViewCommand, (repoId: string, sha: unknown) => void>> = {
  stageAll: (repoId) => void changeAll(repoId, 'index.stage', pathsToStage),
  unstageAll: (repoId) => void changeAll(repoId, 'index.unstage', pathsToUnstage),
  discardAll: (repoId) => void discardAll(repoId),
  commitChanges: (repoId, sha) => {
    if (typeof sha === 'string' && isWorkingTreeSha(sha)) void commitChanges(repoId, sha);
  },
};

const own = <T>(commands: Partial<Record<ViewCommand, T>>, command: string): T | undefined =>
  Object.hasOwn(commands, command) ? commands[command as ViewCommand] : undefined;

/** Wires the view's own commands to the host (after the store is connected). */
export function connectPaletteCommands(): void {
  hostRpc().on('command.run', ({ command, args }) => {
    const show = own(SHOWS, command);
    if (show) void tabsLoaded().then(show);
    const run = own(ON_CHANGES, command);
    const { repoId, sha } = (args ?? {}) as { repoId?: unknown; sha?: unknown };
    if (!run || typeof repoId !== 'string') return;
    // The host made the repository the active one first; its tabs may still be loading.
    void whenActive(repoId)
      .then((active) => (active ? tabsLoaded().then(() => true) : false))
      .then((ready) => ready && run(repoId, sha));
  });
}
