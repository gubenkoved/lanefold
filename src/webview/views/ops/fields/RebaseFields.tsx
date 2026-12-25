import { useState } from 'react';
import { type Operation, type RebasePreview } from '../../../../shared/operations';
import { displayRev } from '../../../../shared/oid';
import { type RebaseTargetList } from '../../../../shared/protocol';
import { describeFiles } from '../../../../shared/rewrite';
import { Icon } from '../../../components/Icon';
import { errorText } from '../../../bridge/errorText';
import { openPicker, type PickerItem } from '../../../components/Picker';
import { toast } from '../../../components/Toast';
import { editSheet } from '../../../state/operations';
import { forgetRebases, useExecHistory, useRememberedOptions } from '../../../state/rebaseMemory';
import { hostRpc } from '../../../state/store';
import { showChanges } from '../../rewrite/actions';
import { RebaseStartField } from '../RebaseStart';
import { TextField, ChoiceList, Checkbox, type FieldProps } from './controls';
import styles from './controls.module.css';

type RebaseOperation = Extract<Operation, { kind: 'rebase' }>;

/**
 * What the branch is rebased onto, to change in place: the branches something speaks for first
 * (where it was rebased onto last time, its upstream, its base), then the others; any revision
 * can be typed. Where it starts is worked out again for the new target.
 */
function RebaseTarget({ operation, repoId }: { operation: RebaseOperation; repoId: string }) {
  const pick = async (anchor: HTMLElement) => {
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
function RebaseRemembered({ operation, repoId }: { operation: RebaseOperation; repoId: string }) {
  const remembered = useRememberedOptions(repoId);
  if (remembered.length === 0) return null;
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
          <ChoiceList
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
          <ChoiceList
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

/** How many merges the choice names the files of. */
const MAX_LISTED = 3;

/**
 * Laying merges out in a straight line, what they changed themselves would be lost: kept, unless
 * unticked, as commits of its own. (Never remembered: it is about these merges.)
 */
function MergeChanges({
  operation,
  changes,
  repoId,
}: {
  operation: RebaseOperation;
  changes: NonNullable<RebasePreview['mergeChanges']>;
  repoId: string;
}) {
  const one = changes.length === 1;
  const more = changes.length - MAX_LISTED;
  return (
    <div className={styles.group}>
      <Checkbox
        label={
          one
            ? 'Keep what the merge itself changed, as a commit of its own'
            : `Keep what ${changes.length} merges changed themselves, as commits of their own`
        }
        checked={!operation.dropMergeChanges}
        onChange={(keep) => {
          const { dropMergeChanges: _drop, ...rest } = operation;
          editSheet(keep ? rest : { ...rest, dropMergeChanges: true });
        }}
      />
      <ul className={styles.changes}>
        {changes.slice(0, MAX_LISTED).map((change) => (
          <li key={change.sha}>
            <Icon name="git-merge" />
            <span title={`${change.subject}\n${change.files.join('\n')}`}>{describeFiles(change)}</span>
            <button
              type="button"
              className={styles.link}
              aria-label={`Show the change: ${change.subject}`}
              onClick={() => void showChanges(repoId, change.sha, change.subject)}
            >
              Show the change
            </button>
          </li>
        ))}
        {more > 0 ? <li>and {more === 1 ? '1 more merge' : `${more} more merges`}</li> : null}
      </ul>
    </div>
  );
}

export function RebaseFields({ operation, plan, errors, repoId }: FieldProps<'rebase'>) {
  const commands = useExecHistory(repoId);

  const preview = plan?.rebase;
  // What it is rebased onto can always be changed, also when that is what stops it.
  if (!preview) return <RebaseTarget repoId={repoId} operation={operation} />;
  const { movable } = preview;
  const runs = operation.exec !== undefined;
  return (
    <>
      <RebaseTarget repoId={repoId} operation={operation} />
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
      {preview.mergeChanges ? (
        <MergeChanges operation={operation} changes={preview.mergeChanges} repoId={repoId} />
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
      <RebaseRemembered repoId={repoId} operation={operation} />
    </>
  );
}
