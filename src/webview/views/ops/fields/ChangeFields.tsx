import { type CleanScope } from '../../../../shared/operations';
import { editSheet } from '../../../state/operations';
import { TextField, ChoiceList, Checkbox, type FieldProps } from './controls';

type PatchMode = 'changes' | 'commits';
const PATCH_MODES: { value: PatchMode; label: string; detail: string }[] = [
  {
    value: 'changes',
    label: 'Apply the changes',
    detail: 'Change the files (working tree and index); you commit when ready.',
  },
  {
    value: 'commits',
    label: 'Recreate the commits',
    detail: 'Commit each patch in the file on the current branch, with its message and author (git am).',
  },
];

type StashScope = 'all' | 'staged';
const STASH_SCOPES: { value: StashScope; label: string; detail: string }[] = [
  {
    value: 'all',
    label: 'All changes',
    detail: 'Staged and unstaged changes; the working tree goes back to HEAD.',
  },
  { value: 'staged', label: 'Staged only', detail: 'Only what is staged; everything else stays as it is.' },
];

const CLEAN_SCOPES: { value: CleanScope; label: string; detail: string }[] = [
  {
    value: 'untracked',
    label: 'Untracked files',
    detail: 'The files and folders git does not track. What an ignore rule covers stays.',
  },
  {
    value: 'all',
    label: 'Ignored files too',
    detail:
      'Everything git does not track, ignored files included: build output, dependencies, local settings.',
  },
  {
    value: 'ignored',
    label: 'Only ignored files',
    detail: 'Only what an ignore rule covers; untracked files stay.',
  },
];

export function StashPushFields({ operation }: FieldProps<'stashPush'>) {
  return (
    <>
      <TextField
        label="Message"
        value={operation.message ?? ''}
        placeholder="Optional — what you were working on"
        autoFocus
        onChange={(message) => editSheet({ ...operation, message })}
      />
      {operation.paths?.length ? null : (
        <ChoiceList
          label="What"
          value={operation.stagedOnly ? 'staged' : 'all'}
          options={STASH_SCOPES}
          onChange={(scope) =>
            editSheet(
              scope === 'staged'
                ? { ...operation, stagedOnly: true, includeUntracked: false, keepIndex: false }
                : { ...operation, stagedOnly: false },
            )
          }
        />
      )}
      {operation.stagedOnly ? null : (
        <>
          <Checkbox
            label="Include untracked files"
            checked={!!operation.includeUntracked}
            onChange={(includeUntracked) => editSheet({ ...operation, includeUntracked })}
          />
          <Checkbox
            label="Keep the staged changes in place (they are stashed too)"
            checked={!!operation.keepIndex}
            onChange={(keepIndex) => editSheet({ ...operation, keepIndex })}
          />
        </>
      )}
    </>
  );
}

export function ApplyPatchFields({ operation }: FieldProps<'applyPatch'>) {
  return (
    <ChoiceList
      label="How"
      value={operation.commit ? 'commits' : 'changes'}
      options={PATCH_MODES}
      onChange={(mode) => editSheet({ ...operation, commit: mode === 'commits' })}
    />
  );
}

export function StopTrackingFields({ operation }: FieldProps<'stopTracking'>) {
  return (
    <Checkbox
      label={`Also ignore ${operation.paths.length === 1 ? 'it' : 'them'}, in .gitignore`}
      checked={!!operation.ignore}
      onChange={(ignore) => editSheet({ ...operation, ignore })}
    />
  );
}

export function CleanFields({ operation }: FieldProps<'clean'>) {
  return (
    <ChoiceList
      label="Delete"
      value={operation.what ?? 'untracked'}
      options={CLEAN_SCOPES}
      onChange={(what) => editSheet({ ...operation, what })}
    />
  );
}
