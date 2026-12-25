import { canRequestConfirmation, type SheetState } from './operationSheet';
import { create } from 'zustand';
import { isReadOnlyGitCommand, parseCommandLine } from '../../shared/commandLine';
import type {
  CheckoutReview,
  Operation,
  OperationPlan,
  OperationResult,
  OpState,
  UndoInfo,
} from '../../shared/operations';
import { errorText } from '../bridge/errorText';
import { dismissInactiveRepoToasts, setToastsAside, toast, type ToastKind } from '../components/Toast';
import { showFetched } from './fetched';
import { fetchingIn, noteFetching } from './fetching';
import { fetchTitle } from './fetchText';
import { hostRpc, useApp } from './store';
import { noteCommand, noteRebase, primeRebaseMemory, withRebaseMemory } from './rebaseMemory';
import { reviewFirstAsked } from './reviewFirst';
import { compareWithBefore } from './rewriteCompare';

interface OperationsStore {
  readonly comparison?: { repoId: string; review: CheckoutReview };
  readonly sheet?: SheetState;
  readonly undo: UndoInfo;
  readonly opState?: OpState;
  /** The operation being run right now (for progress on the buttons that started it). */
  readonly running?: Operation['kind'];
  /** An operation is being planned or run: buttons that start one wait. */
  readonly starting?: boolean;
  /** A command typed in the console is running: its input line waits for it. */
  readonly typed?: boolean;
}

export const useOperations = create<OperationsStore>(() => ({ undo: {} }));

/** Operations that need input in the sheet before they can run. */
const FORM_KINDS = new Set<Operation['kind']>([
  'createBranch',
  'setIdentity',
  'createTag',
  'renameBranch',
  'reset',
  'merge',
  'stashPush',
  // Always reviewed: what is no longer tracked, and what a clean deletes, is listed first.
  'stopTracking',
  'clean',
  'stashBranch',
  'bisectStart',
  'bisectRun',
  'addWorktree',
  'applyPatch',
  'addRemote',
  'renameRemote',
  'setRemoteUrl',
  'chooseFetched',
  'addSubmodule',
]);

/** Whether an operation needs input in the sheet first: by its kind, or a push that asks where to. */
const needsForm = (operation: Operation) =>
  FORM_KINDS.has(operation.kind) || (operation.kind === 'push' && operation.to !== undefined);

/** Repositories with an operation being planned or run from a button (one at a time). */
const inFlight = new Set<string>();

function setInFlight(repoId: string, on: boolean): void {
  if (on) inFlight.add(repoId);
  else inFlight.delete(repoId);
  useOperations.setState({ starting: inFlight.size > 0 });
}

/** Runs `op.execute`, marking the operation as running meanwhile. */
async function execute(repoId: string, planId: string, kind: Operation['kind']) {
  useOperations.setState({ running: kind });
  try {
    return await hostRpc().call('op.execute', { repoId, planId });
  } finally {
    useOperations.setState({ running: undefined });
  }
}

export async function compareSavedFiles(repoId: string, entryId: string) {
  try {
    const review = await hostRpc().call('op.checkoutReview', { repoId, entryId });
    if (activeRepo() === repoId && !useOperations.getState().sheet)
      useOperations.setState({ comparison: { repoId, review } });
  } catch (error) {
    toast('Could not compare saved files', { kind: 'error', repoId, detail: errorText(error) });
  }
}

function activeRepo(): string | undefined {
  return useApp.getState().activeRepoId;
}

/** A background result should identify its repository and never open a sheet over another one. */
function repositoryNotice(
  repoId: string,
  message: string,
  detail: string,
  kind: ToastKind = 'info',
  undoId?: string,
) {
  const repo = useApp.getState().repos.find((item) => item.id === repoId);
  toast(`${repo?.name ?? repoId} · ${message}`, {
    kind,
    detail,
    group: 'operation',
    durationMs: 12000,
    action:
      repo && activeRepo() !== repoId
        ? { label: `Open ${repo.name}`, run: () => useApp.getState().selectRepo(repoId) }
        : undefined,
    secondary: undoId ? { label: 'Undo', run: () => void undo(undoId, repoId) } : undefined,
  });
}

function commitStopped(repoId: string) {
  repositoryNotice(
    repoId,
    'Commit stopped',
    'Repository changed. Your draft and staged files are still there.',
  );
}

/** Continue only the commit just made. With no destination, keep the existing Add remote review. */
export function pushCommitted(repoId: string, branch: string | undefined, result: OperationResult): void {
  const after = result.entry?.after;
  if (!branch || !after?.head || after.branch !== branch || !result.pushDestination) {
    if (
      result.pushDestination === null &&
      activeRepo() === repoId &&
      !useOperations.getState().sheet &&
      after?.branch === branch
    ) {
      void runOperation({ kind: 'push', branch }, { review: true, repoId });
    } else {
      repositoryNotice(
        repoId,
        'Committed locally',
        'Review the branch and destination before pushing.',
        'info',
        result.entry?.id,
      );
    }
    return;
  }
  void runOperation(
    { kind: 'push', branch, afterCommit: { head: after.head, destination: result.pushDestination } },
    { repoId },
  );
}

