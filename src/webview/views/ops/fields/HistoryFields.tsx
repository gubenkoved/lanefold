import {
  type MergeStrategy,
  type Operation,
  type OperationPlan,
  type ResetMode,
} from '../../../../shared/operations';
import { editSheet } from '../../../state/operations';
import { CheckOption, MergeMore, StopBeforeCommitting, UnrelatedHistories } from '../CommitOptions';
import { useViewport } from '../../../components/useViewport';
import { TextField, Choice, ChoiceList, Checkbox, type FieldProps } from './controls';
import { RESET_MODES } from '../resetModes';
import { carryCheckout } from '../sheetReview';

const MERGE_STRATEGIES: { value: MergeStrategy; label: string; detail: string }[] = [
  { value: 'auto', label: 'Default', detail: 'Use Git’s merge settings for the current branch.' },
  {
    value: 'no-ff',
    label: 'Merge commit',
    detail: 'Always record a merge commit, keeping the branch visible in history.',
  },
  {
    value: 'ff-only',
    label: 'Fast-forward',
    detail: 'Only move the branch forward; stop if the histories diverged.',
  },
  {
    value: 'squash',
    label: 'Squash',
    detail: 'Combine incoming changes without recording a merge.',
  },
];

/** Uncommitted changes in the way, offered to be set aside and brought back after (`what` does). */
function CarryOver({
  operation,
  plan,
  what,
}: {
  operation: Extract<Operation, { kind: 'checkout' | 'revert' | 'cherryPick' }>;
  plan: OperationPlan | undefined;
  what: string;
}) {
  // Only when uncommitted changes are in the way (or were asked to be carried).
  return plan?.carryOver || operation.carry ? (
    <Checkbox
      label={
        carryCheckout(plan)
          ? 'Carry my changes over'
          : `Carry my uncommitted changes over (stash them, ${what}, then restore them)`
      }
      checked={!!operation.carry}
      wayOn={!!plan?.blocked && !operation.carry}
      onChange={(carry) => editSheet({ ...operation, carry })}
    />
  ) : null;
}

export function CheckoutFields({ operation, plan }: FieldProps<'checkout'>) {
  return <CarryOver operation={operation} plan={plan} what="switch" />;
}

export function MergeFields({ operation, plan, errors }: FieldProps<'merge'>) {
  const preview = plan?.merge;
  const fastForwardOnly = operation.strategy === 'ff-only';
  return (
    <>
      <Choice
        label="How"
        value={operation.strategy}
        options={MERGE_STRATEGIES}
        onChange={(strategy) => {
          // A fast-forward makes no commit to stop before, and merges no lines.
          const { noCommit: _noCommit, prefer: _prefer, ...rest } = operation;
          editSheet(strategy === 'ff-only' ? { ...rest, strategy } : { ...operation, strategy });
        }}
      />
      {operation.strategy === 'squash' ? (
        <CheckOption
          label="Stop before committing"
          checked={!!operation.noCommit}
          hint="Leave the combined changes staged for review instead of creating a commit."
          onChange={(noCommit) => editSheet({ ...operation, noCommit })}
        />
      ) : null}
      {/* A squash that stops before committing has no commit to give a message. */}
      {fastForwardOnly || (operation.strategy === 'squash' && operation.noCommit) ? null : (
        <TextField
          label={operation.strategy === 'squash' ? 'Commit message' : 'Merge message'}
          value={operation.message ?? ''}
          placeholder="Optional — leave empty for git’s default message"
          onChange={(message) => editSheet({ ...operation, message })}
        />
      )}
      {/* Only for two histories with no commit in common. */}
      {preview?.unrelated && !fastForwardOnly ? (
        <UnrelatedHistories operation={operation} error={errors.allowUnrelated} />
      ) : null}
      {preview ? <MergeMore operation={operation} preview={preview} /> : null}
    </>
  );
}

export function CherryPickFields({ operation, plan }: FieldProps<'cherryPick'>) {
  return (
    <>
      <CheckOption
        label="Add “(cherry picked from commit …)” to the messages"
        checked={!!operation.recordOrigin}
        // It goes into the messages of the commits made.
        reason={operation.noCommit ? 'Not without committing: there is no message to add it to.' : undefined}
        onChange={(recordOrigin) => editSheet({ ...operation, recordOrigin })}
      />
      <StopBeforeCommitting operation={operation} />
      <CarryOver operation={operation} plan={plan} what="cherry-pick" />
    </>
  );
}

export function ResetFields({ operation }: FieldProps<'reset'>) {
  // In a small panel the list would push what the mode risks out of view: one row of buttons there.
  const roomy = useViewport('(min-width: 600px) and (min-height: 440px)');
  const change = (mode: ResetMode) => {
    if (mode !== operation.mode) editSheet({ ...operation, mode });
  };
  return roomy ? (
    <ChoiceList label="Mode" value={operation.mode} options={RESET_MODES} onChange={change} />
  ) : (
    <Choice
      label="Mode"
      value={operation.mode}
      options={RESET_MODES.map((mode) => ({ ...mode, title: mode.detail }))}
      onChange={change}
    />
  );
}

export function RevertFields({ operation, plan }: FieldProps<'revert'>) {
  return (
    <>
      <StopBeforeCommitting operation={operation} />
      <CarryOver operation={operation} plan={plan} what="revert" />
    </>
  );
}
