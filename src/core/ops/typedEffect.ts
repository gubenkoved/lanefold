/*
 * What a git command typed in the Git Console did, as far as Undo can take it back. Lanefold
 * does not know what a typed command is for, so it compares the repository before and after:
 * the refs, the stash list, the index and the working tree.
 */

import { randomUUID } from 'node:crypto';
import type {
  JournalEntry,
  OperationResult,
  OpState,
  RefState,
  StashChange,
  WorkState,
} from '../../shared/operations';
import { GitError } from '../git/errors';
import { emptyTree } from '../repo/repoData';
import type { Repository } from '../repo/repository';
import { readStashList } from '../repo/stash';
import { diffRefStates, headMoved } from './refState';
import { describeGitFailure } from './results';
import { sameWorkState } from './snapshot';

/** The stash list, newest first, as far as a change to it is told. */
export type StashList = readonly { readonly sha: string; readonly subject: string }[];

export async function readStashes(repo: Repository): Promise<StashList | undefined> {
  // Unreadable (it changed under the read): then its changes are not journaled.
  return readStashList(repo).catch(() => undefined);
}

/**
 * How a command changed the stash list, where Undo can reverse it: one stash more on top, or
 * one gone. Anything else (the list cleared, say) is not Undo's to take back.
 */
export function stashChangeBetween(
  before: StashList | undefined,
  after: StashList | undefined,
): StashChange | undefined {
  if (!before || !after) return undefined;
  const had = new Set(before.map((stash) => stash.sha));
  const has = new Set(after.map((stash) => stash.sha));
  const created = after.filter((stash) => !had.has(stash.sha));
  const removed = before.filter((stash) => !has.has(stash.sha));
  if (created.length === 1 && removed.length === 0 && after[0]?.sha === created[0]!.sha)
    return { created: created[0]!.sha };
  if (removed.length === 1 && created.length === 0)
    return { removed: { sha: removed[0]!.sha, subject: removed[0]!.subject } };
  return undefined;
}

/** What differs between two trees, as git lists it (the same text for the same differences). */
async function treeDiff(repo: Repository, from: string, to: string): Promise<string> {
  const { stdout } = await repo.git(['diff-tree', '-r', '-z', '--no-renames', from, to], {
    readOnly: true,
    background: true,
    label: 'What the command changed',
  });
  return stdout;
}

/**
 * Whether the files only followed HEAD: what was uncommitted before the command (staged, in
 * the working tree, untracked) is uncommitted after it exactly as it was, so moving HEAD back
 * puts every file back too. True of a merge, a checkout or a `reset --hard` that had nothing to
 * overwrite; not of one that threw changes away, nor of a commit (which took them in).
 */
async function filesFollowedHead(
  repo: Repository,
  state: {
    readonly before: RefState;
    readonly after: RefState;
    readonly snapshot: string;
    readonly filesBefore: WorkState;
    readonly filesAfter: WorkState;
  },
): Promise<boolean> {
  const { before, after, snapshot, filesBefore, filesAfter } = state;
  const tree = (head: string | undefined) => (head ? `${head}^{tree}` : emptyTree(repo.objectFormat));
  try {
    // The index after, as a tree (git cannot write one while files are conflicted).
    const index = await repo.git(['write-tree'], { background: true, label: 'What the command changed' });
    const [stagedBefore, stagedAfter, changedBefore, changedAfter] = await Promise.all([
      // The snapshot's parent holds the index as it was.
      treeDiff(repo, tree(before.head), `${snapshot}^1^{tree}`),
      treeDiff(repo, tree(after.head), index.stdout.trim()),
      treeDiff(repo, tree(before.head), filesBefore.worktree),
      treeDiff(repo, tree(after.head), filesAfter.worktree),
    ]);
    return stagedBefore === stagedAfter && changedBefore === changedAfter;
  } catch {
    return false;
  }
}

export interface TypedRun {
  readonly title: string;
  readonly before: RefState;
  readonly after: RefState;
  /** The snapshot taken before it ran, and the files as they were then and are now. */
  readonly snapshot: string | undefined;
  readonly filesBefore: WorkState | undefined;
  readonly filesAfter: WorkState | undefined;
  readonly stash: StashChange | undefined;
}

/**
 * The journal entry of a typed command that ran to its end, or undefined when it changed
 * nothing Undo restores. What Undo does depends on what the command did:
 * - only refs moved, the files staying as they were (a branch moved, a commit of what was
 *   staged): Undo and Redo move the refs, without touching the files;
 * - HEAD moved and the files followed it (a merge, a `reset --hard` over nothing uncommitted):
 *   Undo and Redo move HEAD, and the files follow again;
 * - uncommitted changes were made, taken in or thrown away: Undo puts the refs, the index and
 *   the files back exactly, from the snapshot, if they are still as the command left them.
 */
export async function typedEntry(repo: Repository, run: TypedRun): Promise<JournalEntry | undefined> {
  const { title, before, after, snapshot, filesBefore, filesAfter, stash } = run;
  const refsSame =
    !headMoved(before, after) && before.head === after.head && diffRefStates(before, after).length === 0;
  const filesSame = sameWorkState(filesBefore, filesAfter);
  if (refsSame && filesSame && !stash) return undefined;
  const entry: JournalEntry = { id: randomUUID(), title, kind: 'runGit', time: Date.now(), before, after };
  if (!stash) {
    // HEAD on the same commit, or the same branch on another one, under the same files.
    if (filesSame && (!headMoved(before, after) || before.head === after.head))
      return { ...entry, keepFiles: true };
    if (
      !filesSame &&
      before.head !== after.head &&
      snapshot &&
      filesBefore &&
      filesAfter &&
      (await filesFollowedHead(repo, { before, after, snapshot, filesBefore, filesAfter }))
    )
      return entry;
  } else if (refsSame && filesSame) {
    // Only the stash list changed (a stash dropped): the files have nothing to bring back.
    return { ...entry, stash };
  }
  return { ...entry, snapshot, afterFiles: filesAfter, stash };
}

/**
 * Whether git is stopped where it was before a typed command ran: the same operation, at the
 * same step. What the command changed then counts as work done since git stopped (an abort
 * saves it first), so the record of that stop stays as it is.
 */
export function sameStop(
  before: OpState,
  after: OpState,
  origin: { readonly before: string | undefined; readonly after: string | undefined },
): boolean {
  return (
    before.kind === after.kind &&
    before.step === after.step &&
    before.commit === after.commit &&
    origin.before === origin.after
  );
}

/**
 * The result of a typed command that leaves nothing to journal: one that only reads, or one
 * typed while git was stopped, which is stopped there still. It ran; the console shows the rest.
 */
export function typedStepResult(title: string, failure: unknown): OperationResult {
  if (failure === undefined) return { status: 'done', title, message: '' };
  const error = failure instanceof GitError ? failure : undefined;
  return {
    status: 'failed',
    title,
    message: error ? describeGitFailure(error) : failure instanceof Error ? failure.message : String(failure),
    errorKind: error?.kind,
    files: error?.files,
  };
}