function needsDestinationReview(plan: OperationPlan): boolean {
  const destinations = plan.pushDestinations;
  return !!destinations && (destinations.urls.length > 1 || destinations.separate);
}

/** Whether a plan should be reviewed before running, per the `lanefold.confirm` setting. */
function needsReview(plan: OperationPlan): boolean {
  // (A push that has to replace commits, or to pull them first, and a switch with changes in its
  // way: what to do is chosen there.)
  if (plan.blocked || plan.diverged || plan.yourChanges || needsDestinationReview(plan)) return true;
  if (plan.operation.kind === 'removeWorktree' && plan.operation.missing) return true;
  if (plan.operation.kind === 'push' && plan.operation.noVerify) return true;
  // A rebase that starts where Lanefold picked, not where git would: never without a look.
  if (plan.rebase?.auto) return true;
  // A pull git has no setting for, of a branch with commits of its own: how is chosen there.
  if (plan.pull?.undecided) return true;
  const confirm = useApp.getState().settings.confirm;
  if (confirm === 'always') return true;
  if (confirm === 'never') return false;
  return plan.destructive || !!plan.conflicts?.predicted;
}

function describeFailure(result: OperationResult): string | undefined {
  if (result.errorKind === 'dirtyWorkTree' || result.errorKind === 'untrackedOverwritten') {
    const files = result.files?.slice(0, 3).join(', ');
    return `Local changes would be overwritten${files ? `: ${files}` : ''}. Commit or stash them first.`;
  }
  return undefined;
}

/** Operations that can carry uncommitted changes in their way (set aside, then brought back). */
const CARRIES = new Set<Operation['kind']>(['revert', 'cherryPick']);

/** A message that starts by repeating the headline (a sync’s summary) keeps only what follows. */
function beyond(headline: string, message: string): string | undefined {
  if (!message.startsWith(headline)) return message || undefined;
  return message.slice(headline.length).replace(/^[.;:,]?\s*/, '') || undefined;
}

/** Resolves once `repoId` is the active repository (the host selects it first), or false. */
export function whenActive(repoId: string): Promise<boolean> {
  if (activeRepo() === repoId) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsubscribe();
      resolve(false);
    }, 3000);
    const unsubscribe = useApp.subscribe((state) => {
      if (state.activeRepoId !== repoId) return;
      clearTimeout(timer);
      unsubscribe();
      resolve(true);
    });
  });
}

