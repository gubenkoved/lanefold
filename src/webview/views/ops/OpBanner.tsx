import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { OpState, SplitState } from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import { NAMES } from '../../components/names';
import { shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { runOperation, stopDeciding, useOperations } from '../../state/operations';
import type { RevealShow } from '../../state/reveal';
import { showInLog, useApp } from '../../state/store';
import { onConflicts, takeForAll, type AskedSide } from './conflictActions';
import { ConflictFiles, TakeOneSide } from './ConflictFiles';
import { EditedFilesQuestion } from './ConflictsLeft';
import type { ConflictSides } from './SubmoduleConflict';
import styles from './OpBanner.module.css';

/** A patch git stopped at without applying any of it (nothing staged, no conflicts). */
export function patchNotApplied(state: OpState): boolean {
  return state.kind === 'am' && state.conflicts.length === 0 && (state.changes?.staged ?? 0) === 0;
}

/** A commit’s subject for a button: in quotes, shortened (undefined when there is none). */
function quoted(subject: string | undefined, max = 28): string | undefined {
  if (!subject) return undefined;
  return `“${subject.length > max ? `${subject.slice(0, max - 1)}…` : subject}”`;
}

/** The operation in progress in a few words: an icon, a title and a detail line. */
export function describeOperation(state: OpState): { icon: string; title: string; detail?: string } {
  const into = state.branch ? ` into ${state.branch}` : '';
  const commit = state.commit
    ? `${shortSha(state.commit)}${state.commitSubject ? ` “${state.commitSubject}”` : ''}`
    : '';
  const step = state.step && state.total ? `step ${state.step} of ${state.total}` : '';
  // The operation as it was started names the stop: a pull stops in a merge or a rebase, an
  // amend of an older commit in a rebase.
  if (state.started?.kind === 'pull' && (state.kind === 'rebase' || state.kind === 'merge')) {
    return {
      icon: 'repo-pull',
      title: `Pulling ${state.branch ?? 'HEAD'}`,
      detail: [
        state.kind === 'rebase'
          ? `rebasing onto ${state.ontoRef ?? shortSha(state.onto)}`
          : `merging ${state.incomingRef ?? shortSha(state.commit)}`,
        step,
        state.kind === 'rebase' && commit ? `at ${commit}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    };
  }
  if (state.started?.kind === 'amendInto' && state.kind === 'rebase' && !state.editStop) {
    return {
      icon: 'edit',
      title: state.started.title.replace(/^Amend\b/, 'Amending'),
      detail: [step, commit ? `at ${commit}` : ''].filter(Boolean).join(' · '),
    };
  }
  switch (state.kind) {
    case 'merge':
      return {
        icon: 'git-merge',
        title: `Merging ${state.incomingRef ?? (shortSha(state.commit) || 'a commit')}${into}`,
        detail: commit || undefined,
      };
    case 'rebase':
      // A commit being split (after its conflicts, if any, are resolved).
      if (state.split && state.conflicts.length === 0) {
        const parts = state.split.parts.length;
        const subject = state.split.subject;
        const quoted = subject.length > 60 ? `${subject.slice(0, 59)}…` : subject;
        const name = `${shortSha(state.split.commit)}${subject ? ` “${quoted}”` : ''}`;
        return {
          icon: 'split-vertical',
          title: state.split.opened ? `Splitting ${name}` : `Stopped to split ${name}`,
          detail: [
            state.step && state.total ? `step ${state.step} of ${state.total}` : '',
            state.split.opened
              ? parts === 0
                ? 'no part committed yet'
                : `${parts} part${parts === 1 ? '' : 's'} committed`
              : '',
          ]
            .filter(Boolean)
            .join(' · '),
        };
      }
      if (state.cancelsOut) {
        return {
          icon: 'debug-pause',
          title: `Stopped at ${commit || 'a commit'}`,
          detail: [
            state.step && state.total ? `step ${state.step} of ${state.total}` : '',
            'folded in, it undoes all of the commit below it',
          ]
            .filter(Boolean)
            .join(' · '),
        };
      }
      if (state.editStop) {
        return {
          icon: 'debug-pause',
          title: `Stopped to edit ${commit || 'a commit'}`,
          detail: [
            state.step && state.total ? `step ${state.step} of ${state.total}` : '',
            'what you change now goes into it',
          ]
            .filter(Boolean)
            .join(' · '),
        };
      }
      return {
        icon: state.historyEdit ? 'git-pull-request-draft' : NAMES.rebase.icon,
        title: state.historyEdit
          ? `Editing history of ${state.branch ?? 'HEAD'}`
          : `Rebasing ${state.branch ?? 'HEAD'}${state.onto ? ` onto ${state.ontoRef ?? shortSha(state.onto)}` : ''}`,
        detail: [
          state.step && state.total ? `step ${state.step} of ${state.total}` : '',
          commit ? `at ${commit}` : '',
        ]
          .filter(Boolean)
          .join(' · '),
      };
    case 'cherry-pick':
      return {
        icon: 'git-commit',
        title: `Cherry-picking${state.branch ? ` onto ${state.branch}` : ''}`,
        detail: commit,
      };
    case 'revert':
      return { icon: NAMES.revert.icon, title: 'Reverting', detail: commit };
    case 'am':
      return {
        icon: 'mail',
        title: 'Applying patches',
        detail:
          [
            state.step ? `patch ${state.step} of ${state.total}` : '',
            state.commitSubject ? `“${state.commitSubject}”` : '',
          ]
            .filter(Boolean)
            .join(' · ') || undefined,
      };
    case 'bisect': {
      const bisect = state.bisect;
      if (bisect?.firstBad) {
        return {
          icon: 'pass-filled',
          title: 'Found the first bad commit',
          detail: `${shortSha(bisect.firstBad)}${bisect.firstBadSubject ? ` “${bisect.firstBadSubject}”` : ''}`,
        };
      }
      return {
        icon: 'search',
        // A command deciding it is named: it goes on by itself.
        title: bisect?.running ? `Bisecting with ${quoted(bisect.running.command, 60)}` : 'Bisecting',
        detail: bisect
          ? [
              `${bisect.remaining} suspect${bisect.remaining === 1 ? '' : 's'}`,
              `~${bisect.steps} more test${bisect.steps === 1 ? '' : 's'}`,
              bisect.current
                ? `testing ${shortSha(bisect.current)}${bisect.currentSubject ? ` “${bisect.currentSubject}”` : ''}`
                : '',
            ]
              .filter(Boolean)
              .join(' · ')
          : undefined,
      };
    }
    case undefined:
      // Nothing of git's is in progress: changes were applied, and some did not fit.
      return {
        icon: 'warning',
        title:
          state.applied === 'stash'
            ? 'The stash you applied conflicts'
            : state.applied === 'carried'
              ? 'The changes you brought along conflict'
              : 'Applied changes conflict',
        detail: state.branch ? `with ${state.branch}` : undefined,
      };
    default:
      return { icon: 'info', title: 'Operation in progress' };
  }
}

/** How many conflicts are open, and of how many once some are settled. */
function conflictCount({ conflicts, files }: OpState): string {
  const total = files?.length ?? 0;
  return total > conflicts.length
    ? `${conflicts.length} of ${total} conflicts left`
    : `${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'}`;
}

/**
 * Sides of a conflict in plain words, named by what they are — a branch, or the commit being
 * applied by its subject: never "ours/theirs", which flip meaning in a rebase.
 */
export function sideLabels(state: OpState): ConflictSides {
  const named = nameSides(state);
  const short = (label: string) => label.replace(/^(?:Keep|Use) /, '');
  const current = short(named.current);
  const incoming = short(named.incoming);
  const version = (name: string) =>
    name === 'your changes'
      ? 'your version'
      : name.startsWith('“')
        ? `the version of ${name}`
        : `${name}’s version`;
  return {
    ...named,
    currentShort: current === 'current' ? 'the current branch' : current,
    incomingShort: incoming === 'incoming' ? 'the incoming side' : incoming,
    currentVersion: current === 'current' ? 'the current version' : version(current),
    incomingVersion: incoming === 'incoming' ? 'the incoming version' : version(incoming),
  };
}

/** The buttons, and what each side is. */
function nameSides(
  state: OpState,
): Omit<ConflictSides, 'currentShort' | 'incomingShort' | 'currentVersion' | 'incomingVersion'> {
  const subject = state.commitSubject ? ` “${state.commitSubject}”` : '';
  // The commit being applied, as a button names it: its subject, else its short name.
  const applied = quoted(state.commitSubject) ?? (shortSha(state.commit) || undefined);
  if (state.kind === 'rebase') {
    // A history edit replays the branch's own commits onto the history edited so far.
    const branch = state.branch ?? 'HEAD';
    const onto = state.historyEdit ? `${branch} as edited so far` : (state.ontoRef ?? 'upstream');
    const replayed = shortSha(state.commit) || 'replayed';
    return {
      current: `Keep ${state.historyEdit ? branch : onto}`,
      incoming: `Use ${applied ?? 'the replayed commit'}`,
      currentName: state.historyEdit ? `${branch} (edited so far)` : onto,
      incomingName: `${replayed}${subject}`,
      currentTitle: state.historyEdit
        ? `The version in ${onto}, before this commit`
        : `The version in ${onto}, which the commits are replayed onto`,
      incomingTitle: `The version in ${shortSha(state.commit) || 'the commit being replayed'}${subject}`,
    };
  }
  if (!state.kind) {
    const incoming =
      state.applied === 'stash' ? 'the stash' : state.applied === 'carried' ? 'your changes' : 'incoming';
    return {
      current: `Keep ${state.branch ?? 'current'}`,
      incoming: `Use ${incoming}`,
      currentName: state.branch ?? 'Current',
      incomingName: `${incoming.charAt(0).toUpperCase()}${incoming.slice(1)}`,
      currentTitle: `The version in ${state.branch ?? 'the current branch'}, before the changes were applied`,
      incomingTitle: `The version ${
        state.applied === 'stash'
          ? 'in the stash'
          : state.applied === 'carried'
            ? 'you brought along'
            : 'in the applied changes'
      }`,
    };
  }
  const incomingName = state.incomingRef ?? (shortSha(state.commit) || 'incoming');
  const what =
    state.kind === 'revert'
      ? 'the revert'
      : state.kind === 'cherry-pick'
        ? `the picked commit ${shortSha(state.commit)}${subject}`
        : `${incomingName}${state.incomingRef && state.commit ? ` (${shortSha(state.commit)})` : ''}`;
  return {
    current: `Keep ${state.branch ?? 'current'}`,
    incoming:
      state.kind === 'revert'
        ? 'Use the revert'
        : state.kind === 'cherry-pick'
          ? `Use ${applied ?? 'the picked commit'}`
          : `Use ${state.incomingRef ?? applied ?? 'incoming'}`,
    currentName: state.branch ?? 'Current',
    incomingName:
      state.kind === 'revert'
        ? `Revert of ${shortSha(state.commit)}${subject}`
        : state.kind === 'cherry-pick'
          ? `${shortSha(state.commit)}${subject}`
          : incomingName,
    currentTitle: `The version in ${state.branch ?? 'the current branch'} (HEAD)`,
    incomingTitle: `The version from ${what}`,
  };
}

// The toolbar and file actions each wrap in narrow panels. Leave room for history
// by showing one view at a time when the full inline banner would crowd it out.
function useConflictView(stop: string | undefined) {
  const [query] = useState(() =>
    matchMedia('(max-height: 340px), (max-width: 640px) and (max-height: 440px)'),
  );
  const [short, setShort] = useState(query.matches);
  useEffect(() => {
    const update = () => setShort(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);

  // Open the list once per stop. Resolving a file or refreshing the operation
  // must not take the user back from the graph or another tab.
  const tab = useApp((s) => s.tabs.activeTabId);
  const kind = useApp((s) => s.tabs.tabs.find((t) => t.id === s.tabs.activeTabId)?.kind);
  const [view, setView] = useState({ stop, tab, files: true });
  if (view.stop !== stop) setView({ stop, tab, files: true });
  else if (view.tab !== tab) setView({ stop, tab, files: false });
  const compact = short && !!stop;
  return {
    compact,
    showFiles: !compact || view.files,
    backLabel: kind === 'log' || kind === 'repos' ? 'Back to graph' : 'Back to view',
    toggle: () => setView({ stop, tab, files: !view.files }),
  };
}

/** Shown while git is stopped in a merge, rebase, cherry-pick…: progress, conflicts, next steps. */
export function OpBanner() {
  const host = useHost();
  const state = useOperations((s) => s.opState);
  const repoId = useApp((s) => s.activeRepoId);
  // While Lanefold itself runs the operation, git's state files are only mid-flight: but for a
  // command deciding a bisect, which goes from commit to commit until it is through or stopped.
  const files = state?.files?.length ?? 0;
  const visible =
    !!repoId && (state?.kind ? !state.running || !!state.bisect?.running : files > 0 && !state?.running);
  // One step at a time: a second click while the first runs does nothing.
  const starting = useOperations((s) => !!s.starting || !!s.running);

  // A commit just taken apart: its changes come into view (the files to stage, the commit box).
  const splitting = state?.split?.opened ? state.split.commit : undefined;
  useEffect(() => {
    if (splitting && repoId) showSplitChanges(repoId, splitting);
  }, [splitting, repoId]);

  // A new stop (conflicts, say) takes focus when nothing else has it: after the history editor
  // or a sheet that started it closes, focus would otherwise fall to the page. So does the way on
  // once the last file is settled (its button, which had focus, is gone), and the way to stop a
  // command that started deciding a bisect (the button that started it is gone too).
  const bannerRef = useRef<HTMLElement>(null);
  const { compact, showFiles, backLabel, toggle } = useConflictView(
    visible && state && files > 0
      ? `${repoId}:${state.kind}:${state.commit ?? ''}:${state.step ?? ''}`
      : undefined,
  );
  const viewButton = useRef<HTMLButtonElement>(null);
  const stop =
    visible && state
      ? `${state.kind}:${state.commit ?? ''}:${state.step ?? ''}:${state.conflicts.length}:${state.bisect?.running ? 'deciding' : ''}`
      : undefined;
  useEffect(() => {
    if (!stop) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      const openingFiles = showFiles && active === viewButton.current;
      if (active && active !== document.body && !openingFiles) return;
      const banner = bannerRef.current;
      const target =
        banner?.querySelector<HTMLElement>(
          '[data-path]:not([data-settled]) :is([data-conflict-file], button):enabled',
        ) ??
        banner?.querySelector<HTMLElement>('[data-way-on]:enabled') ??
        banner?.querySelector<HTMLElement>('button:not(:disabled)') ??
        banner;
      target?.focus({ preventScroll: !compact });
    });
    return () => cancelAnimationFrame(frame);
  }, [stop, showFiles, compact]);

  // One side for all, held up by files that were edited since git stopped: asked about first,
  // until one of them is settled.
  const [asked, setAsked] = useState<AskedSide>();
  if (asked && !asked.edited.every((path) => state?.conflicts.includes(path))) setAsked(undefined);

  return (
    <AnimatePresence initial={false}>
      {visible && state ? (
        <motion.section
          ref={bannerRef}
          tabIndex={-1}
          className={styles.banner}
          data-conflicts={compact ? (showFiles ? 'list' : 'graph') : undefined}
          aria-label="Operation in progress"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 420, damping: 40 }}
          // Held down, a key presses once: the focus goes on from file to file, and to Continue.
          onKeyDown={(event) => {
            if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
          }}
        >
          {(() => {
            const { icon, title, detail } = describeOperation(state);
            const sides = sideLabels(state);
            const conflicts = state.conflicts;
            const take = async (choice: Omit<AskedSide, 'edited'>, edited?: 'ask' | 'leave') =>
              setAsked(await takeForAll(repoId!, choice, sides, edited));
            const takeOneSide = (className: string) => (
              <TakeOneSide
                state={state}
                sides={sides}
                className={className}
                onTake={(side, paths) => void take({ side, paths }, 'ask')}
              />
            );
            // Splitting: Continue commits what is left of the commit (it amends nothing).
            const split = conflicts.length === 0 ? state.split : undefined;
            // A step git could not carry out (a file it could not write): Retry runs it again.
            const failedStep = conflicts.length === 0 ? state.failedStep : undefined;
            // A command run after a commit (`exec`) failed: fix the commit and run it again, or
            // go on without it there.
            const failedExec = conflicts.length === 0 && !failedStep ? state.failedExec : undefined;
            // Taken apart, no part committed yet: committing a part is the way on; Continue now
            // would end the split with the commit as it was.
            const firstPart = !!split?.opened && split.parts.length === 0;
            const amend =
              !split?.opened &&
              state.editStop &&
              !state.cancelsOut &&
              !!state.changes &&
              state.changes.staged + state.changes.unstaged > 0;
            // `git am` (without --3way) stops with nothing applied when a patch does not fit.
            const notApplied = patchNotApplied(state);
            // A command is deciding the bisect right now: it can only be stopped.
            const deciding = state.kind === 'bisect' ? state.bisect?.running : undefined;
            return (
              <div className={styles.inner}>
                <div className={styles.head}>
                  {/* The icon stays with the title, which wraps when it is long. */}
                  <span
                    className={styles.what}
                    title={compact ? [title, detail].filter(Boolean).join('\n') : undefined}
                  >
                    <Icon name={icon} className={styles.icon} />
                    <strong>{title}</strong>
                  </span>
                  {detail && !compact ? <span className={styles.detail}>{detail}</span> : null}
                  {files > 0 ? (
                    <span className="visually-hidden" aria-live="polite">
                      {conflicts.length > 0 ? `${conflictCount(state)}.` : 'All conflicts are settled.'}
                    </span>
                  ) : null}
                  {conflicts.length > 0 ? (
                    <span className={styles.count} aria-hidden={files > 0}>
                      {conflictCount(state)}
                    </span>
                  ) : !state.kind ? (
                    <span className={styles.ready}>
                      <Icon name="pass" /> all settled
                    </span>
                  ) : notApplied ? (
                    <span
                      className={styles.count}
                      title="Git could not apply this patch. Apply its changes by hand and stage them, then continue, or skip it."
                    >
                      did not apply
                    </span>
                  ) : failedStep ? (
                    <span className={styles.count}>could not apply</span>
                  ) : failedExec ? (
                    <span className={styles.count}>command failed</span>
                  ) : deciding ? (
                    <span className={styles.busy} title={deciding.command}>
                      <Icon name="loading" spin /> running
                    </span>
                  ) : state.kind !== 'bisect' && !state.editStop && !split ? (
                    <span className={styles.ready}>
                      <Icon name="pass" /> ready to continue
                    </span>
                  ) : null}
                  {!compact && <span className={styles.spacer} />}
                  {/* The buttons stay together: at the end of the line, or on a line of their own. */}
                  <span className={styles.actions}>
                    {compact && (
                      <button type="button" className={styles.secondary} ref={viewButton} onClick={toggle}>
                        {showFiles ? (
                          <>
                            <Icon name="arrow-left" /> {backLabel}
                          </>
                        ) : (
                          <>
                            Open conflicts <Icon name="chevron-right" />
                          </>
                        )}
                      </button>
                    )}
                    {compact ? null : takeOneSide(styles.secondary)}
                    {state.kind ? null : (
                      <button
                        type="button"
                        data-way-on
                        className={styles.primary}
                        disabled={conflicts.length > 0}
                        title={
                          conflicts.length > 0
                            ? 'Resolve the conflicts first'
                            : 'Close this list: the files stay as they are, staged'
                        }
                        onClick={() =>
                          void onConflicts(repoId!, [], 'Could not close the list', () =>
                            host.rpc.call('conflict.done', { repoId: repoId! }),
                          )
                        }
                      >
                        Done
                      </button>
                    )}
                    {split && !split.opened ? (
                      <button
                        type="button"
                        className={styles.primary}
                        disabled={starting}
                        title="Put its changes back in the working tree, uncommitted, to commit them in parts"
                        onClick={() => void runOperation({ kind: 'startSplit' })}
                      >
                        <Icon name="split-vertical" /> Split
                      </button>
                    ) : null}
                    {firstPart && repoId ? (
                      <button
                        type="button"
                        className={styles.primary}
                        disabled={starting}
                        title="Stage the changes that belong in the first part, then write its message and commit"
                        onClick={() => showSplitChanges(repoId, split!.commit, 'commitBox')}
                      >
                        <Icon name="git-commit" /> Commit part 1…
                      </button>
                    ) : null}
                    {state.kind && state.kind !== 'bisect' ? (
                      <button
                        type="button"
                        data-way-on
                        className={(split && !split.opened) || firstPart ? styles.secondary : styles.primary}
                        disabled={conflicts.length > 0 || notApplied || starting}
                        title={
                          conflicts.length > 0
                            ? 'Resolve the conflicts first'
                            : notApplied
                              ? 'Apply the patch’s changes and stage them first (or skip it)'
                              : failedStep
                                ? 'Run the step again: what it left half-done is put back first'
                                : failedExec
                                  ? failedExec.rescheduled
                                    ? 'Run the command again, and go on when it passes. What you changed since goes into the commit it ran after'
                                    : 'Go on with the next step'
                                  : firstPart
                                    ? 'No part is committed yet: continuing keeps the commit whole'
                                    : split?.opened
                                      ? 'Commit what is left with the original message and author, then go on'
                                      : split
                                        ? 'Keep it whole and go on'
                                        : state.cancelsOut
                                          ? 'Leave an empty commit there and go on'
                                          : undefined
                        }
                        // Before any part, ending the split is reviewed first (it keeps the commit whole).
                        onClick={() => void runOperation({ kind: 'continue' }, { review: firstPart })}
                      >
                        {failedStep
                          ? 'Retry'
                          : failedExec?.rescheduled
                            ? 'Run again'
                            : amend
                              ? 'Amend & continue'
                              : 'Continue'}
                      </button>
                    ) : null}
                    {/* A command that will not run again has nothing to skip: Continue goes on. */}
                    {(state.kind === 'rebase' &&
                      (!state.editStop || state.cancelsOut) &&
                      (!failedExec || failedExec.rescheduled)) ||
                    state.kind === 'cherry-pick' ||
                    state.kind === 'revert' ||
                    state.kind === 'am' ? (
                      <button
                        type="button"
                        className={styles.secondary}
                        disabled={starting}
                        title={
                          failedExec
                            ? 'Leave the command out for this commit and go on'
                            : state.cancelsOut
                              ? 'Leave this commit out and go on: the one below it stays as it is'
                              : undefined
                        }
                        onClick={() => void runOperation({ kind: 'skip' }, { review: true })}
                      >
                        {failedExec ? 'Go on without it' : 'Skip'}
                      </button>
                    ) : null}
                    {deciding ? (
                      <button
                        type="button"
                        className={styles.primary}
                        title="Stop the command, and the programs it started: the bisect stays in progress at the commit it was testing"
                        onClick={() => void stopDeciding(repoId)}
                      >
                        <Icon name="debug-stop" /> Stop the command
                      </button>
                    ) : null}
                    {state.kind === 'bisect' && !state.bisect?.firstBad && !deciding ? (
                      <>
                        <button
                          type="button"
                          className={styles.primary}
                          title="The checked-out commit does not have the problem (git bisect good)"
                          disabled={starting}
                          onClick={() => void runOperation({ kind: 'bisectMark', verdict: 'good' })}
                        >
                          <Icon name="pass" /> Good
                        </button>
                        <button
                          type="button"
                          className={styles.primary}
                          title="The checked-out commit has the problem (git bisect bad)"
                          disabled={starting}
                          onClick={() => void runOperation({ kind: 'bisectMark', verdict: 'bad' })}
                        >
                          <Icon name="error" /> Bad
                        </button>
                        <button
                          type="button"
                          className={styles.secondary}
                          title="This commit cannot be tested: try another (git bisect skip)"
                          disabled={starting}
                          onClick={() => void runOperation({ kind: 'bisectMark', verdict: 'skip' })}
                        >
                          Skip
                        </button>
                        <button
                          type="button"
                          className={styles.secondary}
                          title="Have a command test the commits and mark them, until the first bad one is found (git bisect run)"
                          disabled={starting}
                          onClick={() => void runOperation({ kind: 'bisectRun', command: '' })}
                        >
                          <Icon name="terminal" /> Run a command to decide…
                        </button>
                      </>
                    ) : null}
                    {state.kind === 'bisect' && state.bisect?.firstBad ? (
                      <button
                        type="button"
                        className={styles.primary}
                        onClick={() => repoId && showInLog(repoId, state.bisect!.firstBad!)}
                      >
                        Show it
                      </button>
                    ) : null}
                    {/* The command is stopped first: the bisect is then stopped like any other. */}
                    {deciding || !state.kind ? null : (
                      <button
                        type="button"
                        className={styles.secondary}
                        title={
                          state.kind === 'bisect'
                            ? 'Go back to where the bisect started (git bisect reset)'
                            : undefined
                        }
                        disabled={starting}
                        onClick={() => void runOperation({ kind: 'abort' }, { review: conflicts.length > 0 })}
                      >
                        {state.kind === 'bisect'
                          ? 'Stop bisecting'
                          : compact
                            ? `Abort ${state.kind === 'am' ? 'git am' : state.kind}`
                            : 'Abort'}
                      </button>
                    )}
                  </span>
                </div>
                {failedStep ? (
                  <p className={styles.reason}>
                    <Icon name="warning" className={styles.conflictIcon} />
                    <span>
                      {failedStep.reason ??
                        `Git could not apply ${shortSha(failedStep.commit)}. The Git Console shows what it printed.`}
                    </span>
                  </p>
                ) : null}
                {failedExec ? (
                  <p className={styles.reason}>
                    <Icon name="warning" className={styles.conflictIcon} />
                    <span>
                      <code>{failedExec.command}</code> failed
                      {failedExec.commit
                        ? ` after ${shortSha(failedExec.commit)}${failedExec.subject ? ` “${failedExec.subject}”` : ''}`
                        : ''}
                      . Fix the commit and run it again, or go on without it here. The Git Console shows what
                      it printed.
                    </span>
                  </p>
                ) : null}
                {split ? <SplitNote state={state} split={split} repoId={repoId} /> : null}
                {asked && showFiles ? (
                  <EditedFilesQuestion
                    edited={asked.edited}
                    total={asked.paths.length}
                    version={asked.side === 'ours' ? sides.currentVersion : sides.incomingVersion}
                    onAll={() => void take(asked)}
                    onOthers={() => void take(asked, 'leave')}
                    onCancel={() => setAsked(undefined)}
                  />
                ) : null}
                {files > 0 && showFiles ? (
                  <div className={styles.files} data-conflict-list>
                    {/* A short panel has no room for it above: it scrolls with the files. */}
                    {compact && conflicts.length > 1 ? (
                      <div className={styles.all}>{takeOneSide(styles.small)}</div>
                    ) : null}
                    <ConflictFiles repoId={repoId!} state={state} sides={sides} />
                  </div>
                ) : null}
              </div>
            );
          })()}
        </motion.section>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * Shows the uncommitted changes of a commit being split where its parts are made: their row
 * selected in a log tab, the details pane open on the files to stage and the commit box (it
 * opens if it was closed). 'commitBox' also puts the cursor in that box, for the next part.
 */
function showSplitChanges(repoId: string, commit: string, show: RevealShow = 'details'): void {
  // The uncommitted changes are the row with the all-zero ID.
  showInLog(repoId, '0'.repeat(commit.length), show);
}

/** While a commit is split: what to do, and the parts committed so far (each shown in the graph on click). */
function SplitNote({
  state,
  split,
  repoId,
}: {
  state: OpState;
  split: SplitState;
  repoId: string | undefined;
}) {
  return (
    <div className={styles.split}>
      <p className={styles.note}>
        {split.opened
          ? 'Its changes are uncommitted now. Stage part of them and commit; repeat as needed. Continue commits whatever is left with the original message and author.'
          : state.editStop
            ? 'It is still whole. Split puts its changes back in the working tree, uncommitted, to commit them in parts; Continue keeps it whole.'
            : 'Its conflicts are resolved. Split puts the result back in the working tree, uncommitted, to commit it in parts; Continue keeps it whole.'}
        {split.opened && repoId ? (
          <>
            {' '}
            <button
              type="button"
              className={styles.show}
              onClick={() => showSplitChanges(repoId, split.commit)}
            >
              Show the changes
            </button>
          </>
        ) : null}
      </p>
      {split.parts.length > 0 ? (
        <ol className={styles.parts} aria-label="Parts committed so far">
          {split.parts.map((part, index) => (
            <li key={part.sha}>
              <button
                type="button"
                className={styles.part}
                title="Show it in the graph"
                onClick={() => repoId && showInLog(repoId, part.sha)}
              >
                <span className={styles.partIndex}>{index + 1}</span>
                <code className={styles.partSha}>{shortSha(part.sha)}</code>
                <span className={styles.partSubject}>{part.subject}</span>
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
