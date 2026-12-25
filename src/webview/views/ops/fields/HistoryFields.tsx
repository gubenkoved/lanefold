import { useRef } from 'react';
import {
  type MergePreview,
  type MergeStrategy,
  type Operation,
  type OperationPlan,
  type ResetMode,
} from '../../../../shared/operations';
import { useViewport } from '../../../components/useViewport';
import { editSheet } from '../../../state/operations';
import { CheckOption, MergeMore, StopBeforeCommitting, UnrelatedHistories } from '../CommitOptions';
import { TextField, ChoiceList, ChoiceRow, Checkbox, type FieldProps } from './controls';
import { RESET_MODES } from '../resetModes';

type MergeOperation = Extract<Operation, { kind: 'merge' }>;
type MergeWay = Exclude<MergeStrategy, 'auto'> | 'unknown';

/** Ways without More options: a fast-forward has nothing to stop before, and no lines to merge. */
const plain = (way: MergeWay | undefined) => !way || way === 'ff-only' || way === 'unknown';

/**
 * The ways to merge, each with what it does to these two branches. Where nobody can tell what git
 * does by itself, that is a way of its own ('unknown'), and the one chosen in advance.
 */
function mergeWays({ branch, source, fastForward, own, setting, noSquash }: MergePreview) {
  const ways: { value: MergeWay; label: string; detail: string; disabled?: boolean }[] = [
    {
      value: 'no-ff',
      label: 'Merge commit',
      detail: `Records the merge, so ${source} stays visible in history.`,
    },
    fastForward
      ? {
          value: 'ff-only',
          label: 'Fast-forward',
          detail: `Moves ${branch} forward to ${source}. No new commit.`,
        }
      : {
          value: 'ff-only',
          label: 'Fast-forward',
          detail: `Not possible: ${branch} has commits of its own.`,
          disabled: true,
        },
    noSquash
      ? {
          value: 'squash',
          label: 'Squash',
          detail: `Not possible: ${setting} ${own === 'none' ? 'allows only fast-forwards' : 'asks for a merge commit'}.`,
          disabled: true,
        }
      : {
          value: 'squash',
          label: 'Squash',
          detail: 'One new commit with all the changes. No merge is recorded.',
        },
  ];
  return own === 'unknown'
    ? [
        {
          value: 'unknown' as const,
          label: 'Git decides',
          detail: setting
            ? `By ${setting}, which Lanefold cannot read.`
            : 'It may record a merge commit, or only move forward.',
        },
        ...ways,
      ]
    : ways;
}

/** Uncommitted changes in the way, offered to be set aside and brought back after (`what` does). */
function CarryOver({
  operation,
  plan,
  what,
}: {
  operation: Extract<Operation, { kind: 'revert' | 'cherryPick' }>;
  plan: OperationPlan | undefined;
  what: string;
}) {
  // Only when uncommitted changes are in the way (or were asked to be carried).
  return plan?.carryOver || operation.carry ? (
    <Checkbox
      label={`Carry my uncommitted changes over (stash them, ${what}, then restore them)`}
      checked={!!operation.carry}
      wayOn={!!plan?.blocked && !operation.carry}
      onChange={(carry) => editSheet({ ...operation, carry })}
    />
  ) : null;
}

export function MergeFields({ operation, plan, errors }: FieldProps<'merge'>) {
  /** The options a fast-forward has no use for, for when another way is chosen again. */
  const aside = useRef<Pick<MergeOperation, 'noCommit' | 'prefer'>>({});
  const preview = plan?.merge;
  if (!preview) return null;
  // Left to git, it is the way git takes by itself: none, where its settings refuse the merge.
  // (To stop before committing, git makes a merge commit in any case.)
  const own = preview.own === 'none' ? undefined : preview.own;
  const way =
    operation.strategy !== 'auto' ? operation.strategy : operation.noCommit ? ('no-ff' as const) : own;
  const change = (next: MergeWay) => {
    const { noCommit, prefer, ...rest } = plain(way) ? { ...aside.current, ...operation } : operation;
    const options = { ...(noCommit ? { noCommit } : {}), ...(prefer ? { prefer } : {}) };
    if (plain(next)) aside.current = options;
    const strategy = next === own || next === 'unknown' ? 'auto' : next;
    editSheet({ ...rest, ...(plain(next) ? {} : options), strategy });
  };
  return (
    <>
      <ChoiceList
        label="How"
        value={way}
        options={mergeWays(preview)}
        onChange={change}
        // Not chosen here: the setting that chose it is named (choosing here overrides it).
        note={
          operation.strategy === 'auto' && preview.setting && way && way === own && way !== 'unknown' ? (
            <>
              As git is set to: <code>{preview.setting}</code>
            </>
          ) : undefined
        }
      />
      {way === 'squash' ? (
        <CheckOption
          label="Stop before committing"
          checked={!!operation.noCommit}
          hint="Leave the combined changes staged for review instead of creating a commit."
          onChange={(noCommit) => editSheet({ ...operation, noCommit })}
        />
      ) : null}
      {/* A fast-forward makes no commit to give a message, nor does a squash that stops before it. */}
      {!way || way === 'ff-only' || (way === 'squash' && operation.noCommit) ? null : (
        <TextField
          label={way === 'squash' ? 'Commit message' : 'Merge message'}
          value={operation.message ?? ''}
          placeholder="Optional — leave empty for git’s default message"
          onChange={(message) => editSheet({ ...operation, message })}
        />
      )}
      {/* Only for two histories with no commit in common. */}
      {preview.unrelated && way && way !== 'ff-only' ? (
        <UnrelatedHistories operation={operation} error={errors.allowUnrelated} />
      ) : null}
      <MergeMore operation={operation} preview={preview} plain={plain(way)} />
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
  const change = (mode: ResetMode) => {
    if (mode !== operation.mode) editSheet({ ...operation, mode });
  };
  // In a small panel the mode's risks have to stay in view below it.
  const roomy = useViewport('(min-width: 600px) and (min-height: 440px)');
  const Modes = roomy ? ChoiceList<ResetMode> : ChoiceRow<ResetMode>;
  return <Modes label="Mode" value={operation.mode} options={RESET_MODES} onChange={change} />;
}

export function RevertFields({ operation, plan }: FieldProps<'revert'>) {
  return (
    <>
      <StopBeforeCommitting operation={operation} />
      <CarryOver operation={operation} plan={plan} what="revert" />
    </>
  );
}