/** Reports a result: success with Undo, conflicts, or what went wrong. */
export function report(
  result: OperationResult,
  retry?: () => void,
  repoId = activeRepo(),
  operation?: Operation,
): void {
  if (repoId && repoId !== activeRepo() && (operation?.kind === 'commit' || operation?.kind === 'push')) {
    if (result.status !== 'done') {
      repositoryNotice(repoId, `Failed: ${result.title}`, result.message, 'error');
    } else if (operation.kind === 'push') {
      repositoryNotice(
        repoId,
        result.outcome ?? result.title,
        beyond(result.outcome ?? result.title, result.message) ?? 'Push finished in the background.',
        'success',
      );
    } else if (!operation.pushFrom) {
      repositoryNotice(repoId, 'Committed locally', result.message, 'success', result.entry?.id);
    }
    return;
  }
  switch (result.status) {
    case 'done': {
      const entry = result.entry;
      if (entry?.checkoutReview && repoId && repoId === activeRepo())
        void compareSavedFiles(repoId, entry.id);
      // What was done (“Deleted branch x”), rather than what was asked for.
      const headline = result.outcome ?? result.title;
      // Undoes exactly this operation, in its repository (refused if something else was
      // journaled since).
      const undoIt = entry ? { label: 'Undo', run: () => void undo(entry.id, repoId) } : undefined;
      const followUp = (next: Operation, review = false) => {
        if (!repoId || repoId !== activeRepo()) return;
        void runOperation(next, { repoId, review });
      };
      const stale = result.errorKind === 'fileInUse' ? result.files : undefined;
      if (stale?.length) {
        if (repoId && repoId !== activeRepo()) {
          repositoryNotice(repoId, headline, result.message, 'error', entry?.id);
          break;
        }
        // Done, but files a program held open still have their old content: once it lets go,
        // they are updated like any change thrown away (Undo works meanwhile too).
        toast(headline, {
          repoId,
          kind: 'error',
          detail: result.message,
          action: {
            label: stale.length === 1 ? 'Update the file…' : 'Update the files…',
            run: () => followUp({ kind: 'discard', paths: stale }, true),
          },
          secondary:
            undoIt ?? (result.redoable ? { label: 'Redo', run: () => void redo(repoId) } : undefined),
          durationMs: 20000,
          group: 'operation',
        });
        break;
      }
      const at = result.detached;
      if (at) {
        if (repoId && repoId !== activeRepo()) {
          repositoryNotice(
            repoId,
            headline,
            'HEAD is detached. New commits won’t belong to a branch.',
            'success',
            entry?.id,
          );
          break;
        }
        // On no branch now: say what that means, and offer the branch that keeps new work.
        toast(headline, {
          repoId,
          kind: 'success',
          detail: 'You’re not on a branch now: new commits won’t belong to one.',
          action: {
            label: 'New branch here…',
            run: () => followUp({ kind: 'createBranch', name: '', at, checkout: true }),
          },
          secondary: undoIt,
          durationMs: 10000,
          group: 'operation',
        });
        break;
      }
      // Back on a branch that changes were left on: they are what comes next.
      const waiting = repoId === activeRepo() ? result.waiting : undefined;
      if (waiting) {
        const said = result.changes ? undefined : beyond(headline, result.message);
        const files = waiting.files === 1 ? '1 file' : `${waiting.files.toLocaleString()} files`;
        toast(headline, {
          repoId,
          kind: 'success',
          detail: `${said ? `${said} ` : ''}Your changes to ${files} are waiting here.`,
          action: {
            label: waiting.files === 1 ? 'Bring it back' : 'Bring them back',
            run: () => followUp({ kind: 'stashApply', stash: waiting.stash, pop: true, index: true }),
          },
          secondary: undoIt,
          durationMs: 10000,
          group: 'operation',
        });
        break;
      }
      // It replaced commits (a rebase, a history edit, an amend): what became of each, at a click.
      // A comparison is a tab of the repository on screen.
      const rewrote = undoIt && repoId === activeRepo() ? result.rewrote : undefined;
      // What came with a fetch or a pull, in the graph.
      const show =
        result.fetched && repoId === activeRepo()
          ? { label: 'Show', run: () => repoId === activeRepo() && showFetched() }
          : undefined;
      toast(headline, {
        repoId: show && !undoIt ? repoId : undefined,
        kind: 'success',
        detail: result.changes ? result.message : beyond(headline, result.message),
        changes: result.changes,
        // After an Undo, Redo takes it back; after a Redo, Undo does.
        action:
          undoIt ?? (result.redoable ? { label: 'Redo', run: () => void redo(repoId) } : undefined) ?? show,
        secondary: rewrote
          ? { label: 'Compare with before', run: () => repoId === activeRepo() && compareWithBefore(rewrote) }
          : undoIt && show,
        durationMs: rewrote ? 8000 : entry || result.redoable || show ? 6000 : undefined,
        group: 'operation',
      });
      break;
    }
    case 'conflicts':
    case 'stopped': {
      // Finished with conflicts left to resolve (a carried checkout, an applied stash): it can
      // still be undone as a whole.
      const entry = result.entry;
      toast(result.title, {
        // A step git could not carry out stops the operation too, but it is a failure.
        kind: result.errorKind ? 'error' : 'info',
        detail: result.message,
        action: entry ? { label: 'Undo', run: () => void undo(entry.id, repoId) } : undefined,
        durationMs: 8000,
        group: 'operation',
      });
      break;
    }
    case 'refused':
      toast(`Not done: ${result.title}`, {
        kind: 'error',
        detail: result.message,
        action: result.errorKind === 'stale' && retry ? { label: 'Review again', run: retry } : undefined,
        group: 'operation',
      });
      break;
    case 'failed': {
      const entry = result.entry;
      if (operation?.kind === 'push') {
        // A generic push failure might be local or remote. Show the output and let the
        // user review again without carrying over the one-off bypass or force.
        toast(`Failed: ${result.title}`, {
          kind: 'error',
          detail: result.message,
          action: {
            label: 'Review push…',
            run: () => {
              if (!repoId || repoId !== activeRepo()) {
                toast('Switch back to the original repository to review this push.');
                return;
              }
              reviewPushAgain(repoId, operation, result);
            },
          },
          secondary: { label: 'Git Console', run: () => useApp.getState().showConsole() },
          durationMs: 15000,
          group: 'operation',
        });
        break;
      }
      // A file a program held open: once it is closed, the same again (what git had written
      // is back as it was).
      const retryIt =
        result.errorKind === 'fileInUse' && operation
          ? { label: 'Retry', run: () => void runOperation(operation) }
          : undefined;
      const actions = [
        (result.errorKind === 'dirtyWorkTree' || result.errorKind === 'untrackedOverwritten') &&
        operation &&
        CARRIES.has(operation.kind) &&
        !('carry' in operation && operation.carry)
          ? {
              label: 'Carry my changes over…',
              run: () => void runOperation({ ...operation, carry: true } as Operation, { review: true }),
            }
          : // A new machine: git needs a name and email before it records anything.
            result.errorKind === 'identityUnknown'
            ? {
                label: 'Set name and email…',
                run: () =>
                  void runOperation(
                    { kind: 'setIdentity', name: '', email: '', global: true },
                    { onDone: (done) => done.status === 'done' && retry?.() },
                  ),
              }
            : // What to do with changes in the way is chosen in the review, and a new branch keeps
              // the name typed for it.
              (operation?.kind === 'checkout' || operation?.kind === 'createBranch') && retry && !retryIt
              ? { label: 'Review again…', run: retry }
              : undefined,
        retryIt,
        // It changed something before failing: that can be taken back.
        entry ? { label: 'Undo', run: () => void undo(entry.id, repoId) } : undefined,
      ].filter((action) => action !== undefined);
      toast(`Failed: ${result.title}`, {
        kind: 'error',
        detail:
          describeFailure(result) ??
          // What a hook printed shows in full where the commit was asked for, in the commit box;
          // for a commit some other operation makes, here is the only place.
          (result.hookOutput && operation?.kind !== 'commit'
            ? `${result.message} It printed: ${result.hookOutput.replace(/\s*\n\s*/g, ' ')}`
            : result.message),
        action: actions[0],
        secondary: actions[1],
        durationMs: actions.length > 0 ? 15000 : undefined,
        group: 'operation',
      });
      break;
    }
  }
}

