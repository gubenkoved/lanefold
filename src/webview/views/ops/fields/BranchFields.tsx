import type { Operation, YourChanges } from '../../../../shared/operations';
import { editSheet } from '../../../state/operations';
import { TextField, Checkbox, ChoiceList, type FieldProps } from './controls';

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** “a.ts, b.ts and c.ts”, or the first three “and 4 more”. */
function names(paths: readonly string[]): string {
  const some = paths.slice(0, 3).map(fileName);
  const last = paths.length > 3 ? `${paths.length - 3} more` : some.length > 1 ? some.pop() : undefined;
  return last ? `${some.join(', ')} and ${last}` : some.join();
}

/** What comes of taking the changes along: whether they fit, as far as git can tell before. */
function ifTaken({ total, conflicts, compare, stuck }: YourChanges): string {
  if (stuck.length > 0)
    return `Not possible: ${names(stuck)} ${stuck.length === 1 ? 'is' : 'are'} there too, and cannot be compared.`;
  const fit =
    conflicts === undefined
      ? 'This version of Git cannot tell beforehand whether they conflict.'
      : conflicts.length > 0
        ? total === 1
          ? `It will conflict: ${names(conflicts)}.`
          : `${conflicts.length} of the ${total.toLocaleString()} will conflict: ${names(conflicts)}.`
        : compare.length > 0
          ? ''
          : total === 1
            ? 'It fits: no conflict.'
            : 'They fit: no conflicts.';
  const both =
    compare.length > 0
      ? `${names(compare)} ${compare.length === 1 ? 'is' : 'are'} there too: your ${compare.length === 1 ? 'copy goes' : 'copies go'} in a stash, to compare after switching.`
      : '';
  return [fit, both].filter(Boolean).join(' ');
}

/** Uncommitted changes in the way of a switch: taken along, or left where they are. */
function ChangesInTheWay({
  operation,
  yours,
}: {
  operation: Extract<Operation, { kind: 'checkout' | 'createBranch' }>;
  yours: YourChanges | undefined;
}) {
  if (!yours) return null;
  const them = yours.total === 1 ? 'it' : 'them';
  // While the plan for another way is coming, that way shows.
  const way = operation.leave ? 'leave' : operation.carry ? 'take' : yours.way;
  const change = (next: 'take' | 'leave') => {
    if (next !== way)
      editSheet({ ...operation, carry: next === 'take' || undefined, leave: next === 'leave' || undefined });
  };
  return (
    <ChoiceList
      label={`Your changes (${yours.total === 1 ? '1 file' : `${yours.total.toLocaleString()} files`})`}
      value={way}
      options={[
        { value: 'take', label: `Take ${them} with me`, detail: ifTaken(yours) },
        {
          value: 'leave',
          label: `Leave ${them} ${yours.onBranch ? 'on' : 'at'} ${yours.from}`,
          detail: `Kept in a stash.${yours.onBranch ? ` When you come back, Lanefold offers ${them} again.` : ''}`,
        },
      ]}
      onChange={change}
    />
  );
}

export function CheckoutFields({ operation, plan }: FieldProps<'checkout'>) {
  return <ChangesInTheWay operation={operation} yours={plan?.yourChanges} />;
}

export function CreateBranchFields({ operation, plan, errors }: FieldProps<'createBranch' | 'stashBranch'>) {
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
        <>
          <Checkbox
            label="Switch to the new branch"
            checked={!!operation.checkout}
            onChange={(checkout) => editSheet({ ...operation, checkout })}
          />
          <ChangesInTheWay operation={operation} yours={operation.checkout ? plan?.yourChanges : undefined} />
        </>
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
