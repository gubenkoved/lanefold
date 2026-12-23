/*
 * The verbs of operations: what the button that runs one says, and what its confirmation says
 * once it ran.
 */

import type { Operation } from '../../shared/operations';

/** What the review sheet’s run button says for an operation (“Delete branch”, “Force push”). */
export function actionLabel(operation: Operation): string {
  switch (operation.kind) {
    case 'checkout':
      return 'Check out';
    case 'createBranch':
      return 'Create branch';
    case 'setIdentity':
      return 'Save';
    case 'deleteBranch':
      return operation.remote ? 'Delete both' : 'Delete branch';
    case 'deleteBranches':
      return 'Delete branches';
    case 'deleteRemoteBranch':
    case 'deleteRemoteBranches':
      return 'Delete from remote';
    case 'setUpstream':
      return operation.upstream === undefined ? 'Stop tracking' : 'Set upstream';
    case 'renameBranch':
      return operation.remote ? 'Rename both' : 'Rename';
    case 'renameRemote':
      return 'Rename';
    case 'moveBranch':
      return 'Move branch';
    case 'createTag':
      return 'Create tag';
    case 'deleteTag':
      return 'Delete tag';
    case 'deleteTags':
      return 'Delete tags';
    case 'moveTag':
      return 'Move tag';
    case 'reset':
      return 'Reset';
    case 'revert':
      return 'Revert';
    case 'cherryPick':
      return 'Cherry-pick';
    case 'merge':
      return 'Merge';
    case 'rebase':
      return 'Rebase';
    case 'rewrite':
      return 'Apply';
    case 'amendInto':
      return 'Amend';
    case 'commit':
      return operation.amend ? 'Amend' : 'Commit';
    case 'stashPush':
      return 'Stash';
    case 'stashApply':
      return operation.pop ? 'Pop' : 'Apply';
    case 'stashDrop':
      return 'Drop';
    case 'stashBranch':
      return 'Create branch';
    case 'stashStore':
      return 'Put back';
    case 'discard':
    case 'discardLines':
      return 'Discard';
    case 'restoreFiles':
      return 'Restore';
    case 'stopTracking':
      return 'Stop tracking';
    case 'clean':
      return 'Delete files';
    case 'applyFileChanges':
      return operation.reverse ? 'Take out' : 'Apply';
    case 'applyPatch':
      return 'Apply';
    case 'fetch':
      return 'Fetch';
    case 'pull':
      return 'Pull';
    case 'push':
      return operation.force ? 'Force push' : 'Push';
    case 'bisectStart':
      return 'Start bisecting';
    case 'bisectMark':
      return operation.verdict === 'skip' ? 'Skip' : `Mark ${operation.verdict}`;
    case 'bisectRun':
      return 'Run';
    case 'addWorktree':
      return 'Create worktree';
    case 'removeWorktree':
      return operation.missing ? 'Forget worktree' : 'Remove worktree';
    case 'updateSubmodules':
      return operation.init ? 'Initialize' : 'Update';
    case 'addSubmodule':
      return 'Add submodule';
    case 'syncSubmodules':
      return 'Sync';
    case 'deinitSubmodules':
      return 'Deinitialize';
    case 'pushTag':
      return operation.replace ? 'Replace' : 'Push';
    case 'deleteRemoteTag':
      return 'Delete from remote';
    case 'runGit':
      return 'Run';
    case 'continue':
      return 'Continue';
    case 'skip':
      return 'Skip';
    case 'abort':
      return 'Abort';
    case 'addRemote':
      return 'Add remote';
    case 'removeRemote':
      return 'Remove remote';
    case 'chooseFetched':
      return 'Save';
    case 'setRemoteUrl':
      return 'Change URL';
    case 'startSplit':
      return 'Split';
    default:
      return 'Run';
  }
}

/** Titles’ first words in the past tense (longest first where one starts another). */
const PAST: readonly (readonly [string, string])[] = [
  ['Initialize and update', 'Initialized and updated'],
  ['Amend and continue', 'Amended and continued'],
  ['Check out', 'Checked out'],
  ['Force push', 'Force pushed'],
  ['Cherry-pick', 'Cherry-picked'],
  ['Abort', 'Aborted'],
  ['Add', 'Added'],
  ['Amend', 'Amended'],
  ['Apply', 'Applied'],
  ['Change', 'Changed'],
  ['Clean', 'Cleaned'],
  ['Commit', 'Committed'],
  ['Conclude', 'Concluded'],
  ['Continue', 'Continued'],
  ['Create', 'Created'],
  ['Deinitialize', 'Deinitialized'],
  ['Delete', 'Deleted'],
  ['Discard', 'Discarded'],
  ['Drop', 'Dropped'],
  ['Edit', 'Edited'],
  ['Fetch', 'Fetched'],
  ['Finish', 'Finished'],
  ['Forget', 'Forgot'],
  ['Initialize', 'Initialized'],
  ['Mark', 'Marked'],
  ['Merge', 'Merged'],
  ['Move', 'Moved'],
  ['Open', 'Opened'],
  ['Pop', 'Popped'],
  ['Pull', 'Pulled'],
  ['Push', 'Pushed'],
  ['Put', 'Put'],
  ['Rebase', 'Rebased'],
  ['Remove', 'Removed'],
  ['Rename', 'Renamed'],
  ['Reset', 'Reset'],
  ['Restore', 'Restored'],
  ['Revert', 'Reverted'],
  ['Set', 'Set'],
  ['Skip', 'Skipped'],
  ['Split', 'Split'],
  ['Stash', 'Stashed'],
  ['Stop', 'Stopped'],
  ['Sync', 'Synced'],
  ['Take', 'Took'],
  ['Unset', 'Unset'],
  ['Update', 'Updated'],
];

/**
 * A title in the past tense, for the confirmation (“Delete branch x” → “Deleted branch x”); a
 * title that does not start with a known verb stays as it is.
 */
export function pastTense(title: string): string {
  for (const [verb, past] of PAST) {
    if (title === verb || title.startsWith(`${verb} `)) return `${past}${title.slice(verb.length)}`;
  }
  return title;
}