type Push = Extract<Operation, { kind: 'push' }>;

/** A push to review anew: without the one-off bypass, and with the way on still to be chosen. */
function freshPush({ force: _force, noVerify: _noVerify, ...push }: Push): Push {
  return push;
}

/**
 * After a push that failed. Where the remote refused it for commits that are not here yet, they
 * are fetched first: the review names them, instead of offering the same push again.
 */
function reviewPushAgain(repoId: string, operation: Push, failed: OperationResult): void {
  const review = () => void runOperation(freshPush(operation), { review: true, repoId });
  if (failed.errorKind !== 'nonFastForward') return review();
  goOn({ kind: 'fetch' }, { repoId }, review);
}

/** Runs an operation, and what comes after it if it is done and its repository still on screen. */
function goOn(operation: Operation, options: RunOptions & { repoId: string }, next: () => void): void {
  void runOperation(operation, {
    ...options,
    onDone: ({ status }) => {
      if (status === 'done' && options.repoId === activeRepo()) next();
    },
  });
}

/** “Pull first” in the review of a push: the pull is reviewed, and then the push again. */
function pullFirst({ repoId, operation, plan }: SheetState): void {
  const { diverged } = plan ?? {};
  if (!diverged || operation.kind !== 'push') return;
  // What followed a commit is a push like any other once something was pulled.
  const { afterCommit: _afterCommit, ...push } = freshPush(operation);
  const pull = () =>
    goOn(
      { kind: 'pull', from: diverged.from },
      { review: true, repoId },
      () => void runOperation(push, { review: true, repoId }),
    );
  closeSheet();
  if (diverged.checkedOut) pull();
  else goOn({ kind: 'checkout', target: diverged.local }, { repoId }, pull);
}

async function plan(repoId: string, operation: Operation): Promise<OperationPlan> {
  return hostRpc().call('op.plan', { repoId, operation });
}

/** Called with the result of the operation the open sheet runs. */
let sheetDone: ((result: OperationResult, operation: Operation) => void) | undefined;

export interface RunOptions {
  /** Repository captured by the initiating control before any asynchronous work. */
  readonly repoId?: string;
  /** Always show the review sheet first. */
  readonly review?: boolean;
  /** Called once the operation ran (directly or from the sheet, with what the sheet ran). */
  readonly onDone?: (result: OperationResult, operation: Operation) => void;
}

/**
 * Starts an operation: plans it, shows the preview sheet when it needs input or review, and
 * otherwise runs it right away (with Undo in the confirmation toast).
 */
export async function runOperation(asked: Operation, options: RunOptions = {}): Promise<void> {
  // Read before anything is awaited: it holds only while the menu's action is being chosen.
  const review = options.review || reviewFirstAsked();
  const repoId = options.repoId ?? activeRepo();
  if (!repoId) return;
  if (asked.kind === 'commit' && repoId !== activeRepo()) return commitStopped(repoId);
  if (asked.kind === 'amendInto' && repoId !== activeRepo()) {
    repositoryNotice(
      repoId,
      'Amend stopped',
      'You switched repositories. The files remain staged in the original repository.',
    );
    return;
  }
  // A second click while the first is still planning or running: that one is already on it.
  if (inFlight.has(repoId) || useOperations.getState().sheet?.running) {
    if (asked.kind === 'push' && asked.afterCommit)
      repositoryNotice(repoId, 'Committed locally', 'Another operation is running. Push when it finishes.');
    // A fetch can take minutes: what is asked for meanwhile gets an answer.
    else if (asked.kind !== 'fetch') saysFetching(repoId);
    return;
  }
  if (waitsForCommand(repoId)) return;
  // Both deletion choices belong to a single review, even on Retry.
  let operation: Operation = asked.kind === 'removeWorktree' ? freshRemoval(asked) : asked;
  // A rebase starts with the options chosen last time, where it sets none itself. (Reading them
  // takes a moment the first time: a second click meanwhile is the same request.)
  if (asked.kind === 'rebase') {
    if (starting.has(repoId)) return;
    starting.add(repoId);
    try {
      operation = await withRebaseMemory(repoId, asked);
    } finally {
      starting.delete(repoId);
    }
  }
  const form = needsForm(operation);
  // Its form offers the commands run before: they are read ahead.
  if (operation.kind === 'bisectStart' || operation.kind === 'bisectRun') primeRebaseMemory(repoId);
  if (form || review) {
    if (
      asked.kind === 'push' &&
      asked.afterCommit &&
      (repoId !== activeRepo() || useOperations.getState().sheet)
    ) {
      repositoryNotice(repoId, 'Push needs review', 'Review the push in the original repository.');
      return;
    }
    openSheet(repoId, operation, form);
    sheetDone = options.onDone;
    return;
  }
  setInFlight(repoId, true);
  let result: OperationResult | undefined;
  try {
    const planned = await plan(repoId, operation);
    if (operation.kind === 'commit' && repoId !== activeRepo()) return commitStopped(repoId);
    if (needsReview(planned)) {
      if (operation.kind === 'push' && (repoId !== activeRepo() || useOperations.getState().sheet)) {
        repositoryNotice(
          repoId,
          'Push needs review',
          (!planned.diverged && planned.notices.find((n) => n.level === 'danger')?.text) ||
            'Review the push in the original repository.',
        );
        return;
      }
      useOperations.setState({ sheet: { repoId, operation, plan: planned, busy: false, form: false } });
      sheetDone = options.onDone;
      return;
    }
    result = await execute(repoId, planned.id, operation.kind);
    if (result.revisedCommit) {
      // A direct Commit also needs the fresh review, even with confirmations turned off.
      if (repoId !== activeRepo() || useOperations.getState().sheet) {
        repositoryNotice(repoId, 'Commit stopped', result.message);
        return;
      }
      sheetDone = options.onDone;
      reviewStaging(repoId, result.revisedCommit);
      return;
    }
    rememberRebaseRan(repoId, operation, planned, result);
    report(result, () => openSheet(repoId, operation, false), repoId, operation);
    void refreshOpState(repoId);
  } catch (error) {
    if (repoId !== activeRepo())
      repositoryNotice(repoId, 'Could not run the operation', errorText(error), 'error');
    else toast('Could not run the operation', { kind: 'error', detail: errorText(error) });
  } finally {
    setInFlight(repoId, false);
  }
  // After the guard is lifted: what comes next may start another operation (Commit & Push).
  if (result) options.onDone?.(result, operation);
}

