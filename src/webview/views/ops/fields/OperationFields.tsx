import { FetchChoiceFields } from './FetchChoiceFields';
import { type Operation } from '../../../../shared/operations';
import { type FieldContext, type FieldProps } from './controls';
import { RebaseFields } from './RebaseFields';
import { MergeFields, CherryPickFields, ResetFields, RevertFields } from './HistoryFields';
import {
  CheckoutFields,
  CreateBranchFields,
  CreateTagFields,
  RenameBranchFields,
  DeleteBranchFields,
} from './BranchFields';
import {
  FetchFields,
  PullFields,
  PushFields,
  AddRemoteFields,
  RenameRemoteFields,
  SetRemoteUrlFields,
} from './RemoteFields';
import {
  AddWorktreeFields,
  RemoveWorktreeFields,
  AddSubmoduleFields,
  UpdateSubmodulesFields,
} from './WorktreeFields';
import { StashPushFields, ApplyPatchFields, StopTrackingFields, CleanFields } from './ChangeFields';
import { SetIdentityFields, BisectStartFields, BisectRunFields } from './RepositoryFields';
import styles from './controls.module.css';

/** Route each form to the fields that can edit its operation. */
export function OperationFields({ operation, ...context }: FieldProps) {
  return (
    <fieldset className={styles.fields} disabled={!!context.plan?.impossible}>
      {renderFields(operation, context)}
    </fieldset>
  );
}

function renderFields(operation: Operation, props: FieldContext) {
  switch (operation.kind) {
    case 'rebase':
      return <RebaseFields operation={operation} {...props} />;
    case 'checkout':
      return <CheckoutFields operation={operation} {...props} />;
    case 'merge':
      return <MergeFields operation={operation} {...props} />;
    case 'cherryPick':
      return <CherryPickFields operation={operation} {...props} />;
    case 'revert':
      return <RevertFields operation={operation} {...props} />;
    case 'reset':
      return <ResetFields operation={operation} {...props} />;
    case 'stashBranch':
    case 'createBranch':
      return <CreateBranchFields operation={operation} {...props} />;
    case 'createTag':
      return <CreateTagFields operation={operation} {...props} />;
    case 'renameBranch':
      return <RenameBranchFields operation={operation} {...props} />;
    case 'deleteBranch':
      return <DeleteBranchFields operation={operation} {...props} />;
    case 'fetch':
      return <FetchFields operation={operation} {...props} />;
    case 'pull':
      return <PullFields operation={operation} {...props} />;
    case 'push':
      return <PushFields operation={operation} {...props} />;
    case 'addRemote':
      return <AddRemoteFields operation={operation} {...props} />;
    case 'renameRemote':
      return <RenameRemoteFields operation={operation} {...props} />;
    case 'setRemoteUrl':
      return <SetRemoteUrlFields operation={operation} {...props} />;
    case 'chooseFetched':
      return <FetchChoiceFields operation={operation} {...props} />;
    case 'addWorktree':
      return <AddWorktreeFields operation={operation} {...props} />;
    case 'removeWorktree':
      return <RemoveWorktreeFields operation={operation} {...props} />;
    case 'addSubmodule':
      return <AddSubmoduleFields operation={operation} {...props} />;
    case 'updateSubmodules':
      return <UpdateSubmodulesFields operation={operation} {...props} />;
    case 'stashPush':
      return <StashPushFields operation={operation} {...props} />;
    case 'applyPatch':
      return <ApplyPatchFields operation={operation} {...props} />;
    case 'stopTracking':
      return <StopTrackingFields operation={operation} {...props} />;
    case 'clean':
      return <CleanFields operation={operation} {...props} />;
    case 'setIdentity':
      return <SetIdentityFields operation={operation} {...props} />;
    case 'bisectStart':
      return <BisectStartFields operation={operation} {...props} />;
    case 'bisectRun':
      return <BisectRunFields operation={operation} {...props} />;
    default:
      return null;
  }
}
