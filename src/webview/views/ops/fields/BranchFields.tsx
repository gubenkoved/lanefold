import { editSheet } from '../../../state/operations';
import { TextField, Checkbox, type FieldProps } from './controls';

export function CreateBranchFields({ operation, errors }: FieldProps<'createBranch' | 'stashBranch'>) {
  return (
    <>
      <TextField
        label="Branch name"
        value={operation.name}
        placeholder="feature/my-change"
        autoFocus
        error={errors.name}
        onChange={(name) =>
          editSheet({ ...operation, name: name.trim() === name ? name : name.replace(/\s/g, '-') })
        }
      />
      {operation.kind === 'createBranch' && (
        <Checkbox
          label="Switch to the new branch"
          checked={!!operation.checkout}
          onChange={(checkout) => editSheet({ ...operation, checkout })}
        />
      )}
    </>
  );
}

export function CreateTagFields({ operation, errors }: FieldProps<'createTag'>) {
  return (
    <>
      <TextField
        label="Tag name"
        value={operation.name}
        placeholder="v1.2.0"
        autoFocus
        error={errors.name}
        onChange={(name) => editSheet({ ...operation, name })}
      />
      <TextField
        label="Message"
        value={operation.message ?? ''}
        placeholder="Optional — a message makes it an annotated tag"
        multiline
        onChange={(message) => editSheet({ ...operation, message })}
      />
    </>
  );
}

export function RenameBranchFields({ operation, plan, errors }: FieldProps<'renameBranch'>) {
  return (
    <>
      <TextField
        label="New name"
        value={operation.to}
        autoFocus
        error={errors.to}
        onChange={(to) => editSheet({ ...operation, to })}
      />
      {/* Only for a branch with an upstream on a remote (or when it was asked for). */}
      {plan?.remoteBranch || operation.remote ? (
        <Checkbox
          label={`Also rename it on ${plan?.upstreamRemote ?? 'its remote'} (Undo cannot take that back)`}
          checked={!!operation.remote}
          onChange={(remote) => editSheet({ ...operation, remote })}
        />
      ) : null}
    </>
  );
}

export function DeleteBranchFields({ operation, plan }: FieldProps<'deleteBranch'>) {
  // Only for a branch with an upstream on a remote (or when it was asked for).
  return plan?.remoteBranch || operation.remote ? (
    <Checkbox
      label={`Also delete ${plan?.remoteBranch ?? 'its upstream'} from the remote (Undo cannot bring that back)`}
      checked={!!operation.remote}
      onChange={(remote) => editSheet({ ...operation, remote })}
    />
  ) : null;
}
