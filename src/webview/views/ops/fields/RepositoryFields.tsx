import { editSheet } from '../../../state/operations';
import { useExecHistory } from '../../../state/rebaseMemory';
import { TextField, Checkbox, type FieldProps } from './controls';

/** How a command decides a bisect, said under the field it is typed in. */
const BISECT_COMMAND =
  'Run in the repository’s folder on each commit git checks out (git bisect run). How it exits marks the commit: 0 good, 125 skipped (it cannot be tested), anything else up to 127 bad.';

export function SetIdentityFields({ operation, errors }: FieldProps<'setIdentity'>) {
  return (
    <>
      <TextField
        label="Name"
        value={operation.name}
        placeholder="Ada Lovelace"
        autoFocus
        error={errors.name}
        onChange={(name) => editSheet({ ...operation, name })}
      />
      <TextField
        label="Email"
        value={operation.email}
        placeholder="ada@example.com"
        error={errors.email}
        onChange={(email) => editSheet({ ...operation, email })}
      />
      <Checkbox
        label="Use them in every repository on this computer"
        checked={operation.global}
        onChange={(global) => editSheet({ ...operation, global })}
      />
    </>
  );
}

export function BisectStartFields({ operation, errors, repoId }: FieldProps<'bisectStart'>) {
  const commands = useExecHistory(repoId);
  return (
    <>
      <TextField
        label="Has the problem (bad)"
        value={operation.bad}
        placeholder="A commit, branch or tag"
        error={errors.bad}
        onChange={(bad) => editSheet({ ...operation, bad: bad.trim() })}
      />
      <TextField
        label="Does not have it (good)"
        value={operation.good.join(' ')}
        placeholder="An older commit, branch or tag (several: separate with spaces)"
        autoFocus={operation.good.length === 0}
        error={errors.good}
        onChange={(good) => editSheet({ ...operation, good: good.split(/\s+/).filter(Boolean) })}
      />
      {/* Never filled in unasked: a command runs only when one is typed here. */}
      <TextField
        label="Command to decide with"
        value={operation.run ?? ''}
        placeholder="Optional — npm test"
        hint={`Leave it empty to mark the commits yourself. ${BISECT_COMMAND}`}
        error={errors.run}
        suggestions={commands}
        onChange={(run) => {
          const { run: _run, ...rest } = operation;
          editSheet(run ? { ...rest, run } : rest);
        }}
      />
    </>
  );
}

export function BisectRunFields({ operation, errors, repoId }: FieldProps<'bisectRun'>) {
  const commands = useExecHistory(repoId);
  return (
    <TextField
      label="Command"
      value={operation.command}
      placeholder="npm test"
      autoFocus
      hint={BISECT_COMMAND}
      error={errors.command}
      suggestions={commands}
      onChange={(command) => editSheet({ ...operation, command })}
    />
  );
}
