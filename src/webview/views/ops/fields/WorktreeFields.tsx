import { useRef } from 'react';
import { type Operation } from '../../../../shared/operations';
import { editSheet } from '../../../state/operations';
import { folderFromUrl } from '../../log/submodules';
import { TextField, Checkbox, type FieldProps } from './controls';
import { type FieldError } from '../sheetReview';
import styles from './controls.module.css';

function DetachedCommits({
  operation,
  review,
  count,
  error,
}: {
  operation: Extract<Operation, { kind: 'removeWorktree' }>;
  review: string;
  count: number;
  error?: FieldError;
}) {
  const { path, missing, detached } = operation;
  const discard = !!detached && 'discard' in detached;
  // Toggling discard clears file consent, but keep the name if the user changes their mind.
  const draft = useRef('');
  return (
    <>
      <fieldset className={styles.fields} disabled={discard}>
        <TextField
          label="Branch name"
          value={detached && 'branch' in detached ? detached.branch : ''}
          placeholder={discard ? 'No branch will be created' : 'feature/my-change'}
          autoFocus
          error={error?.soft || discard ? undefined : error}
          onChange={(name) => {
            draft.current = name.replace(/\s/g, '-');
            editSheet({ kind: 'removeWorktree', path, missing, detached: { review, branch: draft.current } });
          }}
        />
      </fieldset>
      <Checkbox
        label={`${missing ? 'Forget' : 'Remove'} without keeping ${count === 1 ? 'this commit (it may be lost)' : 'these commits (they may be lost)'}`}
        checked={discard}
        onChange={(checked) =>
          editSheet({
            kind: 'removeWorktree',
            path,
            missing,
            detached: checked
              ? { review, discard: true }
              : draft.current
                ? { review, branch: draft.current }
                : undefined,
          })
        }
      />
    </>
  );
}

export function AddWorktreeFields({ operation, errors }: FieldProps<'addWorktree'>) {
  return (
    <>
      <TextField
        label="Folder"
        value={operation.path}
        placeholder="Where to check it out (a new or empty folder)"
        autoFocus
        error={errors.path}
        onChange={(path) => editSheet({ ...operation, path })}
        hint="A relative path is taken from the repository’s folder."
      />
      {operation.newBranch !== undefined ? (
        <TextField
          label="New branch"
          value={operation.newBranch}
          placeholder="feature/my-change"
          error={errors.newBranch}
          onChange={(newBranch) => editSheet({ ...operation, newBranch: newBranch.replace(/\s/g, '-') })}
        />
      ) : null}
    </>
  );
}

export function RemoveWorktreeFields({ operation, plan, errors }: FieldProps<'removeWorktree'>) {
  const review = plan?.detachedReview;
  // Only when there is work to discard or deletion was already selected.
  const kept = plan?.clean;
  const submodules = kept?.submoduleCount ?? 0;
  const loss = !submodules
    ? 'its uncommitted changes and untracked files'
    : submodules === kept?.total
      ? 'the submodules checked out in it'
      : 'local changes, untracked files and checked-out submodules';
  return (
    <>
      {review ? (
        <DetachedCommits
          key={review}
          review={review}
          operation={operation}
          count={plan.orphaned!}
          error={errors.name}
        />
      ) : null}
      {kept || operation.force ? (
        <Checkbox
          label={`Delete ${loss} too (Undo cannot bring them back)`}
          checked={!!operation.force}
          wayOn={!!plan?.blocked && !operation.force}
          onChange={(force) => editSheet({ ...operation, force })}
        />
      ) : null}
    </>
  );
}

export function AddSubmoduleFields({ operation, errors }: FieldProps<'addSubmodule'>) {
  return (
    <>
      <TextField
        label="Repository URL"
        value={operation.url}
        placeholder="https://example.com/team/library.git"
        autoFocus
        error={errors.url}
        // The folder follows the URL until it is edited.
        onChange={(url) =>
          editSheet({
            ...operation,
            url,
            path: operation.path === folderFromUrl(operation.url) ? folderFromUrl(url) : operation.path,
          })
        }
      />
      <TextField
        label="Folder"
        value={operation.path}
        placeholder="Where to put it (a new or empty folder)"
        error={errors.path}
        onChange={(path) => editSheet({ ...operation, path })}
        hint="Inside this repository; a relative path is taken from its folder."
      />
      <TextField
        label="Branch"
        value={operation.branch ?? ''}
        placeholder="Optional — a branch for it to follow"
        error={errors.branch}
        onChange={(branch) => editSheet({ ...operation, branch: branch.trim() })}
      />
    </>
  );
}

export function UpdateSubmodulesFields({ operation }: FieldProps<'updateSubmodules'>) {
  return (
    <Checkbox
      label={`Also update the submodules inside ${operation.paths?.length === 1 ? 'it' : 'them'}`}
      checked={!!operation.recursive}
      onChange={(recursive) => editSheet({ ...operation, recursive })}
    />
  );
}
