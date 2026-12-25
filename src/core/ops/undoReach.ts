/*
 * What Undo does with each operation: which ones leave a journal entry at all, and what the
 * review says of it. Both read the one list here, so that they cannot say different things.
 */

import type { OperationKind, OpState, UndoReach } from '../../shared/operations';

/**
 * Whether an operation is journaled, which is what Undo works from. The others change what Undo
 * cannot (and should not) restore. A plan whose entry covers only a part, or that leaves none this
 * time, says so itself (see PlanBuilder.undo).
 */
export const JOURNALED: Readonly<Record<OperationKind, boolean>> = {
  checkout: true,
  createBranch: true,
  deleteBranch: true,
  deleteBranches: true,
  renameBranch: true,
  moveBranch: true,
  createTag: true,
  deleteTag: true,
  deleteTags: true,
  moveTag: true,
  reset: true,
  cherryPick: true,
  revert: true,
  merge: true,
  rebase: true,
  rewrite: true,
  commit: true,
  amendInto: true,
  discard: true,
  discardLines: true,
  restoreFiles: true,
  stopTracking: true,
  clean: true,
  applyPatch: true,
  applyFileChanges: true,
  stashPush: true,
  stashApply: true,
  stashDrop: true,
  stashBranch: true,
  stashStore: true,
  pull: true,
  runGit: true,
  // They go on with an operation, which is journaled as a whole once it is over.
  continue: true,
  skip: true,
  abort: true,
  startSplit: true,
  // They change the remote or remote-tracking refs.
  fetch: false,
  push: false,
  pushTag: false,
  deleteRemoteTag: false,
  deleteRemoteBranch: false,
  deleteRemoteBranches: false,
  // Bisect walks HEAD over commits to test; stopping it returns to where it started.
  bisectStart: false,
  bisectMark: false,
  bisectRun: false,
  // Worktrees are folders: Undo cannot sensibly delete or recreate them.
  addWorktree: false,
  removeWorktree: false,
  // Submodules are repositories of their own (clones, checkouts, their settings).
  updateSubmodules: false,
  addSubmodule: false,
  syncSubmodules: false,
  deinitSubmodules: false,
  // Git settings, not history.
  setIdentity: false,
  setUpstream: false,
  // Remotes: settings and remote branches (each plan says how to go back).
  addRemote: false,
  renameRemote: false,
  removeRemote: false,
  setRemoteUrl: false,
  chooseFetched: false,
};

/** What Undo does with an operation of this kind, unless its plan says otherwise (`own`). */
export function undoReach(kind: OperationKind, own?: UndoReach): UndoReach {
  return JOURNALED[kind] ? (own ?? { takes: 'all' }) : { takes: 'none' };
}

/**
 * What Undo does with going on from where git stopped (`label`: in what). An operation Lanefold
 * started is journaled as a whole once it is over; of one started elsewhere, only what is
 * committed from here on. An abort leaves nothing to take back: git forgets what was in progress.
 */
export function undoOfStop(
  { started, opState }: { readonly started?: unknown; readonly opState: OpState },
  kind: OperationKind,
  label: string,
): UndoReach {
  if (kind === 'abort' || opState.kind === 'bisect') return { takes: 'none' };
  if (started) return { takes: 'all', text: `Undo takes back the whole ${label}, once it is done` };
  if (opState.kind === 'rebase') return { takes: 'none' };
  return { takes: 'all', text: 'Undo takes back what this commits' };
}
