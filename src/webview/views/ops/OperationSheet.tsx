import { AnimatePresence, motion } from 'motion/react';
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type {
  CleanScope,
  MergeStrategy,
  Operation,
  OperationPlan,
  PlanNotice,
  PullMode,
  StagingChange,
} from '../../../shared/operations';
import { displayRev } from '../../../shared/oid';
import type { RebaseTargetList } from '../../../shared/protocol';
import { formatCommand } from '../../../shared/shell';
import { CommandLine } from '../../components/CommandLine';
import { Icon } from '../../components/Icon';
import { Segmented } from '../../components/Segmented';
import { errorText } from '../../bridge/errorText';
import { openPicker, type PickerItem } from '../../components/Picker';
import { toast } from '../../components/Toast';
import { closeSheet, confirmSheet, editSheet, runOperation, useOperations } from '../../state/operations';
import { forgetRebases, useExecHistory, useRememberedOptions } from '../../state/rebaseMemory';
import { hostRpc } from '../../state/store';
import { copyText } from '../../state/queries';
import { addRemote } from '../../state/remotes';
import { rebaseInteractively } from '../../state/rewrite';
import { folderFromUrl, openLinkedRepository } from '../log/submodules';
import { CleanList } from './CleanList';
import { CheckOption, MergeMore, StopBeforeCommitting, UnrelatedHistories } from './CommitOptions';
import styles from './OperationSheet.module.css';
import { inlinePath, pathLabel } from '../../components/PathText';
import { RebaseStartField } from './RebaseStart';
import { ResetReview, resetAction } from './ResetReview';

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

const PULL_MODES: { value: PullMode; label: string; detail: string }[] = [
  {
    value: 'rebase',
    label: 'Rebase',
    detail: 'Replay your local commits on top of the incoming ones: a straight history, no merge commit.',
  },
  {
    value: 'merge',
    label: 'Merge',
    detail: 'Join both lines of work with a merge commit; your commits keep their hashes.',
  },
  {
    value: 'ff-only',
    label: 'Fast-forward only',
    detail: 'Only move forward to the incoming commits; stop if your branch has its own.',
  },
];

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
/** How a command decides a bisect, said under the field it is typed in. */
const BISECT_COMMAND =
  'Run in the repository’s folder on each commit git checks out (git bisect run). How it exits marks the commit: 0 good, 125 skipped (it cannot be tested), anything else up to 127 bad.';

/** What a plan says about a field: why its value will not do (or, on an untouched form, what it needs). */
interface FieldError {
  /** The message’s element (the field is described by it). */
  readonly id: string;
  readonly text: string;
  /** Only what is missing, on a form not filled in yet: a hint, not an error. */
  readonly soft: boolean;
}

type FieldErrors = Readonly<Record<string, FieldError>>;

/** The text fields a form shows, by the names plan notices use for them. */
function fieldNames(operation: Operation): readonly string[] {
  switch (operation.kind) {
    case 'removeWorktree':
    case 'createBranch':
    case 'createTag':
    case 'stashBranch':
      return ['name'];
    case 'setIdentity':
      return ['name', 'email'];
    case 'renameBranch':
    case 'renameRemote':
      return ['to'];
    case 'addWorktree':
      return operation.newBranch !== undefined ? ['path', 'newBranch'] : ['path'];
    case 'addSubmodule':
      return ['url', 'path', 'branch'];
    case 'bisectStart':
      return ['bad', 'good', 'run'];
    case 'bisectRun':
      return ['command'];
    case 'merge':
      return ['allowUnrelated'];
    case 'addRemote':
      return ['name', 'url'];
    case 'setRemoteUrl':
      return ['url'];
    case 'rebase':
      return operation.exec !== undefined ? ['exec'] : [];
    case 'push':
      return operation.to !== undefined ? ['to'] : [];
    default:
      return [];
  }
}

/** One of a few choices (a radio group: arrow keys move the choice), with what it means below. */
function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  note,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; detail: string }[];
  onChange: (value: T) => void;
  /** What chose the value, when nobody did here (“As git is set to: …”). */
  note?: ReactNode;
}) {
  const id = useId();
  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel} id={`${id}-label`}>
        {label}
      </span>
      <Segmented
        label={label}
        labelledBy={`${id}-label`}
        describedBy={`${id}-hint`}
        value={value}
        options={options}
        onChange={onChange}
        size="large"
        className={styles.segmented}
      />
      <span className={styles.hint} id={`${id}-hint`}>
        {options.find((o) => o.value === value)?.detail}
      </span>
      {note ? <span className={styles.hint}>{note}</span> : null}
    </div>
  );
}