/** A rebase that started (done, or stopped on the way) is what the next one starts from. */
function rememberRebaseRan(
  repoId: string,
  operation: Operation,
  planned: OperationPlan,
  result: OperationResult,
): void {
  if (operation.kind !== 'rebase' || result.status === 'refused' || result.status === 'failed') return;
  const { onto, exec, updateRefs, merges, dates, signoff } = operation;
  const branch = planned.rebase?.branch;
  noteRebase(repoId, {
    onto,
    branch: branch && branch !== 'HEAD' ? branch : undefined,
    exec,
    options: { updateRefs, merges, dates, signoff },
  });
}

/** Repositories whose rebase is being set up from what was remembered. */
const starting = new Set<string>();

let planToken = 0;

/** Opens the sheet and plans (again) for the given operation. */
export function openSheet(repoId: string, operation: Operation, form: boolean): void {
  useOperations.setState((state) => ({
    sheet: {
      repoId,
      operation,
      plan: state.sheet?.operation.kind === operation.kind ? state.sheet.plan : undefined,
      busy: true,
      form,
    },
  }));
  void replan(repoId, operation, form);
}

type Removal = Extract<Operation, { kind: 'removeWorktree' }>;

function freshRemoval({ kind, path, missing }: Removal): Removal {
  return { kind, path, missing };
}

function reviewStaging(repoId: string, { plan, changes }: NonNullable<OperationResult['revisedCommit']>) {
  useOperations.setState({
    sheet: { repoId, operation: plan.operation, plan, busy: false, form: false, stagingChanges: changes },
  });
}

function reviewRemovalAgain(repoId: string, operation: Removal): void {
  toast('The worktree changed. Review it again before removing it.', { kind: 'info' });
  // Start without force or a queued confirmation, keeping the sheet in place.
  openSheet(repoId, freshRemoval(operation), false);
}

async function replan(repoId: string, operation: Operation, form: boolean): Promise<void> {
  const token = ++planToken;
  try {
    const planned = await plan(repoId, operation);
    if (token !== planToken) return;
    const before = useOperations.getState().sheet;
    // Checking the box replans. Consent was for the list already on screen.
    if (
      operation.kind === 'removeWorktree' &&
      ((operation.detached && operation.detached.review !== planned.detachedReview) ||
        (operation.force &&
          (!planned.clean?.fingerprint || before?.plan?.clean?.fingerprint !== planned.clean.fingerprint)))
    ) {
      reviewRemovalAgain(repoId, operation);
      return;
    }
    const queued = before?.queued;
    // A reset or a push overriding safeguards needs the final review on screen before confirmation.
    const holdForReview =
      !!queued &&
      (operation.kind === 'reset' ||
        needsDestinationReview(planned) ||
        (planned.pushDestinations &&
          JSON.stringify(planned.pushDestinations) !== JSON.stringify(before?.plan?.pushDestinations)) ||
        (operation.kind === 'push' &&
          (operation.noVerify || operation.force || planned.diverged?.way === 'replace')) ||
        (planned.destructive && planned.risk !== queued.risk) ||
        (!!planned.conflicts?.predicted && !queued.conflicts));
    useOperations.setState({
      sheet: {
        repoId,
        operation,
        plan: planned,
        busy: false,
        form,
        edited: before?.edited,
        attempts: (before?.attempts ?? 0) + (queued && planned.blocked ? 1 : 0) || undefined,
        held: holdForReview || undefined,
        destinationsChanged: before?.destinationsChanged,
        cleanChanged: before?.cleanChanged,
      },
    });
    // (“Pull first” just chosen runs nothing: it goes on to the review of the pull.)
    const pullChosen =
      planned.diverged?.way === 'pull' && operation.kind === 'push' && operation.force === false;
    if (queued && (!planned.blocked || pullChosen) && !holdForReview) await confirmSheet();
  } catch (error) {
    if (token !== planToken) return;
    // No plan for this input: Run must not run the plan of the previous input.
    useOperations.setState((state) => ({
      sheet: state.sheet && {
        ...state.sheet,
        plan: undefined,
        busy: false,
        queued: undefined,
        error: errorText(error),
      },
    }));
  }
}

