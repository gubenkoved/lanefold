import { useId, useState } from 'react';
import type { MergePreference, MergePreview, Operation } from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import { Segmented } from '../../components/Segmented';
import { editSheet } from '../../state/operations';
import styles from './CommitOptions.module.css';
import sheet from './OperationSheet.module.css';

type MergeOperation = Extract<Operation, { kind: 'merge' }>;
type PickOperation = Extract<Operation, { kind: 'cherryPick' | 'revert' }>;

/**
 * A checkbox with what it means underneath. Switched off, it says why instead (`reason`): an
 * option that cannot be combined with another stays in sight.
 */
export function CheckOption({
  label,
  checked,
  onChange,
  hint,
  reason,
  error,
}: {
  label: string;
  checked: boolean;
  onChange: (value: boolean) => void;
  hint?: string;
  /** Why it cannot be chosen now: the checkbox is off, and says so. */
  reason?: string;
  /** What the plan says it stops on while this is not chosen (the message’s element, and its text). */
  error?: { readonly id: string; readonly text: string };
}) {
  const id = useId();
  const note = reason ?? hint;
  return (
    <div className={styles.option}>
      {error ? (
        <span id={error.id} className={sheet.fieldError}>
          <Icon name="error" />
          <span>{error.text}</span>
        </span>
      ) : null}
      <label className={sheet.checkbox} data-disabled={reason ? true : undefined}>
        <input
          type="checkbox"
          checked={checked && !reason}
          disabled={!!reason}
          aria-invalid={error ? true : undefined}
          aria-describedby={[error?.id, note ? id : undefined].filter(Boolean).join(' ') || undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>{label}</span>
      </label>
      {note ? (
        <span className={[sheet.hint, styles.note].join(' ')} id={id}>
          {note}
        </span>
      ) : null}
    </div>
  );
}

const commits = (count: number) => (count === 1 ? 'the commit' : `the ${count} commits`);

/**
 * “Stop before committing” for a cherry-pick or revert: the changes of all the commits are left
 * staged. What needs a commit goes with it: the note in the messages, and changes carried over.
 */
export function StopBeforeCommitting({ operation }: { operation: PickOperation }) {
  const count = operation.commits.length;
  return (
    <CheckOption
      label="Stop before committing"
      checked={!!operation.noCommit}
      hint={
        operation.kind === 'revert'
          ? `What undoes ${commits(count)} is left staged, to look over or adjust and commit yourself.`
          : `The changes of ${commits(count)} are left staged, to look over or adjust and commit yourself.`
      }
      onChange={(noCommit) => {
        if (!noCommit) {
          const { noCommit: _noCommit, ...rest } = operation;
          editSheet(rest);
        } else if (operation.kind === 'cherryPick') {
          const { recordOrigin: _recordOrigin, carry: _carry, ...rest } = operation;
          editSheet({ ...rest, noCommit });
        } else {
          const { carry: _carry, ...rest } = operation;
          editSheet({ ...rest, noCommit });
        }
      }}
    />
  );
}

/** A side's lines, as a choice names them: “main’s lines”, “the lines of “Fix the parser””. */
const linesOf = (side: string) => (side.startsWith('“') ? `the lines of ${side}` : `${side}’s lines`);
/** Whose they are, in a sentence: “main’s”, “those of “Fix the parser””. */
const thoseOf = (side: string) => (side.startsWith('“') ? `those of ${side}` : `${side}’s`);

/**
 * The rarer choices of a merge, folded away until one is made: stopping before the commit, and
 * whose lines to keep where both sides changed the same ones. A fast-forward has neither.
 */
export function MergeMore({ operation, preview }: { operation: MergeOperation; preview: MergePreview }) {
  const id = useId();
  const chosen = !!operation.noCommit || operation.prefer !== undefined;
  const [open, setOpen] = useState(chosen);
  const { branch, source } = preview;
  const squash = operation.strategy === 'squash';
  // An option left as git does it is not part of the operation at all.
  const set = (change: Partial<MergeOperation>, drop: 'noCommit' | 'prefer') => {
    const { [drop]: _dropped, ...rest } = operation;
    editSheet({ ...rest, ...change });
  };
  const options: { value: MergePreference | 'ask'; label: string; detail: string }[] = [
    { value: 'ask', label: 'Stop to resolve it', detail: 'Git stops on a conflict, as usual.' },
    {
      value: 'current',
      label: `Keep ${linesOf(branch)}`,
      detail: `Where ${branch} and ${source} changed the same lines, ${thoseOf(branch)} are kept and ${thoseOf(source)} dropped, without stopping (-X ours).`,
    },
    {
      value: 'incoming',
      label: `Keep ${linesOf(source)}`,
      detail: `Where ${branch} and ${source} changed the same lines, ${thoseOf(source)} are kept and ${thoseOf(branch)} dropped, without stopping (-X theirs).`,
    },
  ];
  const prefer = operation.prefer ?? 'ask';
  // Nothing of it applies to a fast-forward; opened, it stays open for the other ways to merge.
  if (operation.strategy === 'ff-only') return null;
  return (
    <>
      <button type="button" className={sheet.more} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        More options
      </button>
      {open ? (
        <>
          <CheckOption
            label="Stop before committing"
            checked={!!operation.noCommit}
            hint={
              squash
                ? 'The combined changes are left staged, to look over or adjust and commit yourself.'
                : `The merge is left in progress with its result staged, to look over or adjust: conclude it from the banner or the commit box, or abort it.${
                    preview.fastForward && operation.strategy === 'auto'
                      ? ` A merge commit is prepared, though ${branch} could just move forward: that would leave nothing to stop before.`
                      : ''
                  }`
            }
            onChange={(noCommit) => set(noCommit ? { noCommit } : {}, 'noCommit')}
          />
          {/* Only where lines are merged: a branch that just moves forward has no conflicts. */}
          {preview.fastForward ? null : (
            <div className={sheet.field}>
              <span className={sheet.fieldLabel} id={`${id}-label`}>
                On a conflict
              </span>
              <Segmented
                label="On a conflict"
                labelledBy={`${id}-label`}
                describedBy={`${id}-hint`}
                value={prefer}
                options={options}
                onChange={(next) => set(next === 'ask' ? {} : { prefer: next }, 'prefer')}
                size="large"
                className={sheet.segmented}
              />
              <span className={sheet.hint} id={`${id}-hint`}>
                {options.find((option) => option.value === prefer)?.detail}
              </span>
            </div>
          )}
        </>
      ) : null}
    </>
  );
}

/**
 * Two histories with no commit in common: git refuses to merge them unless told to. Shown only
 * then: why the merge cannot run (`error`, what the plan says), with the way on.
 */
export function UnrelatedHistories({
  operation,
  error,
}: {
  operation: MergeOperation;
  error?: { readonly id: string; readonly text: string };
}) {
  return (
    <CheckOption
      label="Merge anyway"
      checked={!!operation.allowUnrelated}
      error={error}
      hint="The files of both histories end up side by side, and a file both have conflicts (--allow-unrelated-histories)."
      onChange={(allowUnrelated) => {
        const { allowUnrelated: _allowUnrelated, ...rest } = operation;
        editSheet(allowUnrelated ? { ...rest, allowUnrelated } : rest);
      }}
    />
  );
}