function TextField({
  label,
  value,
  placeholder,
  onChange,
  multiline,
  autoFocus,
  hint,
  error,
  suggestions,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  autoFocus?: boolean;
  hint?: string;
  error?: FieldError;
  /** Earlier values, offered as the field is typed in. */
  suggestions?: readonly string[];
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const describedBy = [error?.id, hintId].filter(Boolean).join(' ') || undefined;
  // Missing input on a form not filled in yet is no error (yet).
  const invalid = error && !error.soft ? true : undefined;
  return (
    <div className={styles.field}>
      <label className={styles.fieldLabel} htmlFor={id}>
        {label}
      </label>
      {multiline ? (
        <textarea
          id={id}
          className={styles.input}
          rows={3}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          spellCheck
        />
      ) : (
        <input
          id={id}
          className={styles.input}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          spellCheck={false}
          autoFocus={autoFocus}
          list={suggestions?.length ? `${id}-list` : undefined}
          data-submit
        />
      )}
      {suggestions?.length ? (
        <datalist id={`${id}-list`}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      ) : null}
      {error ? (
        <span id={error.id} className={styles.fieldError} data-soft={error.soft || undefined}>
          <Icon name={error.soft ? 'info' : 'error'} />
          <span>{error.text}</span>
        </span>
      ) : null}
      {hint ? (
        <span className={styles.hint} id={hintId}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

function Checkbox({
  disabled,
  label,
  checked,
  onChange,
}: {
  label: string;
  disabled?: boolean;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className={styles.checkbox}>
      <input
        type="checkbox"
        disabled={disabled}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

const stagingLabels = { added: 'Newly staged', updated: 'Updated', unstaged: 'No longer staged' };

function StagingNotice({ changes }: { changes: readonly StagingChange[] }) {
  return (
    <div className={styles.notice} data-level="warning" role="alert">
      <Icon name="warning" />
      <div className={styles.staging}>
        <strong>Staging changed. Nothing was committed.</strong>
        {changes.map(({ kind, path }, i) => (
          <div key={i}>
            <span>{stagingLabels[kind]}</span>
            <bdi>{inlinePath(path)}</bdi>
          </div>
        ))}
      </div>
    </div>
  );
}

function carryCheckout(plan: OperationPlan | undefined) {
  return plan?.operation.kind === 'checkout' && !!plan.carryOver;
}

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
      onChange={(carry) => editSheet({ ...operation, carry })}
    />
  ) : null;
}

type RebaseOperation = Extract<Operation, { kind: 'rebase' }>;

/**
 * What the branch is rebased onto, to change in place: the branches something speaks for first
 * (where it was rebased onto last time, its upstream, its base), then the others; any revision
 * can be typed. Where it starts is worked out again for the new target.
 */
function RebaseTarget({ operation }: { operation: RebaseOperation }) {
  const repoId = useOperations((state) => state.sheet?.repoId);
  const pick = async (anchor: HTMLElement) => {
    if (!repoId) return;
    let targets: RebaseTargetList;
    try {
      targets = await hostRpc().call('rebase.targets', { repoId });
    } catch (error) {
      toast('Could not list the branches', { kind: 'error', detail: errorText(error) });
      return;
    }
    const group = (names: readonly string[], label: string, icon: string): PickerItem[] =>
      names.map((name) => ({ value: name, label: displayRev(name), icon, group: label }));
    openPicker(anchor, {
      title: 'Rebase onto',
      placeholder: 'A branch, or any revision (a tag, a commit hash)',
      items: [
        ...targets.suggested.map(({ name, reason }) => ({
          value: name,
          label: displayRev(name),
          description: reason,
          icon: 'target',
          group: 'Suggested',
        })),
        ...group(targets.recent, 'Recent', 'git-branch'),
        ...group(targets.branches, 'Branches', 'git-branch'),
        ...group(targets.remotes, 'Remote branches', 'cloud'),
      ],
      custom: (text) => {
        const rev = text.trim();
        return rev && !rev.startsWith('-')
          ? { value: rev, label: rev, description: 'this revision' }
          : undefined;
      },
      onPick: ([onto]) => {
        if (!onto || onto === operation.onto) return;
        const { start: _start, ...rest } = operation;
        editSheet({ ...rest, onto });
      },
    });
  };
  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel}>Onto</span>
      <button
        type="button"
        className={styles.target}
        title="Rebase onto another branch or revision"
        onClick={(event) => void pick(event.currentTarget)}
      >
        <Icon name="target" />
        <span>{displayRev(operation.onto)}</span>
        <Icon name="chevron-down" />
      </button>
    </div>
  );
}

const REMEMBERED: Record<string, string> = {
  updateRefs: 'moving other branches along',
  merges: 'what becomes of merge commits',
  dates: 'how the commits are dated',
  signoff: 'signing off',
};

/**
 * Says which options this rebase starts with because they were chosen last time, with the way
 * to forget them: nothing is as it is for a reason that cannot be seen.
 */
function RebaseRemembered({ operation }: { operation: RebaseOperation }) {
  const repoId = useOperations((state) => state.sheet?.repoId);
  const remembered = useRememberedOptions(repoId);
  if (!repoId || remembered.length === 0) return null;
  return (
    <span className={styles.hint}>
      As last time: {remembered.map((option) => REMEMBERED[option]).join(', ')}.{' '}
      <button
        type="button"
        className={styles.link}
        title="Forget what is remembered of this repository’s rebases: options, targets and commands"
        onClick={() => {
          // The rebase without them: as git is set to, as if nothing had been remembered.
          const names: readonly string[] = remembered;
          const rest = Object.fromEntries(Object.entries(operation).filter(([key]) => !names.includes(key)));
          forgetRebases(repoId);
          editSheet(rest as unknown as RebaseOperation);
        }}
      >
        Forget
      </button>
    </span>
  );
}

/**
 * The rarer choices of a rebase, folded away until one is made: whose lines to keep on a
 * conflict, how the commits are dated, and a sign-off.
 */
function RebaseMore({
  operation,
  branch,
}: {
  operation: Extract<Operation, { kind: 'rebase' }>;
  branch: string;
}) {
  const chosen = operation.prefer !== undefined || operation.dates !== undefined || !!operation.signoff;
  const [open, setOpen] = useState(chosen);
  const target = displayRev(operation.onto);
  // An option left as git does it is not part of the operation at all.
  const set = (change: Partial<typeof operation>, drop: 'prefer' | 'dates' | 'signoff') => {
    const { [drop]: _dropped, ...rest } = operation;
    editSheet({ ...rest, ...change });
  };
  return (
    <>
      <button type="button" className={styles.more} aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} />
        More options
      </button>
      {open ? (
        <>
          <Choice
            label="On a conflict"
            value={operation.prefer ?? 'ask'}
            options={[
              { value: 'ask', label: 'Stop to resolve it', detail: 'Git stops at each conflict, as usual.' },
              {
                value: 'target',
                label: `Keep ${target}’s lines`,
                detail: `Where a commit and ${target} changed the same lines, ${target}’s are kept and the commit’s dropped, without stopping (-X ours).`,
              },
              {
                value: 'branch',
                label: `Keep ${branch}’s lines`,
                detail: `Where a commit and ${target} changed the same lines, the commit’s are kept and ${target}’s dropped, without stopping (-X theirs).`,
              },
            ]}
            onChange={(prefer) => set(prefer === 'ask' ? {} : { prefer }, 'prefer')}
          />
          <Choice
            label="Dates"
            value={operation.dates ?? 'keep'}
            options={[
              {
                value: 'keep',
                label: 'Keep author dates',
                detail: 'Each commit keeps the date it was written; it is committed now, as in any rebase.',
              },
              {
                value: 'author',
                label: 'Committed when written',
                detail:
                  'Each commit’s commit date becomes its author date, as if it had not been rebased (--committer-date-is-author-date).',
              },
              {
                value: 'now',
                label: 'Written now',
                detail: 'Each commit’s author date becomes now (--reset-author-date).',
              },
            ]}
            onChange={(dates) => set(dates === 'keep' ? {} : { dates }, 'dates')}
          />
          <Checkbox
            label="Sign off each commit"
            checked={!!operation.signoff}
            onChange={(signoff) => set(signoff ? { signoff } : {}, 'signoff')}
          />
        </>
      ) : null}
    </>
  );
}

/** Fetch can address all remotes together. A push always names one. */
function RemoteField({
  operation,
  remotes,
  remote,
}: {
  operation: Extract<Operation, { kind: 'fetch' | 'push' }>;
  remotes?: readonly string[];
  remote?: string;
}) {
  if (!remotes || remotes.length < 2) return null;
  const fetch = operation.kind === 'fetch';
  return (
    <div className={styles.field}>
      <span className={styles.fieldLabel}>Remote</span>
      <button
        type="button"
        className={styles.target}
        title={fetch ? 'Fetch from another remote' : 'Push to another remote'}
        onClick={(event) =>
          openPicker(event.currentTarget, {
            title: fetch ? 'Fetch from' : 'Push to',
            placeholder: 'A remote',
            items: [
              ...(fetch ? [{ value: '', label: 'All remotes', icon: 'repo-fetch' }] : []),
              ...remotes.map((name) => ({ value: name, label: name, icon: 'cloud' })),
            ],
            onPick: ([picked]) => {
              if (picked === undefined || picked === remote) return;
              if (operation.kind === 'fetch') editSheet({ ...operation, remote: picked || undefined });
              else editSheet({ ...operation, remote: picked, force: false, noVerify: false });
            },
          })
        }
      >
        <Icon name="cloud" />
        <span>{remote ?? 'All remotes'}</span>
        <Icon name="chevron-down" />
      </button>
    </div>
  );
}

/** Where a push goes and whether the branch should track its new destination. */
function PushElsewhere({
  operation,
  preview,
  error,
}: {
  operation: Extract<Operation, { kind: 'push' }>;
  preview: OperationPlan['push'];
  error: FieldError | undefined;
}) {
  const remote = operation.remote ?? preview?.remote;
  return (
    <>
      <RemoteField operation={operation} remote={remote} remotes={preview?.remotes} />
      <TextField
        label={remote ? `Branch on ${remote}` : 'Branch on the remote'}
        value={operation.to ?? ''}
        placeholder="feature/my-change"
        autoFocus
        hint="A name the remote does not have creates the branch there; another branch’s name moves that branch."
        error={error}
        suggestions={preview?.branches}
        onChange={(to) =>
          editSheet({
            ...operation,
            force: false,
            noVerify: false,
            to: to.trim() === to ? to : to.replace(/\s/g, '-'),
          })
        }
      />
      <Checkbox
        label={`Make it the upstream of ${preview?.branch ?? operation.branch ?? 'the branch'} (pull and push go there from now on)`}
        checked={!!operation.setUpstream}
        onChange={(setUpstream) => editSheet({ ...operation, setUpstream })}
      />
    </>
  );
}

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

/** Inputs for operations that need them; every change re-plans. */
function Fields({
  operation,
  plan,
  errors,
}: {
  operation: Operation;
  plan: OperationPlan | undefined;
  errors: FieldErrors;
}) {
  // Commands run after each commit of earlier rebases here, for the command field to offer.
  const commands = useExecHistory(useOperations((state) => state.sheet?.repoId));
  switch (operation.kind) {
    case 'rebase': {
      const preview = plan?.rebase;
      // What it is rebased onto can always be changed, also when that is what stops it.
      if (!preview) return <RebaseTarget operation={operation} />;
      const { movable } = preview;
      const runs = operation.exec !== undefined;
      return (
        <>
          <RebaseTarget operation={operation} />
          {/* Something to choose from: more than one commit, or a start that leaves some out. */}
          {preview.total > 1 || preview.start ? (
            <RebaseStartField
              operation={operation}
              preview={preview}
              onChange={(start) => editSheet({ ...operation, start })}
            />
          ) : null}
          {/* Only where they change something: branches at these commits, merges among them. */}
          {movable.length > 0 ? (
            <Checkbox
              label={`Move ${movable.join(', ')} along with ${movable.length === 1 ? 'its commit' : 'their commits'}`}
              // As asked, at once; else what the plan says the rebase does.
              checked={operation.updateRefs ?? preview.options.updateRefs}
              onChange={(updateRefs) => editSheet({ ...operation, updateRefs })}
            />
          ) : null}
          {preview.merges > 0 ? (
            <Checkbox
              label={`Keep the ${preview.merges === 1 ? 'merge commit' : `${preview.merges} merge commits`}, instead of a straight line of commits`}
              checked={operation.merges ? operation.merges === 'keep' : preview.options.keepMerges}
              onChange={(keep) => editSheet({ ...operation, merges: keep ? 'keep' : 'flatten' })}
            />
          ) : null}
          {/* Never ticked unasked: a command runs only when it is asked for here. */}
          <Checkbox
            label="Run a command after each commit"
            checked={runs}
            onChange={(run) => {
              const { exec: _exec, ...rest } = operation;
              editSheet(run ? { ...rest, exec: '' } : rest);
            }}
          />
          {runs ? (
            <TextField
              label="Command"
              value={operation.exec ?? ''}
              placeholder="npm test"
              autoFocus
              hint="Run in the repository’s folder after each commit is replayed (git rebase --exec). The rebase stops where it fails."
              onChange={(exec) => editSheet({ ...operation, exec })}
              error={errors.exec}
              suggestions={commands}
            />
          ) : null}
          <RebaseMore operation={operation} branch={preview.branch} />
          <RebaseRemembered operation={operation} />
        </>
      );
    }
    case 'checkout':
      return <CarryOver operation={operation} plan={plan} what="switch" />;
    case 'deleteBranch':
      // Only for a branch with an upstream on a remote (or when it was asked for).
      return plan?.remoteBranch || operation.remote ? (
        <Checkbox
          label={`Also delete ${plan?.remoteBranch ?? 'its upstream'} from the remote (Undo cannot bring that back)`}
          checked={!!operation.remote}
          onChange={(remote) => editSheet({ ...operation, remote })}
        />
      ) : null;
    case 'createBranch':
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
          <Checkbox
            label="Switch to the new branch"
            checked={!!operation.checkout}
            onChange={(checkout) => editSheet({ ...operation, checkout })}
          />
        </>
      );
    case 'setIdentity':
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
    case 'createTag':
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
    case 'renameBranch':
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
    case 'merge': {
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
    case 'fetch':
      return (
        <>
          <RemoteField operation={operation} remote={operation.remote} remotes={plan?.fetchRemotes} />
          <Checkbox
            label="Prune stale remote branches (keep local branches)"
            checked={!!operation.prune}
            onChange={(prune) => editSheet({ ...operation, prune })}
          />
          <Checkbox
            label="Fetch all tags"
            checked={!!operation.tags}
            onChange={(tags) => editSheet({ ...operation, tags })}
          />
        </>
      );
    case 'pull': {
      // As asked; else what the plan made of git's settings (none before the first plan).
      const mode = operation.mode ?? plan?.pull?.mode;
      if (!mode) return null;
      return (
        <Choice
          label="How"
          value={mode}
          options={PULL_MODES}
          onChange={(mode) => editSheet({ ...operation, mode })}
          // Not chosen here: the setting that chose it is named (choosing here overrides it).
          note={
            !operation.mode && plan?.pull?.setting ? (
              <>
                As git is set to: <code>{plan.pull.setting}</code>
              </>
            ) : undefined
          }
        />
      );
    }
    case 'push':
      return (
        <>
          {operation.to !== undefined ? (
            <PushElsewhere operation={operation} preview={plan?.push} error={errors.to} />
          ) : null}
          <Checkbox
            label="Force push, with lease (only if the remote is still as last fetched)"
            checked={!!operation.force}
            onChange={(force) => editSheet({ ...operation, force })}
          />
          <Checkbox
            label="Also push annotated tags on these commits"
            checked={!!operation.tags}
            onChange={(tags) => editSheet({ ...operation, tags })}
          />
          <Checkbox
            label="Skip local pre-push hook for this push"
            checked={!!operation.noVerify}
            onChange={(noVerify) => editSheet({ ...operation, noVerify })}
          />
        </>
      );
    case 'stashPush':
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
            <Choice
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
    case 'stashBranch':
      return (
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
      );
    case 'applyPatch':
      return (
        <Choice
          label="How"
          value={operation.commit ? 'commits' : 'changes'}
          options={PATCH_MODES}
          onChange={(mode) => editSheet({ ...operation, commit: mode === 'commits' })}
        />
      );
    case 'stopTracking':
      return (
        <Checkbox
          label={`Also ignore ${operation.paths.length === 1 ? 'it' : 'them'}, in .gitignore`}
          checked={!!operation.ignore}
          onChange={(ignore) => editSheet({ ...operation, ignore })}
        />
      );
    case 'clean':
      return (
        <Choice
          label="Delete"
          value={operation.what ?? 'untracked'}
          options={CLEAN_SCOPES}
          onChange={(what) => editSheet({ ...operation, what })}
        />
      );
    case 'removeWorktree': {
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
              onChange={(force) => editSheet({ ...operation, force })}
            />
          ) : null}
        </>
      );
    }
    case 'addWorktree':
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
    case 'addSubmodule':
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
    case 'updateSubmodules':
      return (
        <Checkbox
          label={`Also update the submodules inside ${operation.paths?.length === 1 ? 'it' : 'them'}`}
          checked={!!operation.recursive}
          onChange={(recursive) => editSheet({ ...operation, recursive })}
        />
      );
    case 'bisectStart':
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
    case 'bisectRun':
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
    case 'revert':
      return (
        <>
          <StopBeforeCommitting operation={operation} />
          <CarryOver operation={operation} plan={plan} what="revert" />
        </>
      );
    case 'cherryPick':
      return (
        <>
          <CheckOption
            label="Add “(cherry picked from commit …)” to the messages"
            checked={!!operation.recordOrigin}
            // It goes into the messages of the commits made.
            reason={
              operation.noCommit ? 'Not without committing: there is no message to add it to.' : undefined
            }
            onChange={(recordOrigin) => editSheet({ ...operation, recordOrigin })}
          />
          <StopBeforeCommitting operation={operation} />
          <CarryOver operation={operation} plan={plan} what="cherry-pick" />
        </>
      );
    case 'addRemote':
      return (
        <>
          <TextField
            label="Name"
            value={operation.name}
            placeholder="origin"
            autoFocus={!operation.name}
            error={errors.name}
            onChange={(name) => editSheet({ ...operation, name: name.replace(/\s/g, '-') })}
          />
          <TextField
            label="URL"
            value={operation.url}
            placeholder="https://github.com/you/project.git"
            autoFocus={!!operation.name}
            hint="https://, ssh (git@host:path) or a folder on this computer."
            error={errors.url}
            onChange={(url) => editSheet({ ...operation, url })}
          />
          <Checkbox
            label="Fetch its branches right away"
            checked={!!operation.fetch}
            onChange={(fetch) => editSheet({ ...operation, fetch })}
          />
        </>
      );
    case 'renameRemote':
      return (
        <TextField
          label="New name"
          value={operation.to}
          autoFocus
          error={errors.to}
          onChange={(to) => editSheet({ ...operation, to: to.replace(/\s/g, '-') })}
        />
      );
    case 'setRemoteUrl':
      return (
        <>
          <TextField
            label={operation.push ? 'Push URL' : 'URL'}
            value={operation.url}
            placeholder="https://github.com/you/project.git"
            autoFocus
            error={errors.url}
            onChange={(url) => editSheet({ ...operation, url })}
          />
          <Checkbox
            label="Only where pushes go (fetching keeps its URL)"
            checked={!!operation.push}
            onChange={(push) => editSheet({ ...operation, push })}
          />
        </>
      );
    default:
      return null;
  }
}

