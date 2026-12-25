import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { viewShowsWorkingTree } from '../../../shared/models';
import type { OpState, SplitState } from '../../../shared/operations';
import { Icon } from '../../components/Icon';
import { NAMES } from '../../components/names';
import { shortSha } from '../../graph/format';
import { useHost } from '../../hostContext';
import { runOperation, stopDeciding, useOperations } from '../../state/operations';
import type { RevealShow } from '../../state/reveal';
import { useChangesShown } from '../../state/changesShown';
import { continueWith, forgetMergeMessage, useMergeMessage } from '../../state/mergeMessage';
import { showInLog, useApp } from '../../state/store';
import { openMenu } from '../../components/Menu';
import { count, markAllResolved, onConflicts, takeForAll, type AskedSide } from './conflictActions';
import { onlyToConfirm, resolveAllEntries } from './conflictMenu';
import { quoted, sideLabels } from './conflictSides';
import { EditedFilesQuestion } from './ConflictsLeft';
import styles from './OpBanner.module.css';

/** A patch git stopped at without applying any of it (nothing staged, no conflicts). */
export function patchNotApplied(state: OpState): boolean {
  return state.kind === 'am' && state.conflicts.length === 0 && (state.changes?.staged ?? 0) === 0;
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

/** How far the files git stopped on are: how many are to resolve, resolved, or only to confirm. */
function progressText({ conflicts, files = [] }: OpState): string {
  if (conflicts.length === 0) return 'all resolved';
  const open = files.filter((file) => !file.settled);
  if (open.length > 0 && open.every(onlyToConfirm)) return `${open.length} to confirm`;
  return files.length > conflicts.length
    ? `${files.length - conflicts.length} of ${files.length} resolved`
    : `${count(conflicts.length, 'file')} to resolve`;
}

/** The files git stopped on, among the uncommitted changes in a log tab. */
function showConflicts(repoId: string, state: OpState, show: RevealShow = 'conflicts'): void {
  const id = state.commit ?? useApp.getState().heads[repoId]?.sha;
  showInLog(repoId, '0'.repeat(id?.length ?? 40), show);
}

/** True once `on` has been for a moment: what is about to be on screen anyway is not offered. */
function useLasting(on: boolean): boolean {
  const [lasting, setLasting] = useState(false);
  if (!on && lasting) setLasting(false);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setLasting(true), 400);
    return () => clearTimeout(timer);
  }, [on]);
  return on && lasting;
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

  // The files git stopped on are among the uncommitted changes: they come into view once for each
  // stop, where a log is in front. In another tab the banner has the way there.
  const inLog = useApp((s) => {
    const tab = s.tabs.tabs.find(({ id }) => id === s.tabs.activeTabId);
    return (
      s.tabsRepoId === s.activeRepoId && tab?.kind === 'log' && !!tab.view && viewShowsWorkingTree(tab.view)
    );
  });
  const filesOf =
    visible && state && files > 0
      ? `${repoId}:${state.kind}:${state.commit ?? ''}:${state.step ?? ''}`
      : undefined;
  const shownFor = useRef<string>(undefined);
  useEffect(() => {
    if (!filesOf) shownFor.current = undefined;
    else if (inLog && shownFor.current !== filesOf) {
      shownFor.current = filesOf;
      showConflicts(repoId!, state!, 'stopped');
    }
  }, [filesOf, inLog, repoId, state]);
  const filesShown = useChangesShown(repoId);
  const filesAway = useLasting(files > 0 && !filesShown);

  // The merge is over: what was written for it goes with it.
  const mergeMessage = useMergeMessage(repoId ?? '', state ?? { conflicts: [] });
  const over = !!state && !state.running && state.kind !== 'merge';
  useEffect(() => {
    if (over && repoId) forgetMergeMessage(repoId);
  }, [over, repoId]);

  // A new stop (conflicts, say) takes focus when nothing else has it: after the history editor
  // or a sheet that started it closes, focus would otherwise fall to the page. So does the way on
  // once the last file is settled (its button, which had focus, is gone), and the way to stop a
  // command that started deciding a bisect (the button that started it is gone too).
  const bannerRef = useRef<HTMLElement>(null);
  const open = state?.conflicts.length ?? 0;
  const stop =
    visible && state
      ? `${state.kind}:${state.commit ?? ''}:${state.step ?? ''}:${state.conflicts.length}:${state.bisect?.running ? 'deciding' : ''}`
      : undefined;
  useEffect(() => {
    if (!stop) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      // The files that come into view take it themselves.
      if ((active && active !== document.body) || (inLog && open > 0)) return;
      const banner = bannerRef.current;
      const target =
        [...document.querySelectorAll<HTMLElement>('[data-way-on]:enabled')].find((button) =>
          button.checkVisibility(),
        ) ??
        banner?.querySelector<HTMLElement>('button:not(:disabled)') ??
        banner;
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [stop, inLog, open]);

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
          data-files={files > 0 ? '' : undefined}
          data-away={filesAway ? '' : undefined}
          aria-label="Operation in progress"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 420, damping: 40 }}
          // Held down, a key presses once: the focus goes on from the files to Continue.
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
            // Nothing is left to resolve in any of them: one button says so for all.
            const unsettled = state.files?.filter((file) => !file.settled) ?? [];
            const toConfirm = unsettled.every(onlyToConfirm) ? unsettled.map((file) => file.path) : [];
            // The step is concluded where its files (and a merge's message) are, while they show.
            const concludedThere = filesShown && (files > 0 || state.kind === 'merge');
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
                  <span className={styles.what} title={[title, detail].filter(Boolean).join('\n')}>
                    <Icon name={icon} className={styles.icon} />
                    <strong>{title}</strong>
                  </span>
                  {detail ? <span className={styles.detail}>{detail}</span> : null}
                  {files > 0 ? (
                    <span className="visually-hidden" aria-live="polite">
                      {`${progressText(state)}.`}
                    </span>
                  ) : null}
                  {conflicts.length > 0 ? (
                    <span
                      className={[styles.count, toConfirm.length > 0 ? styles.calm : ''].join(' ')}
                      aria-hidden={files > 0}
                    >
                      {progressText(state)}
                    </span>
                  ) : files > 0 ? (
                    <span className={styles.ready} aria-hidden>
                      <Icon name="pass" /> {progressText(state)}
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
                      <Icon name="pass" /> ready to {state.kind === 'merge' ? 'conclude' : 'continue'}
                    </span>
                  ) : null}
                  <span className={styles.spacer} />
                  {/* The buttons stay together: at the end of the line, or on a line of their own. */}
                  <span className={styles.actions}>
                    {filesAway ? (
                      <button
                        type="button"
                        className={styles.secondary}
                        onClick={() => showConflicts(repoId!, state)}
                      >
                        Show conflicts
                      </button>
                    ) : null}
                    {toConfirm.length > 1 ? (
                      <button
                        type="button"
                        className={`${styles.primary} ${styles.all}`}
                        disabled={starting}
                        title="No conflicts are left in them: stage them as they are now"
                        onClick={() => void markAllResolved(repoId!, toConfirm)}
                      >
                        <Icon name="check" /> Mark all {toConfirm.length} resolved
                      </button>
                    ) : conflicts.length > 1 ? (
                      <button
                        type="button"
                        className={`${styles.secondary} ${styles.all}`}
                        aria-haspopup="menu"
                        data-lf-about="[data-conflict-list] > li:not([data-settled])"
                        onClick={(event) =>
                          openMenu(
                            event.currentTarget,
                            resolveAllEntries(
                              state,
                              sides,
                              (side, paths) => void take({ side, paths }, 'ask'),
                              (paths) => void markAllResolved(repoId!, paths),
                            ),
                          )
                        }
                      >
                        Resolve all <Icon name="chevron-down" />
                      </button>
                    ) : null}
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
                    {state.kind &&
                    state.kind !== 'bisect' &&
                    // Until the files are resolved there is no going on.
                    conflicts.length === 0 &&
                    !concludedThere ? (
                      <button
                        type="button"
                        data-way-on
                        className={(split && !split.opened) || firstPart ? styles.secondary : styles.primary}
                        disabled={notApplied || starting}
                        title={
                          state.kind === 'merge'
                            ? `Commit the merge: “${(mergeMessage.trim() || (state.message ?? '')).split('\n')[0]}”`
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
                        onClick={() => void runOperation(continueWith(repoId!, state), { review: firstPart })}
                      >
                        {failedStep
                          ? 'Retry'
                          : failedExec?.rescheduled
                            ? 'Run again'
                            : amend
                              ? 'Amend & continue'
                              : state.kind === 'merge'
                                ? 'Conclude merge'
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
                        {state.kind === 'bisect' ? 'Stop bisecting' : 'Abort'}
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
                {asked ? (
                  <EditedFilesQuestion
                    edited={asked.edited}
                    total={asked.paths.length}
                    version={asked.side === 'ours' ? sides.currentVersion : sides.incomingVersion}
                    onAll={() => void take(asked)}
                    onOthers={() => void take(asked, 'leave')}
                    onCancel={() => setAsked(undefined)}
                  />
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