let replanTimer: ReturnType<typeof setTimeout> | undefined;

/** Updates the operation being reviewed (form input) and re-plans shortly after. */
export function editSheet(operation: Operation): void {
  const sheet = useOperations.getState().sheet;
  // Not while git runs it: the plan being run is the one on screen.
  if (!sheet || sheet.running) return;
  // A run asked for before this edit was for the input before it: it is dropped.
  useOperations.setState({
    sheet: {
      ...sheet,
      operation,
      busy: true,
      edited: true,
      queued: undefined,
      held: undefined,
      cleanAccepted: undefined,
    },
  });
  // A plan still on its way is for the input before this edit: it must not bring that back.
  planToken++;
  clearTimeout(replanTimer);
  replanTimer = setTimeout(() => void replan(sheet.repoId, operation, sheet.form), 180);
}

export function closeSheet(): void {
  // While git runs the sheet's operation, the sheet stays (closing would not stop git).
  if (useOperations.getState().sheet?.running) return;
  sheetDone = undefined;
  planToken++;
  clearTimeout(replanTimer);
  useOperations.setState({ sheet: undefined });
}

/**
 * Runs the plan shown in the sheet. While the plan for the latest input is still coming (Enter
 * right after typing), the run waits for it; a plan that cannot run is not run, and what it
 * lacks shows as an error.
 */
export async function confirmSheet(): Promise<void> {
  const sheet = useOperations.getState().sheet;
  if (!sheet || !canRequestConfirmation(sheet)) return;
  if (sheet.busy) {
    if (!sheet.queued)
      useOperations.setState({
        sheet: {
          ...sheet,
          queued: { risk: sheet.plan?.risk, conflicts: !!sheet.plan?.conflicts?.predicted },
        },
      });
    return;
  }
  if (!sheet.plan) return;
  if (sheet.plan.diverged?.way === 'pull') return pullFirst(sheet);
  if (sheet.plan.blocked) {
    useOperations.setState({ sheet: { ...sheet, attempts: (sheet.attempts ?? 0) + 1 } });
    return;
  }
  const command = decidingCommand(sheet.operation, sheet.plan);
  if (command !== undefined) {
    void decideBisect(sheet, sheet.plan, command);
    return;
  }
  useOperations.setState({ sheet: { ...sheet, busy: true, running: true, held: undefined } });
  const done = sheetDone;
  try {
    const result = await execute(sheet.repoId, sheet.plan.id, sheet.operation.kind);
    if (endHandover(sheet.repoId)) {
      report(result, undefined, sheet.repoId, sheet.operation);
      void refreshOpState(sheet.repoId);
      done?.(result, sheet.operation);
      return;
    }
    if (
      result.status === 'done' &&
      sheet.operation.kind === 'removeWorktree' &&
      sheet.operation.detached &&
      'branch' in sheet.operation.detached
    ) {
      // Only a branch was created. Removing the folder requires a separate review,
      // even with confirmations turned off. Never carry over file deletion consent.
      report(result, undefined, sheet.repoId, sheet.operation);
      openSheet(sheet.repoId, freshRemoval(sheet.operation), false);
      return;
    }
    if (result.status === 'refused' && result.errorKind === 'stale') {
      if (sheet.operation.kind === 'clean') {
        const { repoId, operation, form } = sheet;
        const plan = result.revisedClean;
        useOperations.setState({ sheet: { repoId, operation, form, plan, busy: !plan, cleanChanged: true } });
        // An expired plan has no inventory to compare against.
        if (!plan) void replan(repoId, operation, form);
        return;
      }
      if (result.revisedCommit) {
        reviewStaging(sheet.repoId, result.revisedCommit);
        return;
      }
      if (sheet.operation.kind === 'removeWorktree') {
        reviewRemovalAgain(sheet.repoId, sheet.operation);
        return;
      }
      // Things moved: show the fresh plan instead of failing.
      if (!result.destinationsChanged)
        toast('The repository changed — here is the updated plan', { kind: 'info' });
      const operation = sheet.operation.kind === 'push' ? freshPush(sheet.operation) : sheet.operation;
      useOperations.setState({
        sheet: {
          ...sheet,
          operation,
          plan: undefined,
          busy: true,
          running: false,
          queued: undefined,
          destinationsChanged: result.destinationsChanged,
        },
      });
      void replan(sheet.repoId, operation, sheet.form);
      return;
    }
    rememberRebaseRan(sheet.repoId, sheet.operation, sheet.plan, result);
    useOperations.setState({ sheet: { ...sheet, running: false } });
    closeSheet();
    report(result, () => openSheet(sheet.repoId, sheet.operation, sheet.form), sheet.repoId, sheet.operation);
    void refreshOpState(sheet.repoId);
    done?.(result, sheet.operation);
  } catch (error) {
    if (endHandover(sheet.repoId))
      toast('Could not run the operation', { kind: 'error', detail: errorText(error) });
    else
      useOperations.setState({ sheet: { ...sheet, busy: false, running: false, error: errorText(error) } });
  }
}