const NOTICE_ICONS = { info: 'info', warning: 'warning', danger: 'error' } as const;
const short = (value: string | undefined) =>
  value && /^[0-9a-f]{40,64}$/.test(value) ? value.slice(0, 8) : value;

/** A ref as the sheet names it: “main”, “v1.0”, “origin/main”, with its kind’s icon. */
function refLabel(ref: string): { name: string; icon: string } {
  if (ref === 'HEAD') return { name: ref, icon: 'target' };
  if (ref.startsWith('refs/tags/')) return { name: ref.slice('refs/tags/'.length), icon: 'tag' };
  if (ref.startsWith('refs/remotes/')) return { name: ref.slice('refs/remotes/'.length), icon: 'cloud' };
  return { name: ref.replace(/^refs\/heads\//, ''), icon: 'git-branch' };
}

function Effects({ plan }: { plan: OperationPlan }) {
  if (plan.changes.length === 0 && !plan.conflicts?.predicted) return null;
  return (
    <section className={styles.section}>
      <h3 className={styles.sectionTitle}>What changes</h3>
      <ul className={styles.changes}>
        {plan.changes.map((change) => {
          const { name, icon } = refLabel(change.ref);
          return (
            <li key={`${change.ref}:${change.from}:${change.to}`}>
              <Icon name={icon} />
              <span className={styles.refName}>{name}</span>
              {change.toNew ? (
                <>
                  <code>{short(change.from)}</code>
                  <Icon name="arrow-right" className={styles.arrow} />
                  <span className={styles.created}>{change.toNew}</span>
                </>
              ) : change.from === undefined ? (
                <span className={styles.created}>new{change.to ? ` at ${short(change.to)}` : ''}</span>
              ) : change.to === undefined ? (
                <span className={styles.deleted}>deleted (was {short(change.from)})</span>
              ) : (
                <>
                  <code>{short(change.from)}</code>
                  <Icon name="arrow-right" className={styles.arrow} />
                  <code>{short(change.to)}</code>
                </>
              )}
            </li>
          );
        })}
      </ul>
      {plan.conflicts?.predicted ? (
        <div className={styles.conflicts}>
          <Icon name="warning" />
          <span>
            Predicted conflicts:{' '}
            {plan.conflicts.files.slice(0, 6).map((file) => (
              <code key={file}>{inlinePath(file)}</code>
            ))}
            {plan.conflicts.files.length > 6 ? ` +${plan.conflicts.files.length - 6} more` : ''}
          </span>
        </div>
      ) : null}
    </section>
  );
}

function CheckoutCommands({ plan, blocked }: { plan: OperationPlan; blocked: boolean }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <button
        type="button"
        className={styles.toggleCommands}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Icon name={expanded ? 'chevron-down' : 'chevron-right'} /> Git commands
      </button>
      {expanded && (
        <>
          {!blocked && <Effects plan={plan} />}
          <Commands plan={plan} blocked={blocked} />
        </>
      )}
    </>
  );
}

function Commands({ plan, blocked }: { plan: OperationPlan; blocked: boolean }) {
  const [copied, setCopied] = useState(false);
  if (plan.commands.length === 0) return null;
  // One line per command; a piped command continues the line before it.
  const text = plan.commands
    .reduce<string[]>((lines, command) => {
      const formatted = formatCommand(command.args);
      if (command.pipe && lines.length > 0) lines[lines.length - 1] += ` | ${formatted}`;
      else lines.push(formatted);
      return lines;
    }, [])
    .join('\n');
  return (
    <section className={styles.section}>
      <div className={styles.sectionHead}>
        <h3 className={styles.sectionTitle}>{blocked ? 'Git commands (blocked)' : 'Git commands'}</h3>
        <button
          type="button"
          className={styles.copy}
          onClick={() =>
            void copyText(text).then((ok) => {
              if (!ok) return;
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            })
          }
        >
          <Icon name={copied ? 'check' : 'copy'} /> {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <ol className={styles.commands}>
        {plan.commands.map((command, index) => (
          <li key={index} className={styles.command}>
            <div className={styles.commandLine}>
              <span
                className={styles.prompt}
                title={command.pipe ? 'Reads the output of the command above' : undefined}
              >
                {command.pipe ? '|' : '$'}
              </span>
              <CommandLine args={command.args} wrap placeholders />
            </div>
            <p className={styles.explanation}>{inlinePath(command.explanation)}</p>
            {command.flags.length > 0 ? (
              <dl className={styles.flags}>
                {command.flags.map((flag) => (
                  <div key={flag.flag} className={styles.flag}>
                    <dt>
                      <code>{flag.flag}</code>
                    </dt>
                    <dd>{flag.meaning}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </li>
        ))}
      </ol>
    </section>
  );
}

function PushDestinations({
  destinations,
}: {
  destinations: NonNullable<OperationPlan['pushDestinations']>;
}) {
  const { urls, remote, separate } = destinations;
  return (
    <section className={styles.destinations}>
      <h3 className={styles.sectionTitle}>
        {urls.length > 1 ? `${urls.length} push destinations` : 'Push destination'}
      </h3>
      {urls.map((url, i) => (
        <code key={i} dir="ltr">
          {url.split('/').map((part, index) => (
            <Fragment key={index}>
              {index > 0 && (
                <>
                  /<wbr />
                </>
              )}
              {part}
            </Fragment>
          ))}
        </code>
      ))}
      {urls.length > 1 ? (
        <span>
          {urls.length === 2
            ? 'Git pushes to both. If one fails, the other may still update.'
            : 'Git pushes to all of them. If one fails, others may still update.'}
        </span>
      ) : separate ? (
        <span>This differs from the fetch URL for {remote}.</span>
      ) : null}
    </section>
  );
}

// Keep a single copy of the folder description as it moves into the scrollable review.
function useNarrowWorktreeReview(operation: Operation | undefined) {
  const [query] = useState(() => matchMedia('(max-width: 480px)'));
  const [narrow, setNarrow] = useState(query.matches);
  useEffect(() => {
    const update = () => setNarrow(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);
  return narrow && operation?.kind === 'removeWorktree';
}

/** Review sheet: inputs, effects, warnings and the exact commands, before anything runs. */
export function OperationSheet() {
  const sheet = useOperations((state) => state.sheet);
  const narrowWorktree = useNarrowWorktreeReview(sheet?.operation);
  const dialogRef = useRef<HTMLDivElement>(null);
  const noticeId = useId();
  const plan = sheet?.plan;
  const reset = sheet?.operation.kind === 'reset' ? sheet.operation : undefined;
  const revision =
    sheet?.stagingChanges || sheet?.destinationsChanged || sheet?.cleanChanged ? plan?.id : undefined;
  const destinations = plan?.pushDestinations ? (
    <PushDestinations destinations={plan.pushDestinations} />
  ) : null;
  // Keep the editable target and rename fields anchored while the choice of remote changes.
  const destinationAfterFields = sheet?.form || sheet?.operation.kind === 'deleteBranch';
  useEffect(() => {
    // A user reading the commands lower down must see the new warning, including on a second refresh.
    if (revision) dialogRef.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: 'start' });
  }, [revision]);
  const additions = plan?.clean?.added?.length ?? 0;
  const needsCleanApproval = !!sheet?.cleanChanged && !sheet.cleanAccepted;
  const needsStagingApproval = !!sheet?.stagingChanges && !sheet.stagingAccepted;
  const messageFirst = carryCheckout(plan);
  const compareAfterSwitch = messageFirst && !!plan?.carryOver?.untracked;
  // Keep the branch input and discard checkbox anchored as the proposed command changes.
  const summary =
    sheet?.operation.kind === 'removeWorktree' && (sheet.operation.missing || plan?.detachedReview)
      ? sheet.operation.path
      : messageFirst
        ? (plan?.commands.find((command) => command.args[0] === 'switch')?.explanation ?? plan?.summary)
        : plan?.summary;
  /** A form not filled in yet (and not asked to run): what it still needs is a hint, not an error. */
  const pristine =
    !sheet?.attempts &&
    ((sheet?.form && !sheet.edited) ||
      (!!plan?.detachedReview && sheet?.operation.kind === 'removeWorktree' && !sheet.operation.detached));
  const soft = (notice: PlanNotice) => pristine && !!notice.missing && notice.level === 'danger';
  // What the plan says about the form's fields shows at the field (and describes it).
  const shownFields = sheet ? fieldNames(sheet.operation) : [];
  const errors: Record<string, FieldError> = {};
  plan?.notices.forEach((notice, index) => {
    if (notice.field && shownFields.includes(notice.field) && !errors[notice.field])
      errors[notice.field] = { id: `${noticeId}-${index}`, text: notice.text, soft: soft(notice) };
  });
  const listed = plan?.notices.filter((notice) => !notice.field || !shownFields.includes(notice.field)) ?? [];
  const fields = sheet ? (
    <fieldset className={styles.fields} disabled={!!plan?.impossible}>
      <Fields operation={sheet.operation} plan={plan} errors={errors} />
    </fieldset>
  ) : null;
  // Blocked for real (not just waiting for input): it reads as such, and says nothing will happen.
  // (The plan on screen counts: while the next one is coming, the sheet does not flicker.)
  const blocked = !!plan?.blocked && plan.notices.some((n) => n.level === 'danger' && !soft(n));
  const description = summary ? (
    <p className={styles.summary} data-dimmed={blocked || undefined}>
      {inlinePath(summary)}
    </p>
  ) : null;
  // A block that no field explains: the run button says so instead of naming the action.
  const notPossible =
    blocked &&
    !sheet?.busy &&
    plan.notices.some((n) => n.level === 'danger' && !(n.field && shownFields.includes(n.field)));
  /** Read out once (politely) when it changes: why it cannot run, or that it was not run yet. */
  const announcement = sheet?.held
    ? 'Not run yet: look over what changed, then run it.'
    : blocked
      ? (plan.notices.find((n) => n.level === 'danger')?.text ?? '')
      : '';

  useEffect(() => {
    if (!sheet) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // The target picker handles its own Escape, Enter and Tab.
      if (event.target instanceof Element && event.target.closest('[data-lf-picker]')) return;
      // Enter that confirms an input method's word (Japanese, Chinese…) is not a submit.
      if (event.isComposing || event.keyCode === 229) return;
      // Holding Enter to create a branch must never confirm the next removal.
      if (
        event.repeat &&
        event.key === 'Enter' &&
        (sheet.operation.kind === 'removeWorktree' ||
          sheet.operation.kind === 'clean' ||
          sheet.operation.kind === 'reset' ||
          sheet.plan?.pushDestinations ||
          sheet.destinationsChanged)
      ) {
        event.preventDefault();
        return;
      }
      const dialog = dialogRef.current;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSheet();
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        void confirmSheet();
      } else if (event.key === 'Enter' && (event.target as HTMLElement).dataset?.submit !== undefined) {
        event.preventDefault();
        void confirmSheet();
      } else if (event.key === 'Tab' && dialog) {
        // A modal keeps focus inside: Tab wraps around its controls.
        const focusable = [
          ...dialog.querySelectorAll<HTMLElement>(
            'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex="0"]',
          ),
        ];
        if (focusable.length === 0) return;
        const first = focusable[0]!;
        const last = focusable[focusable.length - 1]!;
        const active = document.activeElement;
        const inside = !!active && dialog.contains(active);
        if (!inside || (event.shiftKey && active === first) || (!event.shiftKey && active === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [sheet]);

  // Reset starts on Cancel. Other reviews prefer the first field, then a safe default
  // once the plan arrives. Plain Enter must not confirm a destructive action on open.
  const open = !!sheet;
  const ready = !!plan && !sheet?.busy;
  const destructive = plan?.destructive;
  const returnFocus = useRef<HTMLElement | null>(null);
  // What had focus last outside the sheet: a field can take focus as the sheet mounts, before
  // the effect below runs (and before the sheet's ref is set).
  const outside = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && !event.target.closest('[data-operation-sheet]'))
        outside.current = event.target;
    };
    window.addEventListener('focusin', onFocusIn);
    return () => window.removeEventListener('focusin', onFocusIn);
  }, []);
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    returnFocus.current =
      active instanceof HTMLElement && !active.closest('[data-operation-sheet]') ? active : outside.current;
    return () => {
      const target = returnFocus.current;
      const active = document.activeElement;
      // Still in the sheet while it animates away: it goes back too (else it ends up nowhere).
      const leaving = !!active?.closest('[data-operation-sheet]');
      if (target?.isConnected && (!active || active === document.body || leaving))
        target.focus({ preventScroll: true });
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const element = dialogRef.current;
    if (!element) return;
    const active = document.activeElement;
    if (active && element.contains(active) && active !== element) return;
    const target =
      (element.hasAttribute('data-reset') ? element.querySelector<HTMLElement>('[data-cancel]') : null) ??
      element.querySelector<HTMLElement>('input:not(:disabled), textarea:not(:disabled)') ??
      (ready && !destructive ? element.querySelector<HTMLElement>('[data-primary]:enabled') : null) ??
      (ready ? element.querySelector<HTMLElement>('[data-cancel]') : null) ??
      element;
    target.focus({ preventScroll: true });
  }, [open, ready, destructive]);
  // Asked to run what cannot run: the field that is wrong gets focus, to be put right.
  const attempts = sheet?.attempts ?? 0;
  useEffect(() => {
    if (attempts === 0) return;
    const invalid = dialogRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    if (invalid && document.activeElement !== invalid) invalid.focus();
  }, [attempts]);

  return (
    <AnimatePresence>
      {sheet ? (
        <motion.div
          className={styles.backdrop}
          data-lf-sheet
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) closeSheet();
          }}
        >
          <motion.div
            ref={dialogRef}
            className={styles.dialog}
            role="dialog"
            aria-modal="true"
            aria-label={pathLabel(plan?.title ?? (reset ? 'Reset' : 'Operation'))}
            data-operation-sheet
            data-narrow-worktree={narrowWorktree || undefined}
            data-reset={reset ? true : undefined}
            tabIndex={-1}
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.98 }}
            transition={{ type: 'spring', stiffness: 520, damping: 40 }}
          >
            {reset ? (
              <ResetReview
                operation={reset}
                plan={plan}
                pending={sheet.busy && !sheet.running}
                error={sheet.error}
              >
                {plan ? <Commands plan={plan} blocked={blocked} /> : null}
                {plan && !blocked ? <Effects plan={plan} /> : null}
              </ResetReview>
            ) : (
              <>
                <header className={styles.header}>
                  <div className={styles.titleRow}>
                    <h2 className={styles.title}>{inlinePath(plan?.title ?? 'Preparing…')}</h2>
                    {plan?.destructive ? (
                      <span className={styles.badge}>{plan.risk ?? 'Rewrites or discards'}</span>
                    ) : null}
                    {sheet.busy ? <Icon name="loading" spin className={styles.spinner} /> : null}
                  </div>
                  {!narrowWorktree ? description : null}
                </header>
                <div className={styles.body} data-busy={sheet.busy}>
                  {narrowWorktree ? description : null}
                  {sheet.stagingChanges ? (
                    <>
                      <StagingNotice key={plan?.id} changes={sheet.stagingChanges} />
                      {!plan?.blocked ? (
                        <Checkbox
                          label="I reviewed the updated staged changes"
                          checked={!!sheet.stagingAccepted}
                          onChange={(accepted) =>
                            useOperations.setState({ sheet: { ...sheet, stagingAccepted: accepted } })
                          }
                        />
                      ) : null}
                    </>
                  ) : null}
                  {sheet.destinationsChanged ? (
                    <div role="alert" className={styles.notice} data-level="warning">
                      <Icon name="warning" />
                      <span>
                        Push stopped. The destination changed or couldn’t be verified. Nothing was sent.
                      </span>
                    </div>
                  ) : null}
                  {!destinationAfterFields ? destinations : null}
                  {!messageFirst ? fields : null}
                  {destinationAfterFields ? destinations : null}
                  {sheet.cleanChanged && plan && !blocked ? (
                    <div className={styles.notice} data-level="warning" role="alert">
                      <Icon name="warning" />
                      <div>
                        <strong>
                          Nothing was deleted.{' '}
                          {additions === 1
                            ? 'One item was added after review.'
                            : additions
                              ? `${additions.toLocaleString()} items were added after review.`
                              : 'Review the updated list.'}
                        </strong>
                        {listed.map((notice, index) => (
                          <div key={index}>{inlinePath(notice.text)}</div>
                        ))}
                      </div>
                    </div>
                  ) : listed.length > 0 ? (
                    <ul
                      className={styles.notices}
                      data-plain-info={
                        messageFirst ||
                        sheet.operation.kind === 'addWorktree' ||
                        (sheet.operation.kind === 'checkout' && !plan?.blocked && !sheet.operation.carry) ||
                        undefined
                      }
                    >
                      {listed.map((notice, index) => {
                        // A form nobody has filled in yet is not wrong: what it lacks reads as a hint.
                        const level = soft(notice) ? 'info' : notice.level;
                        return (
                          <li key={index} className={styles.notice} data-level={level}>
                            <Icon name={NOTICE_ICONS[level]} />
                            <span>
                              {notice.headline ? <strong>{inlinePath(notice.headline)}</strong> : null}
                              {inlinePath(notice.text.slice(notice.headline?.length ?? 0))}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                  {messageFirst ? fields : null}
                  {plan?.needsRemote ? (
                    <div className={styles.remedy}>
                      <button
                        type="button"
                        onClick={() => {
                          const operation = sheet.operation;
                          addRemote([], {
                            // Then back to what needed it, with the remote in place.
                            onDone: (result) => {
                              if (result.status === 'done') void runOperation(operation, { review: true });
                            },
                          });
                        }}
                      >
                        <Icon name="add" /> Add remote…
                      </button>
                    </div>
                  ) : null}
                  {plan?.worktree ? (
                    <div className={styles.remedy}>
                      <button
                        type="button"
                        title={plan.worktree}
                        onClick={() => {
                          const { repoId } = sheet;
                          const folder = plan.worktree!;
                          closeSheet();
                          void openLinkedRepository(repoId, folder);
                        }}
                      >
                        <Icon name="folder-opened" /> Open its worktree
                      </button>
                    </div>
                  ) : null}
                  {/* What it would change is not what happens while it cannot run. */}
                  {plan && !blocked && !compareAfterSwitch ? <Effects plan={plan} /> : null}
                  {/* People need the list before deciding whether to delete local work. */}
                  {plan?.clean && (!blocked || sheet.operation.kind === 'removeWorktree') ? (
                    <>
                      <CleanList key={plan.id} preview={plan.clean} />
                      {sheet.cleanChanged ? (
                        <Checkbox
                          disabled={sheet.busy}
                          label="I reviewed the updated list and want to delete these files."
                          checked={!!sheet.cleanAccepted}
                          onChange={(cleanAccepted) =>
                            useOperations.setState({ sheet: { ...sheet, cleanAccepted } })
                          }
                        />
                      ) : null}
                    </>
                  ) : null}
                  {/* A rebase replays the commits as they are; arranged first, some can be left out. */}
                  {plan && !blocked && sheet.operation.kind === 'rebase' && !sheet.running ? (
                    <div className={styles.remedy}>
                      <button
                        type="button"
                        title={
                          plan.rebase?.options.keepMerges && plan.rebase.merges > 0
                            ? 'Open the commits in the history editor: drop, squash or reorder them, then rebase. Arranged, they are replayed in a straight line: the merges are not kept'
                            : 'Open the commits in the history editor: drop, squash or reorder them, then rebase'
                        }
                        onClick={() => {
                          const { onto, start, exec, prefer, dates, signoff } = sheet.operation as Extract<
                            Operation,
                            { kind: 'rebase' }
                          >;
                          closeSheet();
                          void rebaseInteractively(onto, start, { exec, replay: { prefer, dates, signoff } });
                        }}
                      >
                        <Icon name="list-ordered" /> Arrange commits first…
                      </button>
                    </div>
                  ) : null}
                  {/* Never offer to copy the unrestricted commit that the squash review just blocked. */}
                  {plan &&
                  !(blocked && sheet.operation.kind === 'merge' && sheet.operation.strategy === 'squash') ? (
                    compareAfterSwitch ? (
                      <CheckoutCommands plan={plan} blocked={blocked} />
                    ) : (
                      <Commands plan={plan} blocked={blocked} />
                    )
                  ) : null}
                  {sheet.error ? <p className={styles.error}>{sheet.error}</p> : null}
                </div>
              </>
            )}
            <div className={styles.live} aria-live="polite">
              {announcement}
            </div>
            <footer className={styles.footer} data-push={plan?.pushDestinations ? true : undefined}>
              {sheet.held ? (
                <span className={styles.held} role="note">
                  <Icon name="warning" /> Not run yet: look over what changed, then run it.
                </span>
              ) : (
                <span className={styles.keys}>
                  <kbd>Esc</kbd> cancel · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> run
                </span>
              )}
              <button
                type="button"
                className={styles.cancel}
                data-cancel
                onClick={closeSheet}
                disabled={!!sheet.running}
                title={sheet.running ? 'Git is running it: wait for it to finish' : undefined}
              >
                Cancel
              </button>
              <button
                type="button"
                data-primary
                className={[styles.run, plan?.destructive ? styles.danger : ''].join(' ')}
                // Reset, clean and worktree removal always need a finished review.
                disabled={
                  !!sheet.running ||
                  needsStagingApproval ||
                  needsCleanApproval ||
                  (sheet.busy
                    ? !!reset ||
                      sheet.operation.kind === 'removeWorktree' ||
                      sheet.operation.kind === 'clean' ||
                      !!sheet.destinationsChanged
                    : !plan || !!plan.blocked)
                }
                aria-busy={sheet.queued || sheet.running ? true : undefined}
                onClick={() => void confirmSheet()}
              >
                {sheet.queued || sheet.running ? <Icon name="loading" spin /> : null}
                {notPossible
                  ? 'Not possible'
                  : reset
                    ? resetAction(reset.mode)
                    : sheet.stagingChanges && sheet.operation.kind === 'commit' && sheet.operation.pushFrom
                      ? 'Commit & Push'
                      : plan?.action === 'Push' &&
                          plan.pushDestinations &&
                          plan.pushDestinations.urls.length > 1
                        ? plan.pushDestinations.urls.length === 2
                          ? 'Push to both'
                          : `Push to all ${plan.pushDestinations.urls.length}`
                        : (plan?.action ?? 'Run')}
              </button>
            </footer>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
