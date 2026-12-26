/*
 * The history editor's bars: the summary in its header, the toolbar of actions, and the
 * notices below.
 */

import { useIsPresent } from 'motion/react';
import { useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import {
  autosquash,
  autosquashCandidates,
  describeFiles,
  mergeChangesLeftOut,
  type FileList,
  type RewriteProblem,
  type RewriteStep,
} from '../../../shared/rewrite';
import { Icon } from '../../components/Icon';
import { NAMES } from '../../components/names';
import type { LogModel } from '../../graph/logModel';
import {
  arrange,
  moveSelection,
  resetArrangement,
  setAction,
  setExec,
  setUpdateRefs,
  shortShaOf,
  useRewrite,
  type RewriteSession,
} from '../../state/rewrite';
import { ACTIONS, ACTION_ORDER, showChanges } from './actions';
import styles from './HistoryEditor.module.css';
import { useExecHistory } from '../../state/rebaseMemory';

/** Why the arrangement cannot be applied, the commit it is about, and ways out of it. */
export interface Problem {
  readonly message: string;
  readonly sha?: string;
  readonly kind?: RewriteProblem['kind'];
  readonly fixes: readonly {
    readonly label: string;
    readonly title?: string;
    readonly run: () => void | Promise<void>;
  }[];
}

export function ToolButton({
  icon,
  mirrored,
  label,
  shortcut,
  disabled,
  onClick,
}: {
  icon: string;
  mirrored?: boolean;
  label: string;
  shortcut?: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={styles.tool}
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={icon} mirrored={mirrored} />
    </button>
  );
}

/**
 * Files that end up other than they are now although every commit is kept: merges laid out in a
 * straight line can come out differently. Undefined when none do, or when the arrangement asks
 * for it (a commit dropped, or stopped at to change it).
 */
function unexpectedFiles({ simulation, entries }: RewriteSession): FileList | undefined {
  const differing = simulation?.differing;
  return differing?.fileCount &&
    !entries.some(({ action }) => action === 'drop' || action === 'edit' || action === 'split')
    ? differing
    : undefined;
}

/** “6 commits → 4”, “5 commits, 1 merge → 6”, and whether it can be applied: what the dry run says, or why not. */
export function Summary({
  session,
  conflict,
  problem,
  dirty,
  onShow,
}: {
  session: RewriteSession;
  conflict: RewriteStep | undefined;
  problem: Problem | undefined;
  dirty: boolean;
  /** Selects the commit a state is about. */
  onShow: (sha: string) => void;
}) {
  const { commits, merges } = session.range;
  // What merges changed themselves are rows here, but no commits of the history as it is.
  const before = commits.filter((commit) => !commit.fromMerge).length;
  const after = session.plan?.rewrite?.after ?? commits.length;
  const leftOut = mergeChangesLeftOut(session.entries, commits);
  const differing = session.simulation?.differing;
  const unexpected = unexpectedFiles(session);
  const cancels = session.simulation?.steps.find((step) => step.status === 'cancels');
  // A split commit becomes one or more.
  const splits = session.plan?.rewrite?.splits ?? 0;
  let prediction: ReactNode;
  if (!dirty) prediction = null;
  else if (problem)
    prediction = (
      <State
        // A refused Apply lights it up again.
        key={session.refusals}
        nudge={session.refusals > 0}
        state="blocked"
        icon="error"
        title={problem.message}
        sha={problem.sha}
        onShow={onShow}
      >
        Can’t apply
      </State>
    );
  else if (session.simulating)
    prediction = (
      <State state="pending" icon="loading" title="Checking how git will apply it…">
        Checking…
      </State>
    );
  else if (!conflict && leftOut.length > 0)
    prediction = (
      <State
        state="lost"
        icon="warning"
        title={`No other commit has ${leftOut.length === 1 ? 'this change' : 'these changes'}: ${leftOut.map((commit) => commit.subject).join(', ')}`}
        sha={leftOut.at(-1)!.sha}
        onShow={onShow}
      >
        {leftOut.length === 1 ? '1 change' : `${leftOut.length} changes`} left out
      </State>
    );
  else if (!session.simulation?.supported)
    prediction = (
      <State
        state="unknown"
        icon="question"
        title={
          session.simulation?.skipped === 'git'
            ? 'Conflict prediction needs git 2.40 or newer'
            : session.simulation?.skipped === 'size'
              ? 'Too many commits to replay while you arrange them: conflicts are not predicted'
              : 'Conflicts could not be predicted'
        }
      >
        Not predicted
      </State>
    );
  else if (conflict)
    prediction = (
      <State
        state="conflict"
        icon="warning"
        title={`Conflicts in ${conflict.files?.join(', ')}`}
        sha={conflict.sha}
        onShow={onShow}
      >
        Conflict at {shortShaOf(session, conflict.sha)}
      </State>
    );
  else if (cancels)
    prediction = (
      <State
        state="lost"
        icon="debug-pause"
        title="Folded in, it undoes all of the commit below it: git stops there, and Continue leaves an empty commit"
        sha={cancels.sha}
        onShow={onShow}
      >
        Stops at {shortShaOf(session, cancels.sha)}
      </State>
    );
  else if (unexpected)
    prediction = (
      <State
        state="lost"
        icon="warning"
        title={`Not every file ends up as it is now: ${describeFiles(unexpected)}`}
      >
        {unexpected.fileCount === 1 ? '1 file' : `${unexpected.fileCount} files`} will differ
      </State>
    );
  else if (differing?.fileCount === 0)
    prediction = (
      <State
        state="clean"
        icon="pass"
        title="Every file ends up as it is now. Predicted with git merge-tree, without touching your files"
      >
        Same files as now
      </State>
    );
  else
    prediction = (
      <State state="clean" icon="pass" title="Predicted with git merge-tree, without touching your files">
        Applies cleanly
      </State>
    );
  return (
    <span className={styles.summary}>
      <span
        className={styles.counts}
        title={`${before} commit${before === 1 ? '' : 's'}${merges > 0 ? ` and ${merges} merge${merges === 1 ? '' : 's'}` : ''} become${before === 1 && merges === 0 ? 's' : ''} ${after}${splits > 0 ? ' or more' : ''}${merges > 0 ? ', in a straight line' : ''}`}
      >
        {before}
        <span className={styles.countsWord}>
          {' '}
          commit{before === 1 ? '' : 's'}
          {merges > 0 ? ', ' : ''}
        </span>
        {merges > 0 ? (
          <span className={styles.countsMerges}>
            <Icon name="git-merge" />
            {merges}
            <span className={styles.countsWord}> merge{merges === 1 ? '' : 's'}</span>
          </span>
        ) : null}
        <Icon name="arrow-right" />
        <strong title={splits > 0 ? `${after} or more: split commits become several` : undefined}>
          {after}
          {splits > 0 ? '+' : ''}
        </strong>
      </span>
      {prediction}
    </span>
  );
}

/** One state of the header: a pill, which selects the commit it is about when there is one. */
function State({
  state,
  icon,
  title,
  sha,
  onShow,
  nudge,
  children,
}: {
  state: string;
  icon: string;
  title: string;
  sha?: string;
  onShow?: (sha: string) => void;
  /** Flashes once as it appears (a refused Apply). */
  nudge?: boolean;
  children: ReactNode;
}) {
  const content = (
    <>
      <Icon name={icon} spin={icon === 'loading'} />
      {/* In a narrow editor only the icon shows (the words stay for screen readers). */}
      <span className={styles.predictText}>{children}</span>
    </>
  );
  return sha && onShow ? (
    <button
      type="button"
      className={styles.predict}
      data-state={state}
      data-nudge={nudge || undefined}
      title={`${title} (click to select it)`}
      onClick={() => onShow(sha)}
    >
      {content}
    </button>
  ) : (
    <span className={styles.predict} data-state={state} data-nudge={nudge || undefined} title={title}>
      {content}
    </span>
  );
}

export function ActionBar({ session }: { session: RewriteSession }) {
  const selected = new Set(session.selection);
  const actions = new Set(session.entries.filter((e) => selected.has(e.sha)).map((e) => e.action));
  const current = actions.size === 1 ? [...actions][0] : undefined;
  const count = selected.size;
  const folds = autosquashCandidates(session.range.commits) > 0;
  return (
    <div
      className={styles.actionBar}
      role="toolbar"
      aria-label="Actions for the selected commits"
      data-folds={folds || undefined}
    >
      <div className={styles.actions}>
        {ACTION_ORDER.map((action) => (
          <button
            key={action}
            type="button"
            className={styles.actionButton}
            data-action={action}
            aria-pressed={current === action}
            // Its name stays when a narrow editor shows only the icon.
            aria-label={ACTIONS[action].label}
            aria-keyshortcuts={ACTIONS[action].key.toUpperCase()}
            disabled={count === 0}
            title={`${ACTIONS[action].hint} (${ACTIONS[action].key.toUpperCase()})`}
            onClick={() => setAction(useRewrite.getState().session?.selection ?? [], action)}
          >
            <Icon name={ACTIONS[action].icon} />
            <span className={styles.actionName}>{ACTIONS[action].label}</span>
            <kbd>{ACTIONS[action].key.toUpperCase()}</kbd>
          </button>
        ))}
      </div>
      <span className={styles.divider} />
      <ToolButton
        icon="arrow-up"
        label="Move up (newer)"
        shortcut="Alt+Up arrow"
        disabled={count === 0}
        onClick={() => moveSelection('up')}
      />
      <ToolButton
        icon="arrow-down"
        label="Move down (older)"
        shortcut="Alt+Down arrow"
        disabled={count === 0}
        onClick={() => moveSelection('down')}
      />
      <span className={styles.divider} />
      <button
        type="button"
        className={`${styles.textButton} ${styles.startOver}`}
        aria-label="Start over"
        title="Start over"
        onClick={resetArrangement}
        disabled={session.past.length === 0}
      >
        <Icon name={NAMES.reset.icon} />
        <span>Start over</span>
      </button>
      {folds ? (
        <button
          type="button"
          className={styles.textButton}
          aria-label="Autosquash"
          title="Fold “fixup!”, “squash!” and “amend!” commits into the commits they name (like git rebase --autosquash)"
          onClick={() => arrange((entries, current) => autosquash(entries, current.range.commits))}
        >
          <Icon name="wand" /> <span className={styles.autosquashLabel}>Autosquash</span>
        </button>
      ) : null}
      <span className={styles.spacer} />
      <span className={styles.selectionCount}>
        {count === 0 ? 'Nothing selected' : count === 1 ? '1 commit selected' : `${count} commits selected`}
      </span>
    </div>
  );
}

/**
 * What to know before applying: why it cannot be applied (with the ways out), the plan's warnings
 * and notes, and whether other branches move along. In a narrow editor the notes fold away behind
 * one line. In a short stacked editor (`compact`) a summary opens the whole footer as its own view;
 * in one that is only `short`, the summary opens to the whole footer in its place.
 */
export function Footer({
  compact,
  short,
  details,
  onDetails,
  session,
  model,
  problem,
  conflict,
  onShow,
  onFixed,
}: {
  compact: boolean;
  short: boolean;
  details: boolean;
  onDetails: () => void;
  session: RewriteSession;
  model?: LogModel;
  problem?: Problem;
  /** The step the dry run expects git to stop at with a conflict. */
  conflict?: RewriteStep;
  /** Selects the commit a notice is about. */
  onShow: (sha: string) => void;
  /** After a way out was taken (its button is gone then). */
  onFixed: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [opened, setOpened] = useState(false);
  const footer = useRef<HTMLElement>(null);
  /** Opens or closes the notes of a short editor, with focus on the button that takes it back. */
  const toggle = () => {
    flushSync(() => setOpened(!opened));
    footer.current?.querySelector<HTMLElement>('[data-toggle]')?.focus();
  };
  // Notices do not stay above the footer of an editor that is closing (see Toast).
  const leaving = !useIsPresent() || undefined;
  // Commands run after each commit of earlier rebases here, for the command field to offer.
  const commands = useExecHistory(session.repoId);
  const plan = session.plan;
  // Said until the dry run knows better: the conflicts it expects are named one by one.
  const predicted = !session.simulating && !!session.simulation?.supported;
  const notices = (plan?.notices ?? []).filter(
    (notice) => notice.level !== 'danger' && !(notice.untilPredicted && predicted),
  );
  const warnings = notices.filter((notice) => notice.level === 'warning');
  const notes = notices.filter((notice) => notice.level !== 'warning');
  const preview = plan?.rewrite;
  const branches = new Set(
    (model?.refs.refs ?? []).filter((ref) => ref.kind === 'branch').map((ref) => ref.short),
  );
  const movable = [...(preview?.strandedRefs ?? []), ...(preview?.updatedRefs ?? [])].filter((name) =>
    branches.has(name),
  );
  // A predicted conflict says what happens then (the header names the commit only).
  const stop = problem ? undefined : conflict;
  const unexpected = problem || stop || session.simulating ? undefined : unexpectedFiles(session);
  const silent =
    !problem && !stop && !unexpected && notices.length === 0 && movable.length === 0 && !session.error;
  if (!compact && silent) return null;
  if (compact ? !details : short && !opened) {
    const published = preview?.published;
    const danger = problem?.message ?? session.error;
    const warning = published
      ? `${published} pushed ${published === 1 ? 'commit' : 'commits'}. Publishing needs a force push.`
      : stop
        ? `Conflict expected at ${shortShaOf(session, stop.sha)}`
        : (warnings[0]?.text ??
          (unexpected ? `Not every file ends up as it is now: ${describeFiles(unexpected)}.` : undefined));
    const summary = danger ?? warning ?? (session.planning ? 'Checking the plan…' : 'Notes and options');
    const extra = warnings.length + Number(!!stop) + Number(!!unexpected) - Number(!danger && !!warning);
    return (
      <footer ref={footer} className={styles.compactNotice} data-leaving={leaving}>
        {short && problem ? (
          <ProblemNotice session={session} problem={problem} onShow={onShow} onFixed={onFixed} />
        ) : (
          <div className={styles.notice} data-level={danger ? 'danger' : warning ? 'warning' : 'info'}>
            <Icon name={danger ? 'error' : warning ? 'warning' : 'info'} />
            <span title={summary}>{summary}</span>
          </div>
        )}
        <button
          type="button"
          className={styles.textButton}
          data-toggle=""
          aria-expanded={compact ? undefined : false}
          onClick={compact ? onDetails : toggle}
        >
          {extra > 0 ? `Details (${extra} more)` : 'Details'}
        </button>
      </footer>
    );
  }
  const above = !!problem || !!stop || !!unexpected || !!session.error || warnings.length > 0;
  // A single note takes no more room than the line that would fold it.
  const foldable = notes.length > 0 && (above || notes.length > 1);
  return (
    <footer
      ref={footer}
      className={styles.footer}
      tabIndex={details ? -1 : undefined}
      aria-label={details ? 'Plan details' : undefined}
      data-expanded={details || expanded || undefined}
      data-leaving={leaving}
    >
      {problem ? (
        <ProblemNotice session={session} problem={problem} onShow={onShow} onFixed={onFixed} />
      ) : null}
      {session.error ? (
        <div className={styles.notice} data-level="danger">
          <Icon name="error" />
          <span>{session.error}</span>
        </div>
      ) : null}
      {stop ? (
        <div className={styles.notice} data-level="warning">
          <Icon name="warning" />
          <span>
            <button
              type="button"
              className={styles.noticeSha}
              title="Select it"
              onClick={() => onShow(stop.sha)}
            >
              {shortShaOf(session, stop.sha)}
            </button>{' '}
            is expected to conflict{stop.files?.length ? ` in ${stop.files.join(', ')}` : ''}. Git stops
            there: resolve it, then continue from the banner.
          </span>
        </div>
      ) : null}
      {unexpected ? (
        <div className={styles.notice} data-level="warning">
          <Icon name="warning" />
          <span>
            Not every file ends up as it is now: {describeFiles(unexpected)}. Laid out in a straight line, the
            commits do not add up to what the merges made of them.
          </span>
        </div>
      ) : null}
      {[...warnings, ...notes].map((notice, index) => (
        <div
          key={index}
          className={styles.notice}
          data-level={notice.level}
          data-foldable={(foldable && notice.level !== 'warning') || undefined}
        >
          <Icon name={notice.level === 'warning' ? 'warning' : 'info'} />
          <span>
            {notice.text}
            {notice.mergeChanges ? (
              <MergeChangeFixes session={session} shas={notice.mergeChanges} onFixed={onFixed} />
            ) : null}
          </span>
        </div>
      ))}
      {foldable && !details ? (
        <button
          type="button"
          className={styles.moreNotes}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Icon name="info" />
          <span>
            {expanded
              ? 'Fewer notes'
              : `${notes.length}${above ? ' more' : ''} note${notes.length === 1 ? '' : 's'}`}
          </span>
          <Icon name={expanded ? 'chevron-up' : 'chevron-down'} />
        </button>
      ) : null}
      {movable.length > 0 ? (
        <label className={styles.checkbox}>
          <input
            type="checkbox"
            checked={session.updateRefs}
            onChange={(event) => setUpdateRefs(event.target.checked)}
          />
          <span>
            Move {movable.join(', ')} along with {movable.length === 1 ? 'its commit' : 'their commits'}{' '}
            <code>--update-refs</code>
          </span>
        </label>
      ) : null}
      {/* Never ticked unasked: a command runs only when it is asked for here. */}
      <label className={styles.checkbox}>
        <input
          type="checkbox"
          checked={session.exec !== undefined}
          disabled={session.applying}
          onChange={(event) => setExec(event.target.checked ? '' : undefined)}
        />
        <span>Run a command after each commit</span>
      </label>
      {session.exec !== undefined ? (
        <input
          type="text"
          className={styles.exec}
          aria-label="Command to run after each commit"
          placeholder="npm test"
          value={session.exec}
          disabled={session.applying}
          spellCheck={false}
          autoFocus
          list={commands.length > 0 ? 'lanefold-exec-commands' : undefined}
          onChange={(event) => setExec(event.target.value)}
        />
      ) : null}
      {session.exec !== undefined && commands.length > 0 ? (
        <datalist id="lanefold-exec-commands">
          {commands.map((command) => (
            <option key={command} value={command} />
          ))}
        </datalist>
      ) : null}
      {short ? (
        <button
          type="button"
          className={[styles.textButton, styles.fewer].join(' ')}
          data-toggle=""
          aria-expanded={true}
          onClick={toggle}
        >
          Fewer details
        </button>
      ) : null}
    </footer>
  );
}

/** Why the arrangement cannot be applied, with the ways out. A refused Apply lights it up again. */
function ProblemNotice({
  session,
  problem,
  onShow,
  onFixed,
}: {
  session: RewriteSession;
  problem: Problem;
  onShow: (sha: string) => void;
  onFixed: () => void;
}) {
  return (
    <div
      key={session.refusals}
      className={styles.notice}
      data-level="danger"
      data-nudge={session.refusals > 0 || undefined}
    >
      <Icon name="error" />
      <span>
        {problem.sha ? (
          <button
            type="button"
            className={styles.noticeSha}
            title="Select it"
            onClick={() => onShow(problem.sha!)}
          >
            {shortShaOf(session, problem.sha)}
          </button>
        ) : null}{' '}
        {problem.message}
        {problem.fixes.map((fix) => (
          <button
            key={fix.label}
            type="button"
            className={styles.fix}
            title={fix.title}
            onClick={() => void Promise.resolve(fix.run()).then(onFixed)}
          >
            {fix.label}
          </button>
        ))}
      </span>
    </div>
  );
}

/** For changes of merges that are left out: brings them back, or shows them. */
function MergeChangeFixes({
  session,
  shas,
  onFixed,
}: {
  session: RewriteSession;
  shas: readonly string[];
  onFixed: () => void;
}) {
  const one = shas.length === 1;
  const commit = session.range.commits.find((candidate) => candidate.sha === shas[0]);
  return (
    <>
      <button
        type="button"
        className={styles.fix}
        title={`Pick ${one ? 'this change' : 'these changes'} again`}
        disabled={session.applying}
        onClick={() => {
          setAction(shas, 'pick');
          onFixed();
        }}
      >
        Keep {one ? 'it' : 'them'}
      </button>
      {one && commit ? (
        <button
          type="button"
          className={styles.fix}
          title="Open the change in the diff editor"
          onClick={() => void showChanges(session.repoId, commit.sha, commit.subject)}
        >
          Show the change
        </button>
      ) : null}
    </>
  );
}
