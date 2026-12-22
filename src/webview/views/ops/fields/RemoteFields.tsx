import { type Operation, type OperationPlan, type PullMode } from '../../../../shared/operations';
import { Icon } from '../../../components/Icon';
import { openPicker } from '../../../components/Picker';
import { editSheet } from '../../../state/operations';
import { TextField, Choice, Checkbox, type FieldProps } from './controls';
import { type FieldError } from '../sheetReview';
import styles from './controls.module.css';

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

export function FetchFields({ operation, plan }: FieldProps<'fetch'>) {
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
}

export function PullFields({ operation, plan }: FieldProps<'pull'>) {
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

export function PushFields({ operation, plan, errors }: FieldProps<'push'>) {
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
}

export function AddRemoteFields({ operation, errors }: FieldProps<'addRemote'>) {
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
}

export function RenameRemoteFields({ operation, errors }: FieldProps<'renameRemote'>) {
  return (
    <TextField
      label="New name"
      value={operation.to}
      autoFocus
      error={errors.to}
      onChange={(to) => editSheet({ ...operation, to: to.replace(/\s/g, '-') })}
    />
  );
}

export function SetRemoteUrlFields({ operation, errors }: FieldProps<'setRemoteUrl'>) {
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
}