/** Repositories whose sheet closed while the fetch it started goes on. */
const handedOver = new Set<string>();

/**
 * The operation of the open sheet got to its fetch: what was to decide is decided, and a fetch can
 * take minutes. The sheet closes; the branches pane and the Fetch button say how far it is, and
 * the result is reported when it comes. (A remote being added is there by then.)
 */
function handOverToFetch(repoId: string): void {
  const { sheet } = useOperations.getState();
  if (!sheet?.running || sheet.repoId !== repoId) return;
  if (sheet.operation.kind !== 'fetch' && sheet.operation.kind !== 'addRemote') return;
  handedOver.add(repoId);
  setInFlight(repoId, true);
  useOperations.setState({ sheet: { ...sheet, running: false } });
  closeSheet();
}

/** Whether the sheet's operation went on without it; it is over now. */
function endHandover(repoId: string): boolean {
  if (!handedOver.delete(repoId)) return false;
  setInFlight(repoId, false);
  return true;
}

/** Says that a fetch is running, if one is: nothing else starts in the repository until it is over. */
function saysFetching(repoId: string): void {
  const fetching = fetchingIn(repoId);
  if (fetching)
    toast(fetchTitle(fetching.remote), {
      detail: 'Try again once the fetch is done.',
      group: 'operation',
    });
}

/** The command a plan has decide a bisect (`git bisect run`), if it runs one. */
function decidingCommand(operation: Operation, planned: OperationPlan): string | undefined {
  // (A bisect that starts with one suspect is over at once: its command is not run.)
  if (!planned.commands.some(({ args }) => args[0] === 'bisect' && args[1] === 'run')) return undefined;
  const command =
    operation.kind === 'bisectRun'
      ? operation.command
      : operation.kind === 'bisectStart'
        ? operation.run
        : undefined;
  return command?.trim() || undefined;
}

/** Repositories in which a command started here is deciding a bisect. */
const deciding = new Set<string>();

/**
 * Whether a command is deciding a bisect in a repository. Nothing else starts there meanwhile (it
 * would only wait for the command to end): this says so, and that the command is stopped first.
 */
function waitsForCommand(repoId: string): boolean {
  // Started from this view, or (for the repository shown) as the backend says.
  const running =
    deciding.has(repoId) || (repoId === activeRepo() && !!useOperations.getState().opState?.bisect?.running);
  if (running)
    toast('A command is deciding the bisect', {
      detail: 'Stop the command first, from the banner: the bisect stays in progress.',
      group: 'operation',
    });
  return running;
}

/**
 * Runs a plan whose command decides a bisect. It takes as long as the command takes, on commit
 * after commit, so the sheet does not wait for it: the banner says how far it is and stops it,
 * and the result is reported when it comes. Nothing else starts in that repository meanwhile;
 * the other repositories go on as usual (it is not one of the operations done in a moment,
 * which buttons everywhere wait for).
 */
async function decideBisect(sheet: SheetState, planned: OperationPlan, command: string): Promise<void> {
  const { repoId, operation } = sheet;
  const done = sheetDone;
  closeSheet();
  deciding.add(repoId);
  // The banner of a bisect in progress shows it at once; the backend then says how far it is.
  useOperations.setState(({ opState }) =>
    repoId === activeRepo() && opState?.bisect
      ? {
          opState: {
            ...opState,
            running: planned.title,
            bisect: { ...opState.bisect, running: { command } },
          },
        }
      : {},
  );
  let result: OperationResult | undefined;
  try {
    result = await hostRpc().call('op.execute', { repoId, planId: planned.id });
    // A command that ran is offered the next time one is typed (one that could not run is not).
    if (result.status === 'done' || result.status === 'stopped') noteCommand(repoId, command);
    report(result, () => openSheet(repoId, operation, sheet.form), repoId, operation);
  } catch (error) {
    toast('Could not run the command', { kind: 'error', detail: errorText(error) });
  } finally {
    deciding.delete(repoId);
    void refreshOpState(repoId);
  }
  if (result) done?.(result, operation);
}

/** Stops the command deciding a bisect: the bisect stays in progress where it was. */
export async function stopDeciding(repoId = activeRepo()): Promise<void> {
  if (!repoId) return;
  try {
    await hostRpc().call('bisect.stop', { repoId });
  } catch (error) {
    toast('Could not stop the command', { kind: 'error', detail: errorText(error) });
  }
}

/** What a typed command's result says when there is nothing to add to its console entry. */
const NOTHING_TO_ADD = new Set(['', 'Nothing changed']);

/**
 * Runs a git command typed in the Git Console (`command`: what follows `git`), one at a time
 * like an operation started from a button. Its console entry shows what it printed; what the
 * entry cannot tell is reported as for any operation: that it can be undone, that git stopped in
 * the middle of something. A refusal is returned for the console to show where it was typed.
 *
 * A command that can only read is no operation: it runs whatever else does, and holds no
 * button up meanwhile.
 */
export async function runTyped(command: string): Promise<OperationResult | undefined> {
  const repoId = activeRepo();
  if (!repoId) return undefined;
  const title = 'Run a git command';
  const parsed = parseCommandLine(command);
  const reads = parsed.ok && isReadOnlyGitCommand(parsed.args);
  if (!reads && (inFlight.has(repoId) || useOperations.getState().sheet?.running))
    return {
      status: 'refused',
      title,
      message: 'Another operation is running. Run the command again once it is done.',
    };
  if (!reads) {
    setInFlight(repoId, true);
    useOperations.setState({ running: 'runGit' });
  }
  useOperations.setState({ typed: true });
  try {
    const result = await hostRpc().call('console.run', { repoId, command });
    const stopped = result.status === 'conflicts' || result.status === 'stopped';
    const more = result.status === 'done' && !NOTHING_TO_ADD.has(result.message);
    if (stopped || more || result.entry) report(result, undefined, repoId);
    if (!reads) void refreshOpState(repoId);
    return result;
  } catch (error) {
    return { status: 'refused', title, message: errorText(error) };
  } finally {
    useOperations.setState({ typed: undefined });
    if (!reads) {
      useOperations.setState({ running: undefined });
      setInFlight(repoId, false);
    }
  }
}

/** Stops the typed commands a repository is running (their console entries then say so). */
export function cancelTyped(repoId: string): void {
  void hostRpc()
    .call('console.cancel', { repoId })
    .catch(() => undefined);
}

/**
 * Undoes the last operation of a repository (the active one by default); with `entryId`, only
 * if that is still the last one.
 */
export async function undo(entryId?: string, repoId = activeRepo()): Promise<void> {
  if (!repoId || waitsForCommand(repoId)) return;
  const result = await hostRpc().call('op.undo', { repoId, entryId });
  report(result, undefined, repoId);
}

/** Redoes what was last undone in a repository (the active one by default). */
export async function redo(repoId = activeRepo()): Promise<void> {
  if (!repoId || waitsForCommand(repoId)) return;
  const result = await hostRpc().call('op.redo', { repoId });
  report(result, undefined, repoId);
}

/** Per repository: only the latest answer counts (an older one may describe a moment mid-operation). */
const opStateTokens = new Map<string, number>();

export async function refreshOpState(repoId: string): Promise<void> {
  const token = (opStateTokens.get(repoId) ?? 0) + 1;
  opStateTokens.set(repoId, token);
  try {
    const opState = await hostRpc().call('repo.opState', { repoId });
    if (token === opStateTokens.get(repoId) && repoId === activeRepo()) useOperations.setState({ opState });
  } catch {
    // Repository closed meanwhile.
  }
}

async function refreshFetching(repoId: string): Promise<void> {
  try {
    noteFetching(repoId, await hostRpc().call('op.fetching', { repoId }));
  } catch {
    // Repository closed meanwhile.
  }
}

export async function refreshUndo(repoId: string): Promise<void> {
  try {
    const info = await hostRpc().call('op.undoInfo', { repoId });
    if (repoId === activeRepo()) useOperations.setState({ undo: info });
  } catch {
    // Repository closed meanwhile.
  }
}

/** Wires the store to host events (journal changes, repository changes, Undo commands). */
export function connectOperations(): void {
  const rpc = hostRpc();
  rpc.on('op.changed', ({ repoId, undo: info }) => {
    if (repoId === activeRepo()) useOperations.setState({ undo: info });
  });
  rpc.on('op.fetching', ({ repoId, fetching }) => {
    noteFetching(repoId, fetching);
    if (fetching) handOverToFetch(repoId);
  });
  // What was said while the view was hidden is lost: a fetch may have ended, or started.
  rpc.on('app.resync', () => {
    const repoId = activeRepo();
    if (repoId) void refreshFetching(repoId);
  });
  rpc.on('repo.changed', ({ repoId, kinds }) => {
    // The banner shows the active repository only.
    if (repoId !== activeRepo()) return;
    // While git is stopped mid-operation, any edit can matter (resolved files, changes to amend).
    const { opState } = useOperations.getState();
    const stopped = !!opState?.kind || !!opState?.files?.length;
    if (stopped || kinds.some((kind) => kind === 'opState' || kind === 'index' || kind === 'head'))
      void refreshOpState(repoId);
  });

  // What was said last must not lie on the review that opens next.
  useOperations.subscribe(({ sheet }, before) => {
    if (!sheet !== !before.sheet) setToastsAside(!!sheet);
  });

  // From the command palette (switch branch, fetch, push…): the same flow as a button here.
  rpc.on('command.run', ({ command, args }) => {
    if (command === 'runOperation') {
      const { repoId, operation, review } = (args ?? {}) as {
        repoId?: unknown;
        operation?: { kind?: unknown };
        review?: unknown;
      };
      if (typeof repoId !== 'string' || typeof operation?.kind !== 'string') return;
      void whenActive(repoId).then(
        (active) => active && void runOperation(operation as Operation, { review: review === true }),
      );
    }
  });
  let lastRepo: string | undefined;
  useApp.subscribe((state) => {
    if (state.activeRepoId === lastRepo) return;
    lastRepo = state.activeRepoId;
    dismissInactiveRepoToasts(lastRepo);
    useOperations.setState({ undo: {}, opState: undefined, comparison: undefined });
    if (lastRepo) {
      void refreshUndo(lastRepo);
      void refreshOpState(lastRepo);
      void refreshFetching(lastRepo);
    }
  });
}
