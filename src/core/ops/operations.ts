import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isReadOnlyGitCommand } from '../../shared/commandLine';
import { isObjectId } from '../../shared/oid';
import type {
  AppliedChanges,
  CheckoutChoice,
  CheckoutReview,
  ConflictSide,
  FetchProgress,
  JournalEntry,
  Operation,
  OperationPlan,
  OperationResult,
  OpState,
  RefState,
  StashChange,
  UndoInfo,
  WorkState,
} from '../../shared/operations';
import type {
  RebaseStart,
  ReplayOptions,
  RewriteEntry,
  RewriteRange,
  RewriteSimulation,
} from '../../shared/rewrite';
import { describeFiles } from '../../shared/rewrite';
import { filePaths } from '../git/args';
import { GitError } from '../git/errors';
import { resolveCommit } from '../git/queries';
import {
  differingFiles,
  listedCommits,
  mapRewritten,
  readRange,
  runPlannedRebase,
  SimulationCache,
  simulateRewrite,
  type RebaseScript,
} from '../rebase/rewrite';
import { editStopCommit, runSplitStep } from '../rebase/split';
import { removeBranchSettings, restoreBranchSettings } from '../repo/branchSettings';
import type { KnownEdit } from '../repo/commitFates';
import { isFetch } from '../repo/remoteTags';
import type { RepoData } from '../repo/repoData';
import type { Repository } from '../repo/repository';
import { readStashList, readStashUntracked, restoreStash, stashAt, stashTop } from '../repo/stash';
import { readSubmoduleConflicts, withSubmoduleConflicts } from '../repo/submodules';
import { readWorktrees } from '../repo/worktrees';
import { Emitter } from '../util/emitter';
import { plural } from '../util/wording';
import { compareCheckout, prepareChoices, savedDifferences } from './checkoutReview';
import { bisectRunEnded, saysStep } from './bisectRun';
import {
  JOURNAL_LIMIT,
  type JournalStore,
  type PendingEntry,
  commitFates,
  entryFrom,
  movedAlong,
  renamedBranches,
  rewriteInfo,
} from './journal';
import { fetchedRemote, FetchTracker } from './fetchTracker';
import { putBackHalfDone, staleFiles, writtenVersions, type HalfDone } from './halfDone';
import { describeHookRefusal, hookRefusal } from './hooks';
import { ignoredInWay, incomingPaths, isRegularFile } from './ignored';
import { ConflictFiles, markerNames, openConflicts, type ConflictOrigin } from './conflictFiles';
import {
  canBeStopped,
  conflictedPaths,
  HISTORY_EDIT_MARKER,
  operationOrigin,
  readOpState,
  stepsTaken,
  workSinceStop,
  type StopRecord,
} from './opState';
import { planOperation, type PlanRecord } from './planner';
import { isControl } from './planner';
import { cleanPreview } from './cleanReview';
import { changesLeftOn } from './plans/branches';
import { CLEAN_LISTED } from './plans/tidy';
import { stagedDiff, stagingChanges } from './stagedReview';
import { isRemoteOperation, remoteResult } from './plans/remotes';
import { submoduleFailure, submoduleMessage } from './plans/submodules';
import { NO_EDITOR_ENV, typedTitle } from './plans/typed';
import { moveRefs, restageAfterAutostash, stagedEntries } from './refMoves';
import { diffRefStates, headMoved, readRefState, shortRef } from './refState';
import { amendFates, replayTarget, rewrittenBranch } from './rewrote';
import { JOURNALED } from './undoReach';
import {
  CARRIED_BACK,
  CARRIED_WAIT,
  SAVED_WORK,
  describeRefs,
  resultMessage,
  describeError,
  describeGitFailure,
  describeStaleFiles,
  firstSentence,
  NOTHING_CHANGED,
  PUT_BACK,
  quote,
  stashMessage,
  stepResult,
} from './results';
import {
  fingerprintPaths,
  indexMatches,
  pathRestoreConflict,
  readWorkState,
  releaseSnapshots,
  restoreDeleted,
  restoreExact,
  restoreIndexPaths,
  restorePaths,
  restoreSnapshot,
  sameWorkState,
  saveSnapshotAsStash,
  snapshotExists,
  stagedSince,
  takeSnapshot,
  verifySnapshot,
  workStateOf,
} from './snapshot';
import {
  deletedAlready,
  deletedSome,
  fetchedDespiteFailure,
  isSyncOperation,
  readSyncRefs,
  refusedDeletions,
  syncMessage,
  tagsKept,
  type RefusedDeletion,
} from './syncResults';
import {
  leavesStaged,
  MERGE_NOT_COMMITTED,
  mergeStopsBeforeCommitting,
  stagedConflictsMessage,
} from './uncommitted';
import {
  readStashes,
  sameStop,
  stashChangeBetween,
  typedEntry,
  typedStepResult,
  type StashList,
} from './typedEffect';
import { pastTense } from './verbs';

const PLAN_TTL_MS = 15 * 60_000;

/** How often, at most, a long operation says that it got further (views reload what they show). */
const PROGRESS_MS = 1000;

const LOCK_WAIT_MS = 2000;

/** What the console calls a command the person typed (Lanefold's own are named for what they do). */
const TYPED_LABEL = 'Typed';

export interface RepoOperationsOptions {
  readonly store?: JournalStore;
  /** How to run Lanefold's rebase sequence editor; history editing is off without it. */
  readonly rebaseScript?: RebaseScript;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Text starting with a capital letter. */
const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** The parts of a message (any may be missing) as sentences: “a was at 1a2b. b is gone.” */
function sentences(...parts: readonly (string | undefined)[]): string {
  return parts.reduce<string>(
    (text, part) => (text && part ? `${text}${/[.!?]$/.test(text) ? '' : '.'} ${part}` : text || part || ''),
    '',
  );
}

export const short = (sha: string | undefined) => (sha ? sha.slice(0, 8) : '∅');

/** A failure in plain words: git's own, when git failed. */
function failureText(failure: unknown): string {
  if (failure instanceof GitError) return describeGitFailure(failure);
  return failure instanceof Error ? failure.message : String(failure);
}

function sameState(a: RefState, b: RefState): boolean {
  return !headMoved(a, b) && a.head === b.head && diffRefStates(a, b).length === 0;
}

type StoredPlan = PlanRecord & { created: number; staged?: Buffer };

/**
 * Runs operations on one repository, one at a time, under the safety model:
 * plans are checked against the current state before running (refs must be exactly as planned,
 * no other operation in progress, no stale index lock), destructive operations snapshot the
 * working tree first, and every change is journaled so Undo can restore the exact refs.
 */
export class RepoOperations {
  private readonly plans = new Map<string, StoredPlan>();
  private undoStack: JournalEntry[];
  private redoStack: JournalEntry[];
  private pending: PendingEntry | undefined;
  /** What git left at the last stop of an operation Lanefold ran. */
  private stop: StopRecord | undefined;
  /** Conflicts seen with no operation in progress (see {@link appliedOrigin}). */
  private conflictsSeen: string | undefined;
  private readonly conflictFiles: ConflictFiles;
  private readonly journalId: string;
  /** Title of the operation being run right now. */
  private running: string | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly simulations = new SimulationCache();
  private readonly onDidChangeEmitter = new Emitter<UndoInfo>();
  /** Fires when the journal changes (labels for Undo/Redo). */
  readonly onDidChange = this.onDidChangeEmitter.event;
  /** The command deciding a bisect right now (`git bisect run`), and the way to stop it. */
  private deciding: { readonly command: string; readonly stop: AbortController } | undefined;
  private progress: { last: number; timer?: ReturnType<typeof setTimeout> } = { last: 0 };
  private readonly onDidProgressEmitter = new Emitter<void>();
  /**
   * Fires while an operation that takes long gets further (a command deciding a bisect went on
   * to another commit): `opState()` then says how far it is.
   */
  readonly onDidProgress = this.onDidProgressEmitter.event;
  private readonly fetches = new FetchTracker();
  /** Fires while an operation fetches: when that starts, as it gets further, and once it is over. */
  readonly onDidFetch = this.fetches.onDidChange;

  constructor(
    private readonly repo: Repository,
    private readonly data: RepoData,
    private readonly options: RepoOperationsOptions = {},
  ) {
    const saved = options.store?.load();
    this.undoStack = saved?.undo ?? [];
    this.redoStack = saved?.redo ?? [];
    this.pending = saved?.pending;
    this.stop = saved?.stop;
    this.conflictFiles = new ConflictFiles(repo);
    this.journalId = saved?.id && /^[0-9a-f-]{36}$/.test(saved.id) ? saved.id : randomUUID();
  }

  get undoInfo(): UndoInfo {
    const entry = this.undoStack.at(-1);
    return {
      undo: entry?.title,
      redo: this.redoStack.at(-1)?.title,
      ...(entry?.checkoutReview && entry.stash?.created
        ? { checkoutReview: { entryId: entry.id, stash: entry.stash.created } }
        : {}),
    };
  }

  /** The edits of history that are not undone, the latest first: what became of their commits. */
  get edits(): KnownEdit[] {
    return this.undoStack
      .flatMap(({ after, fates }) => (fates ? [{ tip: after.head, fates }] : []))
      .reverse();
  }

  /** The fetch the operation running right now is at. */
  get fetching(): FetchProgress | undefined {
    return this.fetches.current;
  }

  async opState(): Promise<OpState> {
    const running = this.running;
    const stopped = await readOpState(this.repo);
    const read = await this.withStopReason(
      await withSubmoduleConflicts(
        this.repo,
        stopped.kind || running ? stopped : await this.appliedConflicts(stopped),
      ),
    );
    if (running) {
      // A command deciding a bisect: how far it is shows, and it can be stopped.
      const deciding = this.deciding;
      return deciding && read.bisect
        ? { ...read, running, bisect: { ...read.bisect, running: { command: deciding.command } } }
        : { ...read, running };
    }
    if (!read.kind && this.pending) await this.enqueue(() => this.settlePending());
    const [started, files] = await Promise.all([
      this.startedHere(read),
      read.files ??
        (read.kind && read.kind !== 'bisect'
          ? this.conflictFiles
              // A step that failed, a command after a commit, a commit taken apart: git is past the
              // conflicts of the commit before.
              .read(!read.failedStep && !read.failedExec && !read.split?.opened)
          : []),
    ]);
    const state = {
      ...read,
      ...(started ? { started } : {}),
      ...(files.length > 0 ? { files } : {}),
    };
    // At an edit stop, while splitting, and while applying patches, what is staged decides what
    // Continue does.
    if (state.editStop || state.kind === 'am' || state.split) {
      const tree = await this.data.workingTree();
      return {
        ...state,
        changes: { staged: tree.staged, unstaged: tree.unstaged, untracked: tree.untracked },
      };
    }
    return state;
  }

  /** How many files were settled at the stop git is at now. Without a stop, git is not asked. */
  async settledFiles(): Promise<number> {
    if (!this.stop && !this.conflictsSeen && !canBeStopped(this.repo)) return 0;
    const { files = [] } = await this.opState();
    return files.filter((file) => file.settled).length;
  }

  /**
   * The conflicts left by changes that were applied with no operation in progress (a stash, say):
   * the open ones, and those settled as long as HEAD stays where it was then.
   */
  private async appliedConflicts(state: OpState): Promise<OpState> {
    const open = (await openConflicts(this.repo)).size > 0;
    if (!open && !this.conflictsSeen && !this.stop) return state;
    const origin = await this.appliedOrigin();
    const recorded = !!origin && this.stop?.origin === origin;
    if (open) this.conflictsSeen = origin;
    else if (!recorded && (!origin || this.conflictsSeen !== origin)) return state;
    const [files, head] = await Promise.all([this.conflictFiles.read(true), this.repo.head()]);
    if (files.length === 0) return state;
    return {
      ...state,
      branch: head.branch,
      conflicts: files.filter((file) => !file.settled).map((file) => file.path),
      files,
      ...(recorded && this.stop?.applied ? { applied: this.stop.applied } : {}),
    };
  }

  /** Tells the conflicts of applied changes from others, as `operationOrigin` does operations. */
  private async appliedOrigin(): Promise<string | undefined> {
    const [conflicts, head] = await Promise.all([this.conflictFiles.identity(), this.repo.head()]);
    return conflicts && `applied+${head.sha ?? ''}+${conflicts}`;
  }

  /** Records what changes applied with conflicts left, as for an operation that stopped. */
  private async noteApplied(applied: AppliedChanges): Promise<void> {
    const origin = await this.appliedOrigin().catch(() => undefined);
    if (!origin) return;
    this.stop = { origin, applied, ...(await this.leftByGit()) };
    this.persist();
  }

  /** The files and the conflicts as git just left them. */
  private async leftByGit(): Promise<Pick<StopRecord, 'files' | 'conflicts'>> {
    const [files, conflicts] = await Promise.all([
      readWorkState(this.repo).catch(() => ({ index: '', worktree: '' })),
      this.conflictFiles.identity().catch(() => undefined),
    ]);
    return { files, ...(conflicts ? { conflicts } : {}) };
  }

  /** A failed step with git's reason, kept from when Lanefold ran it (if that is this stop). */
  private async withStopReason(state: OpState): Promise<OpState> {
    const reason = this.stop?.reason;
    if (!state.failedStep || !reason) return state;
    const origin = await operationOrigin(this.repo, state).catch(() => undefined);
    return origin === this.stop?.origin ? { ...state, failedStep: { ...state.failedStep, reason } } : state;
  }

  /** The operation Lanefold started that git is stopped in (when that is the one in progress). */
  private async startedHere(state: OpState): Promise<OpState['started']> {
    const pending = this.pending;
    if (!state.kind || !pending?.origin) return undefined;
    const origin = await operationOrigin(this.repo, state).catch(() => undefined);
    return origin === pending.origin ? { kind: pending.kind, title: pending.title } : undefined;
  }

  async plan(operation: Operation): Promise<OperationPlan> {
    return (await this.preparePlan(operation)).plan;
  }

  private async preparePlan(operation: Operation): Promise<StoredPlan> {
    const [staged, state, head, refs, opState, workingTree] = await Promise.all([
      operation.kind === 'commit' || operation.kind === 'amendInto' ? stagedDiff(this.repo) : undefined,
      readRefState(this.repo),
      this.repo.head(),
      this.data.refs(),
      readOpState(this.repo),
      this.data.workingTree(),
    ]);
    const record = await planOperation(
      {
        repo: this.repo,
        state,
        head,
        refs,
        opState: await this.withStopReason(opState),
        workingTree,
        canRewrite: !!this.options.rebaseScript,
        rebaseScript: this.options.rebaseScript,
        worktreeChanges: () => this.data.worktreeChanges(),
        remoteTags: this.data.remoteTags,
        remoteBranches: this.data.remoteBranches,
        stop: opState.kind ? this.stop : undefined,
        started: await this.startedHere(opState),
      },
      operation,
    );
    const now = Date.now();
    for (const [id, old] of this.plans) if (now - old.created > PLAN_TTL_MS) this.plans.delete(id);
    const stored = { ...record, staged, created: now };
    this.plans.set(record.plan.id, stored);
    return stored;
  }

  /**
   * The commits a history edit after `base` would cover (for the editor); with `onto`, those a
   * rebase onto it replays.
   */
  async rewriteRange(
    base: string | null,
    onto?: string,
    start?: RebaseStart,
  ): Promise<RewriteRange | undefined> {
    // A rebase's range names the commits it could start after instead, and starts after the one
    // Lanefold is sure of when nothing says where.
    return readRange(
      this.repo,
      base,
      onto,
      onto ? { start, refs: await this.data.refs(), auto: base === null } : {},
    );
  }

  /** Dry-runs a history edit: which step would conflict or become empty. */
  async simulate(
    base: string | null,
    entries: readonly RewriteEntry[],
    signal?: AbortSignal,
    onto?: string,
    prefer?: ReplayOptions['prefer'],
  ): Promise<RewriteSimulation> {
    const range = await readRange(this.repo, base, onto);
    if (!range || range.tooMany) return { supported: false, steps: [] };
    return simulateRewrite(this.repo, range, entries, this.simulations, signal, prefer);
  }

  /** Runs a plan (serialized with other operations on this repository). */
  execute(planId: string): Promise<OperationResult> {
    return this.enqueue(() =>
      this.busy(this.plans.get(planId)?.plan.title ?? 'Operation', () => this.run(planId)),
    );
  }

  /**
   * Runs a git command typed in the Git Console (`args`: what follows `git`) as an operation:
   * the lock wait, a snapshot first, the refs read before and after, and a journal entry when it
   * changed something. Refused while another operation runs; `signal` stops the command.
   *
   * A command that can only read (see {@link isReadOnlyGitCommand}) is not an operation: there
   * is nothing to save first, to compare or to undo. It runs at once, also while an operation
   * runs or git is stopped in one, and takes no lock an operation could find in its way.
   */
  runTyped(args: readonly string[], signal?: AbortSignal): Promise<OperationResult> {
    const title = typedTitle(args);
    if (isReadOnlyGitCommand(args))
      return this.repo
        .gitStream(args, () => undefined, {
          env: { ...NO_EDITOR_ENV, GIT_OPTIONAL_LOCKS: '0' },
          label: TYPED_LABEL,
          typed: true,
          signal,
        })
        .then(
          () => typedStepResult(title, undefined),
          (failure: unknown) => typedStepResult(title, failure),
        );
    if (this.running)
      return Promise.resolve(
        this.refused(
          title,
          `Lanefold is in the middle of something (${this.running}). Run the command again once that is done.`,
          'busy',
        ),
      );
    // Planned once it is this command's turn, so the plan is of the repository as it runs in.
    return this.enqueue(() =>
      this.busy(title, async () => this.run((await this.plan({ kind: 'runGit', args })).id, signal)),
    );
  }

  private async checkoutEntry(id: string) {
    const entry = this.undoStack.at(-1);
    if (
      !entry?.checkoutReview ||
      entry.id !== id ||
      !sameState(await readRefState(this.repo), entry.after) ||
      (await readOpState(this.repo)).kind
    )
      throw new Error('Checkout is no longer current. Check the original copies in Stashes.');
    return entry;
  }

  checkoutReview(id: string): Promise<CheckoutReview> {
    return this.enqueue(async () => compareCheckout(this.repo, await this.checkoutEntry(id)));
  }

  applyCheckoutReview(
    id: string,
    state: WorkState,
    choices: readonly CheckoutChoice[],
  ): Promise<OperationResult> {
    const title = 'Apply saved files';
    return this.enqueue(() =>
      this.busy(title, async (): Promise<OperationResult> => {
        try {
          const entry = await this.checkoutEntry(id);
          const review = await compareCheckout(this.repo, entry);
          const changed = 'Files changed during comparison. Review the saved copies again from Stashes.';
          if (!sameWorkState(state, review.state)) return this.refused(title, changed, 'stale');
          const { paths, afterFiles } = await prepareChoices(this.repo, entry, review, choices);
          // Once the user has resolved conflicts or edited other files, those changes
          // must survive Undo. Only then does applying the files need a new snapshot.
          const snapshot =
            paths.length && review.separateUndo
              ? await takeSnapshot(this.repo, title, this.journalId)
              : undefined;
          if (paths.length) {
            if (!(await this.waitForLock()) || !sameWorkState(state, await readWorkState(this.repo)))
              return this.refused(title, changed, 'stale');
            await this.checkoutEntry(id);
            await this.repo.git(
              ['restore', '--worktree', `--source=${afterFiles.worktree}`, ...filePaths(...paths)],
              { label: title },
            );
          }
          let updated: JournalEntry = {
            ...entry,
            checkoutReview: undefined,
            ...(!review.separateUndo ? { afterFiles } : {}),
          };
          this.undoStack[this.undoStack.length - 1] = updated;
          if (snapshot) {
            updated = {
              id: randomUUID(),
              title,
              kind: 'restoreFiles',
              time: Date.now(),
              before: entry.after,
              after: entry.after,
              snapshot,
              afterFiles,
            };
            this.record(updated);
          } else this.persist();
          return {
            status: 'done',
            title,
            outcome: paths.length ? 'Applied saved file choices' : 'Kept destination files',
            message: 'Original copies remain in Stashes.',
            entry: review.separateUndo && !snapshot ? undefined : updated,
          };
        } catch (error) {
          return this.refused(title, failureText(error));
        }
      }),
    );
  }

  /** Undoes the last journaled operation; with `entryId`, only if it is still that one. */
  undo(entryId?: string): Promise<OperationResult> {
    return this.enqueue(() => this.busy('Undo', () => this.travel('undo', entryId)));
  }

  redo(): Promise<OperationResult> {
    return this.enqueue(() => this.busy('Redo', () => this.travel('redo')));
  }

  private async busy<T>(title: string, task: () => Promise<T>): Promise<T> {
    this.running = title;
    try {
      return await task();
    } finally {
      this.running = undefined;
      this.fetches.end();
    }
  }

  /**
   * Runs a task once the operations queued before it are done: what else changes the index
   * (staging, marking files resolved) must not run in the middle of an operation.
   */
  enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private refused(title: string, message: string, errorKind?: string): OperationResult {
    return { status: 'refused', title, message, errorKind };
  }

  /** Compare against the exact replacement plan, even if staging changed again during refresh. */
  private async staleReview(record: StoredPlan, stagingChanged = false): Promise<OperationResult> {
    const { plan, staged } = record;
    if (record.cleanItems) {
      const updated = await this.preparePlan(plan.operation);
      return {
        ...this.refused(plan.title, 'Review the updated list. Nothing was deleted.', 'stale'),
        revisedClean: updated.cleanItems
          ? { ...updated.plan, clean: cleanPreview(updated.cleanItems, CLEAN_LISTED, record.cleanItems) }
          : updated.plan,
      };
    }
    if (staged) {
      const updated = await this.preparePlan(plan.operation);
      if (updated.staged && (stagingChanged || !updated.staged.equals(staged))) {
        return {
          ...this.refused(plan.title, 'Staging changed. Nothing was committed.', 'stale'),
          revisedCommit: { plan: updated.plan, changes: stagingChanges(staged, updated.staged) },
        };
      }
      this.plans.delete(updated.plan.id);
    }
    return this.refused(
      plan.title,
      'The repository changed since this was planned. Review the operation again.',
      'stale',
    );
  }

  /** Waits briefly for another git process to release index.lock. */
  private async waitForLock(): Promise<boolean> {
    const lock = this.repo.gitPath('index.lock');
    for (let waited = 0; existsSync(lock); waited += 100) {
      if (waited >= LOCK_WAIT_MS) return false;
      await sleep(100);
    }
    return true;
  }

  private async run(planId: string, signal?: AbortSignal): Promise<OperationResult> {
    const record = this.plans.get(planId);
    if (!record) return this.refused('Operation', 'This plan expired. Review the operation again.', 'stale');
    this.plans.delete(planId);
    const { plan } = record;
    if (plan.blocked)
      return this.refused(
        plan.title,
        plan.notices.find((n) => n.level === 'danger')?.text ?? 'Not possible.',
      );
    if (plan.commands.length === 0) return this.refused(plan.title, 'There is nothing to run.');

    // Optimistic concurrency: nothing may have changed since the plan was made.
    const [before, opState] = await Promise.all([readRefState(this.repo), readOpState(this.repo)]);
    if (!sameState(before, record.expected)) return this.staleReview(record);
    if (record.requiresOpState === 'none' ? opState.kind : opState.kind !== record.requiresOpState) {
      return this.refused(
        plan.title,
        opState.kind
          ? `A ${opState.kind} is in progress. Continue or abort it first.`
          : 'The operation is no longer in progress.',
        'operationInProgress',
      );
    }
    if (!(await this.waitForLock())) {
      return this.refused(
        plan.title,
        'Another git process is using the repository (index.lock exists).',
        'lockFile',
      );
    }
    for (const { rev, sha } of record.pinned ?? []) {
      if ((await resolveCommit(this.repo, rev)) !== sha) {
        return this.refused(
          plan.title,
          `${rev} moved since this was planned (a fetch, say). Review the operation again.`,
          'stale',
        );
      }
    }
    /** A command the person typed in the console: nothing is known of it but what it does. */
    const typed = plan.operation.kind === 'runGit';
    // A commit while splitting is a step of the stopped history edit, like Continue; so is a
    // command typed while git is stopped, whatever it does there.
    const control = isControl(plan.operation) || !!record.duringStop || (typed && !!opState.kind);
    // A stopped operation that finished or was aborted outside Lanefold.
    if (!control && this.pending) await this.settlePending();
    // Continue/abort/skip finish the stopped operation only if it is the one in progress.
    if (control && this.pending && this.pending.origin !== (await operationOrigin(this.repo, opState)))
      this.setPending(undefined);
    // What became of a stopped edit's commits is known as long as every step was taken here.
    const steps = control ? this.pending?.rewrite?.steps : undefined;
    const followed = !!steps && plan.operation.kind !== 'skip' && steps === (await stepsTaken(this.repo));

    // Never force-add a private copy that changed while the review was open.
    // The usual recheck below still runs immediately before the commands.
    if (record.snapshotIgnored?.length) {
      const changed = await record.recheck?.();
      if (changed) return this.refused(plan.title, changed, 'stale');
    }
    const mixedReset = plan.operation.kind === 'reset' && plan.operation.mode === 'mixed';
    let snapshot: string | undefined;
    let filesBefore: WorkState | undefined;
    let stashBefore: string | undefined;
    let savedCopies: string | undefined;
    let comparison: string[] | undefined;
    let trackedStash: string | undefined;
    /** For a typed command: the stash list, to tell afterwards what it did to it. */
    let stashesBefore: StashList | undefined;
    /** A typed command in an operation Lanefold started: whether there is work since it stopped. */
    let workAtStop = false;
    /** Changes git is about to discard (abort, skip), saved on the stash list first. */
    let savedWork = false;
    try {
      // A clean index is already saved by HEAD. Check now, after review and any lock wait.
      if (record.snapshot || (mixedReset && !(await indexMatches(this.repo, before.head!))))
        snapshot = await takeSnapshot(this.repo, plan.title, this.journalId, record.snapshotIgnored);
      // The snapshot of a typed command is of the files as they are: they are not read twice.
      if (typed && snapshot) filesBefore = await workStateOf(this.repo, snapshot);
      else if (record.exactUndo) filesBefore = await readWorkState(this.repo);
      if (typed) stashesBefore = await readStashes(this.repo);
      if (typed && control && this.pending)
        workAtStop = await workSinceStop(this.repo, opState, this.stop).catch(() => false);
      if (record.stash?.creates || record.carries || record.compareTarget)
        stashBefore = await stashTop(this.repo);
      if (record.protectWork && (await workSinceStop(this.repo, opState, this.stop))) {
        const work = await takeSnapshot(this.repo, plan.title);
        await saveSnapshotAsStash(this.repo, work, `Lanefold: changes saved before ${quote(plan.title)}`);
        savedWork = true;
      }
    } catch (error) {
      return this.refused(
        plan.title,
        `Lanefold could not save a safety snapshot first, so nothing was done: ${describeError(error)}`,
        'snapshotFailed',
      );
    }
    // Right before running: the stash it acts on must still be where it was (the snapshots took
    // a moment, and another tool may have stashed meanwhile).
    const target = record.stash?.target;
    if (target && (await stashAt(this.repo, target.index)) !== target.sha) {
      return this.refused(
        plan.title,
        'The stash list changed since this was planned. Review the operation again.',
        'stale',
      );
    }
    // Likewise what the plan was built from (a file's diff, for a patch of some of its lines).
    const changed = await record.recheck?.();
    if (changed && record.cleanItems) return this.staleReview(record);
    if (changed) return this.refused(plan.title, changed, 'stale');
    // A ref check cannot see staging by another client, even while we waited for index.lock.
    if (record.staged) {
      const current = await stagedDiff(this.repo).catch(() => undefined);
      if (!current)
        return this.refused(
          plan.title,
          'Could not verify the staged files. Nothing was committed. Review them again.',
        );
      if (!current.equals(record.staged)) return this.staleReview(record, true);
    }
    if (mixedReset && !sameState(await readRefState(this.repo), before)) return this.staleReview(record);
    if (mixedReset && !(await indexMatches(this.repo, snapshot ? `${snapshot}^1` : before.head!)))
      return this.refused(
        plan.title,
        'The safety snapshot does not match the staging area. Review staged files and any intent-to-add entries before resetting.',
        'stale',
      );
    // A fetch, pull or push moves remote branches the journal does not compare: read them first,
    // to tell afterwards what happened. (Other operations fetch too: a remote added, a command typed.)
    const fetches = plan.commands.some(({ args }) => isFetch(args));
    const syncBefore =
      fetches || isSyncOperation(plan.operation)
        ? await readSyncRefs(this.repo).catch(() => undefined)
        : undefined;

    // A typed command writes git's own words into the reflog, as it would from a terminal
    // (`git checkout -` reads them to find the branch before).
    const env = typed ? { ...record.env } : { ...record.env, GIT_REFLOG_ACTION: `lanefold: ${plan.title}` };
    // Git's --autostash brings uncommitted changes back unstaged: what was staged is noted, to
    // be staged again once the operation is through.
    const autostash = (
      record.rewrite?.args ?? (record.commands ?? plan.commands).flatMap((c) => c.args)
    ).includes('--autostash');
    const stagedBefore = autostash ? await stagedEntries(this.repo, plan.title).catch(() => []) : [];
    let failure: unknown;
    /** What git wrote before giving up half-way, put back (undefined: nothing to put back). */
    let halfDone: HalfDone | undefined;
    let halfDoneTried = false;
    const putBack = async (error: unknown) => {
      halfDoneTried = true;
      halfDone = await this.putBackHalfDone(error, plan, record, before, snapshot, stashBefore, env);
    };
    /** What the commands that went through printed: files they could not replace, say. */
    const printed: string[] = [];
    let committed: string | undefined;
    /** The planned command that failed, by index (none ran when it is undefined). */
    let failedAt: number | undefined;
    /** Branches a remote did not delete with the others asked for, and the last push that said so. */
    const refusedBranches: RefusedDeletion[] = [];
    let refusal: GitError | undefined;
    try {
      if (record.rewrite) await this.runRewrite(record, env);
      else if (record.split) await runSplitStep(this.repo, record.split, { env, label: plan.title });
      else {
        let output: Buffer | undefined;
        // As planned, with any credentials in URLs (the plan shown has them hidden).
        for (const [index, command] of (record.commands ?? plan.commands).entries()) {
          // A rename can push twice. A hook on the first step can change the next destination.
          if (
            record.verifyPush &&
            (index === 0 || command.args[0] === 'push') &&
            !(await record.verifyPush())
          ) {
            const message = 'The push destinations changed or could not be verified. Review them again.';
            if (index === 0)
              return { ...this.refused(plan.title, message, 'stale'), destinationsChanged: true };
            failedAt = index;
            if (command.onFailure)
              await this.repo.git([...command.onFailure], { env, label: plan.title }).catch(() => undefined);
            throw new Error(message);
          }
          // A hook or another client may have staged something between the two commands.
          // Leave that work in place for review, outside automatic rollback and Undo.
          if (
            record.verifySquash &&
            command.args[0] === 'commit' &&
            !(await record.verifySquash().catch(() => false))
          ) {
            return {
              status: 'failed',
              title: plan.title,
              message:
                'The staged result could not be verified against the squash merge. No commit was made. Review the staged files before committing.',
            };
          }
          const stdin = command.pipe ? output : record.stdin?.[index];
          const run = async (args: readonly string[]) => {
            // A command that decides a bisect runs for as long as it takes, and can be stopped.
            if (record.bisectRun?.index === index) {
              await this.decide(record.bisectRun.command, args, env, plan.title);
              return Buffer.alloc(0);
            }
            if (typed) {
              // Its output is for the console, which keeps what it shows: there may be any
              // amount of it. It can be stopped from there too.
              const result = await this.repo.gitStream(args, () => undefined, {
                env,
                label: TYPED_LABEL,
                typed: true,
                signal,
              });
              printed.push(result.stderr);
              return undefined;
            }
            if (record.amendRange && args[0] === 'rebase') {
              const head = await this.repo.head();
              if (!committed || !head.sha?.startsWith(committed) || head.branch !== before.branch)
                throw new Error('Could not verify the new fixup commit. Review the branch before rebasing.');
              await this.runAmendRebase(record.amendRange, head.sha, args, env, plan.title);
              return undefined;
            }
            const fetches = args[0] === 'fetch';
            if (fetches) this.fetches.begin(fetchedRemote(args), plan.operation.kind === 'addRemote');
            const result = await this.repo.gitBuffer(args, {
              env,
              label: plan.title,
              stdin,
              ...(fetches ? { onProgress: (progress) => this.fetches.report(progress) } : {}),
            });
            if (fetches) this.fetches.finishing();
            if ((record.pushDestination !== undefined || record.amendRange) && args[0] === 'commit') {
              // A post-commit hook can move HEAD again before we read it. Only follow the
              // commit Git actually reported ("[main abc1234] …", also for root commits).
              committed = /^\[.+? ([0-9a-f]{4,64})\] /m.exec(result.stdout.toString())?.[1];
            }
            printed.push(result.stderr);
            return result.stdout;
          };
          const safePop = async () =>
            !record.compareTarget || (!!trackedStash && (await stashTop(this.repo)) === trackedStash);
          if (command.args[0] === 'stash' && command.args[1] === 'pop' && !(await safePop()))
            throw new Error('The stash list changed. Your edits are still in Stashes.');
          try {
            output = await run(command.args);
            if (record.compareTarget && command.args[0] === 'stash' && command.args[1] === 'push') {
              const sha = await stashTop(this.repo);
              if (!sha || sha === (savedCopies ?? stashBefore))
                throw new Error('Git did not save a new stash. Review your files before switching.');
              if (index === 0) {
                const paths = plan.carryOver!.untracked!;
                const actual = await readStashUntracked(this.repo, sha);
                if (actual.length !== paths.length || !actual.every((path) => paths.includes(path)))
                  throw new Error('The stash contents changed. Check Stashes before switching.');
                comparison = await savedDifferences(this.repo, sha, snapshot!, paths, record.compareTarget);
                savedCopies = sha;
              } else trackedStash = sha;
            }
          } catch (error) {
            // Of several branches deleted from a remote, some may stay: the others go all the same.
            if (plan.operation.kind === 'deleteRemoteBranches' && error instanceof GitError) {
              const refused = refusedDeletions(error);
              if (refused.length > 0) {
                refusedBranches.push(...refused);
                refusal = error;
                continue;
              }
            }
            // A plan that commits nothing leaves nothing in progress, conflicts or not.
            if (record.afterStop)
              await this.repo.git([...record.afterStop], { env, label: plan.title }).catch(() => undefined);
            // Another way to the same end (it may fail too; conflicts left behind rule it out).
            if (command.fallback && (await safePop()) && (await conflictedPaths(this.repo)).length === 0) {
              output = await run(command.fallback);
              continue;
            }
            const stopped = !!(await readOpState(this.repo)).kind;
            // Git gave up half-way, unable to replace a file: what it had written goes back first
            // (then what the steps before set aside comes back onto the files as they were).
            if (!stopped) await putBack(error);
            // Put back what the steps before set aside (the failure still ends the operation) —
            // unless git stopped in the middle (a conflict): that waits until it is done.
            if (command.onFailure && !stopped && (await safePop()))
              await this.repo.git([...command.onFailure], { env, label: plan.title }).catch(() => undefined);
            failedAt = index;
            throw error;
          }
        }
        await record.afterCommands?.();
      }
    } catch (error) {
      failure = error;
      // A history edit that could not start: it checks out where it starts first.
      if (!halfDoneTried && !(await readOpState(this.repo)).kind) await putBack(error);
    }
    // Several branches to delete from a remote, some of which it left alone: which, and why.
    const someDeleted =
      refusedBranches.length > 0
        ? await deletedSome(this.repo, plan, refusedBranches, plan.title)
        : undefined;
    if (someDeleted && !someDeleted.done) failure ??= refusal;
    // A branch to delete from a remote that the remote had deleted already (the lease expected
    // it where it was last fetched): what was asked for is done.
    const goneAlready =
      someDeleted && !failure
        ? someDeleted.message
        : failure instanceof GitError && !someDeleted
          ? await deletedAlready(this.repo, plan, failure, plan.title).catch(() => undefined)
          : undefined;
    if (goneAlready) failure = undefined;
    // A fetch of tags that only could not replace tags that differ here: the rest was fetched.
    const keptTags = failure instanceof GitError ? tagsKept(failure) : undefined;
    if (keptTags) failure = undefined;
    // What the remotes have of tags: a tag pushed or deleted there is noted at once (the views
    // show it with the rest); the remotes it talked to are asked anew meanwhile.
    if (!failure) await this.data.remoteTags.noteDone(this.repo, plan).catch(() => undefined);
    void this.data.remoteTags.refreshAfter(this.repo, plan).catch(() => undefined);
    // What came is noted whatever became of the rest: a pull can stop on a conflict.
    let brought = 0;
    if (fetches && syncBefore) {
      const here = new Map([...Object.entries(before.refs), ...syncBefore]);
      if (before.head) here.set('HEAD', before.head);
      brought = await this.data.lastFetch.note(this.repo, here).catch(() => 0);
    }
    // Files git went on past (a checkout does), with their old content still.
    const stale = await staleFiles(this.repo, printed.join('\n'), before.head, { env, label: plan.title });
    // Git stopped at a commit to split: take it apart right away (that is what the plan said).
    const opened =
      !failure && (record.rewrite || isControl(plan.operation)) && (await this.openSplit(env, plan.title));

    if (plan.operation.kind === 'setIdentity') {
      // Settings, not history: whatever git is in the middle of stays as it was (and recorded).
      const error = failure instanceof GitError ? failure : undefined;
      return failure
        ? {
            status: 'failed',
            title: plan.title,
            message: error ? describeGitFailure(error) : String(failure),
            errorKind: error?.kind,
          }
        : {
            status: 'done',
            title: plan.title,
            outcome: record.outcome,
            message: 'Git now records commits with your name and email.',
          };
    }
    if (isRemoteOperation(plan.operation)) {
      // Settings and remote branches, not history: nothing to journal, so say what changed.
      const error = failure instanceof GitError ? failure : undefined;
      const result = await remoteResult(
        this.repo,
        plan.operation,
        plan.title,
        failure === undefined
          ? undefined
          : { message: error ? describeGitFailure(error) : String(failure), kind: error?.kind },
      );
      return result.status === 'done'
        ? {
            ...result,
            outcome: record.outcome ?? pastTense(plan.title),
            message: record.doneMessage ?? result.message,
          }
        : result;
    }
    const [after, stateAfter] = await Promise.all([readRefState(this.repo), readOpState(this.repo)]);
    // A command that stopped deciding a bisect (stopped, or one git could not go on with): the
    // bisect is in progress where it was, not an operation that stopped half-way.
    if (failure && record.bisectRun && failedAt === record.bisectRun.index && stateAfter.kind === 'bisect')
      return bisectRunEnded(plan.title, record.bisectRun.command, failure, stateAfter.bisect);
    if (!failure && !stateAfter.kind && stagedBefore.length > 0)
      await restageAfterAutostash(this.repo, stagedBefore, before.head, after.head, plan.title).catch(
        () => undefined,
      );
    // A typed command that started a bisect, or took it a step further, is one of its steps too.
    const bisectStep =
      !JOURNALED[plan.operation.kind] || (typed && (opState.kind !== 'bisect' || !sameState(before, after)));
    if (stateAfter.kind === 'bisect' && bisectStep && !failure) {
      // Bisecting goes on until it is stopped: not an operation that stopped half-way.
      const bisect = stateAfter.bisect;
      return {
        status: 'done',
        title: plan.title,
        outcome: record.outcome ?? pastTense(plan.title),
        message:
          (bisect?.firstBad
            ? `Found it: ${short(bisect.firstBad)} “${bisect.firstBadSubject ?? ''}” is the first bad commit.`
            : `Testing ${short(bisect?.current)}: ${bisect?.remaining ?? 0} suspects left, about ${bisect?.steps ?? 0} more tests.`) +
          (stale ? ` ${describeStaleFiles(stale)}` : ''),
        ...(stale ? { errorKind: 'fileInUse', files: stale.map((file) => file.path) } : {}),
      };
    }
    if (stateAfter.kind) {
      // Stopped in the middle (conflicts, or an `edit` line): it becomes undoable as a whole once
      // it finishes. What git left is recorded, to tell later whether anything was changed since.
      const origin = await operationOrigin(this.repo, stateAfter);
      // Changes it set aside wait on the stash list until it is done or aborted (a step of it
      // that stops again still has them waiting).
      const carried = control
        ? this.pending?.carried
        : record.carries
          ? await this.setAside(stashBefore)
          : undefined;
      // A step git could not carry out: why, in plain words (kept from the run of the step; an
      // abort or skip that failed tells its own reason in its result).
      const ranStep = !control || plan.operation.kind === 'continue';
      const previous = this.stop;
      // A command typed while git was stopped, which is stopped there still.
      const typedStep =
        typed &&
        control &&
        sameStop(opState, stateAfter, {
          before: await operationOrigin(this.repo, opState).catch(() => undefined),
          after: origin,
        });
      const reason = stateAfter.failedStep
        ? ranStep && failure !== undefined
          ? failureText(failure)
          : previous && previous.origin === origin
            ? previous.reason
            : undefined
        : undefined;
      // What a typed command changed at a stop is work done since git stopped (an abort saves
      // it first): the record of that stop stays as it is, and so does having none (a stop
      // Lanefold did not see, where anything uncommitted counts as work).
      if (!typedStep)
        this.stop = {
          origin,
          ...(await this.leftByGit()),
          ...(reason ? { reason } : {}),
        };
      if (control && this.pending?.rewrite) {
        const now = followed ? await stepsTaken(this.repo) : undefined;
        // A typed command may have skipped a step: only one that took none leaves it as it was.
        const { rewrite } = this.pending;
        this.pending = {
          ...this.pending,
          rewrite: { ...rewrite, steps: typed && now !== steps ? undefined : now },
        };
      }
      if (!control)
        this.setPending({
          title: plan.title,
          kind: plan.operation.kind,
          time: Date.now(),
          before,
          origin,
          snapshot,
          rewrite: record.rewrite && {
            ...rewriteInfo(record),
            steps: await stepsTaken(this.repo),
          },
          flattens: record.flattens,
          moves: movedAlong(plan, before),
          carried,
          onto: replayTarget(record),
        });
      // A Retry starts a sequence of picks again (which then starts from HEAD): still the
      // operation the user started.
      else if (this.pending && this.pending.origin !== origin) this.setPending({ ...this.pending, origin });
      else this.persist();
      // It ran, and git is where it was: the console shows what it printed.
      if (typedStep) return typedStepResult(plan.title, failure);
      // A part committed while splitting (the history edit goes on), or a split step git refused:
      // git's own words tell what happened, or that a hook refused it and what the hook printed.
      if (record.duringStop || (record.split && failure && stateAfter.conflicts.length === 0))
        return {
          ...stepResult(plan.title, failure, after.head),
          ...(await this.hookRejection(plan.operation, failure)),
        };
      // Continue, Skip or Abort that got nowhere (git refused, or the same step failed again):
      // a failure, in git's words.
      if (
        control &&
        failure !== undefined &&
        opState.kind === stateAfter.kind &&
        opState.step === stateAfter.step &&
        stateAfter.conflicts.length === 0 &&
        sameState(before, after)
      ) {
        const error = failure instanceof GitError ? failure : undefined;
        return {
          status: 'failed',
          title: plan.title,
          message: failureText(failure),
          errorKind: error?.kind,
          files: error?.files,
        };
      }
      const conflicts = stateAfter.conflicts.length;
      const split = stateAfter.split;
      const failedStep = stateAfter.failedStep;
      return {
        status: conflicts > 0 ? 'conflicts' : 'stopped',
        title: plan.title,
        // A step git could not carry out is a failure, though git stopped in the middle.
        ...(failedStep && failure instanceof GitError
          ? { errorKind: failure.kind, files: failure.files }
          : {}),
        message: sentences(
          conflicts > 0
            ? `Stopped on ${conflicts} conflicted file${conflicts === 1 ? '' : 's'}.`
            : split?.opened && (opened || plan.operation.kind === 'startSplit')
              ? `Splitting ${short(split.commit)}: its changes are uncommitted now. Stage and commit them in parts, then continue.`
              : split && stateAfter.editStop
                ? `Stopped at ${short(split.commit)} to split it.`
                : stateAfter.cancelsOut
                  ? `Stopped at ${short(stateAfter.commit)}: folded in, it undoes all of the commit below it. Continue leaves an empty commit there; Skip leaves ${short(stateAfter.commit)} out.`
                  : stateAfter.editStop
                    ? `Stopped at ${short(stateAfter.commit)} so you can change it.`
                    : failedStep
                      ? `Could not apply ${short(failedStep.commit)}${failedStep.subject ? ` “${failedStep.subject}”` : ''}: ${reason ?? 'git did not say why (the Git Console shows what it printed).'}`
                      : stateAfter.failedExec
                        ? `${quote(stateAfter.failedExec.command)} failed${stateAfter.failedExec.commit ? ` after ${short(stateAfter.failedExec.commit)}` : ''}: the ${stateAfter.kind} stopped there.`
                        : !failure && mergeStopsBeforeCommitting(plan.operation)
                          ? MERGE_NOT_COMMITTED
                          : `The ${stateAfter.kind} stopped.`,
          carried && CARRIED_WAIT,
          savedWork ? SAVED_WORK : undefined,
        ),
        conflicts: stateAfter.conflicts,
      };
    }
    // (Conflicts of applied changes are still there after a fetch, say.)
    if (this.stop && !(this.stop.applied && this.stop.origin === (await this.appliedOrigin()))) {
      this.stop = undefined;
      this.persist();
    }
    // The operation that stopped is over (done or aborted): what it set aside comes back.
    const carriedBack =
      control && this.pending?.carried
        ? await this.bringBack(this.pending.carried, env, plan.title)
        : undefined;

    const stash = savedCopies
      ? { created: savedCopies }
      : typed
        ? stashChangeBetween(stashesBefore, await readStashes(this.repo))
        : await this.stashChange(record.stash, stashBefore);
    const filesAfter = record.exactUndo ? await readWorkState(this.repo) : undefined;
    const pathsAfter =
      record.restorePaths && snapshot ? await fingerprintPaths(this.repo, record.restorePaths) : undefined;
    let entry: JournalEntry | undefined;
    let rewritten: Record<string, string> | undefined;
    const pending = control ? this.pending : undefined;
    if (pending) {
      // The operation that stopped is over: finished (journal it whole) or aborted.
      this.setPending(undefined);
      if (plan.operation.kind !== 'abort' && !sameState(pending.before, after)) {
        entry = entryFrom(pending, after);
        // Its changes came back on top: Undo puts the files back exactly as they were before.
        if (pending.carried && pending.snapshot)
          entry = { ...entry, afterFiles: await readWorkState(this.repo) };
        if (pending.rewrite) rewritten = await this.mapRewritten(pending.rewrite);
        if (rewritten && followed && !typed)
          entry = { ...entry, fates: commitFates(pending.rewrite!, rewritten) };
      } else if (typed && workAtStop && snapshot && !sameWorkState(filesBefore, filesAfter)) {
        // A typed command that ended the operation where it began (an abort by another name):
        // what was changed since git stopped is gone from the files, and kept as a stash.
        await saveSnapshotAsStash(this.repo, snapshot, `Lanefold: changes saved before ${quote(plan.title)}`)
          .then(() => (savedWork = true))
          .catch(() => undefined);
      }
    } else if (control && opState.kind === 'rebase') {
      // A rebase started outside Lanefold: undoing just its last step would leave a detached
      // mid-rebase HEAD, so it is not journaled.
    } else if (control && opState.kind === 'bisect') {
      // Stopping a bisect returns HEAD to where it was: nothing to undo.
    } else if (typed) {
      // Whatever it was for: what it changed here is what Undo takes back.
      entry = await typedEntry(this.repo, {
        title: plan.title,
        before,
        after,
        snapshot,
        filesBefore,
        filesAfter,
        stash,
      });
    } else if (
      (!sameState(before, after) ||
        stash !== undefined ||
        // Failed half-way, and all that git wrote is back: the files are as they were.
        (!(halfDone && halfDone.left.length === 0) &&
          (record.exactUndo ? !sameWorkState(filesBefore, filesAfter) : snapshot !== undefined))) &&
      JOURNALED[plan.operation.kind]
    ) {
      entry = {
        id: randomUUID(),
        title: plan.title,
        kind: plan.operation.kind,
        time: Date.now(),
        before,
        after,
        snapshot,
        mixedReset: mixedReset || undefined,
        paths: record.restorePaths,
        pathsAfter,
        stoppedTracking: record.stopsTracking,
        cleaned: record.cleans,
        stash,
        checkoutReview: comparison?.length && after.head === record.compareTarget ? comparison : undefined,
        afterFiles: filesAfter,
        branchSettings: record.branchSettings,
        onto: replayTarget(record),
      };
      if (record.rewrite && !failure) {
        const info = rewriteInfo(record);
        rewritten = await this.mapRewritten(info);
        if (rewritten) entry = { ...entry, fates: commitFates(info, rewritten) };
      } else if (!failure) {
        const fates = await amendFates(this.repo, record, before.head, after.head).catch(() => undefined);
        if (fates) entry = { ...entry, fates };
      }
    }
    if (entry) this.record(entry);

    if (!failure && carriedBack?.conflicts.length) {
      // Done, but the changes it set aside conflict with the result: they stay on the list too.
      return {
        status: 'conflicts',
        title: entry?.title ?? plan.title,
        message: `${pastTense(entry?.title ?? plan.title)}; your changes conflict with the result in ${plural(carriedBack.conflicts.length, 'file')}. Resolve them (they are also kept on the stash list), or Undo.`,
        entry,
        conflicts: carriedBack.conflicts,
      };
    }
    if (!failure) {
      const fetched = isSyncOperation(plan.operation)
        ? (goneAlready ??
          (syncBefore &&
            (await syncMessage(this.repo, plan, syncBefore, before, after, printed.join('\n')).catch(
              () => undefined,
            ))))
        : undefined;
      const synced = keptTags ? [fetched, keptTags].filter(Boolean).join(' ') : fetched;
      const title = entry?.title ?? plan.title;
      const from = pending?.before ?? before;
      const summary = describeRefs(from, after, 'confirmation', plan.rewrite);
      const said =
        (comparison?.length === 0
          ? 'The saved files already match the destination. Copies remain in Stashes.'
          : undefined) ??
        stashMessage(plan.operation, stash) ??
        submoduleMessage(plan.operation) ??
        record.doneMessage ??
        synced;
      const besides = sentences(
        said === undefined ? goneAlready : undefined,
        (pending ?? record).flattens && entry
          ? await this.filesAfterFlattening(from.head, after.head)
          : undefined,
        carriedBack && CARRIED_BACK,
        savedWork ? SAVED_WORK : undefined,
        stale && describeStaleFiles(stale),
      );
      // Files changed, not refs (a discard, an abort): what is said besides, or the headline,
      // says it all.
      const moves = (entry || besides) && summary.text === NOTHING_CHANGED ? undefined : summary.text;
      const message = sentences(said ?? moves, besides);
      return {
        status: 'done',
        title,
        // A sync says what it did in its message; otherwise the title, in the past tense.
        outcome: synced
          ? firstSentence(synced)
          : ((pending ? undefined : record.outcome) ?? pastTense(title)),
        ...resultMessage(summary, message),
        pushDestination:
          committed && after.head?.startsWith(committed) && after.branch === before.branch
            ? record.pushDestination
            : undefined,
        // Done, but with files it could not update: the toast says so, and offers to finish.
        ...(stale ? { errorKind: 'fileInUse', files: stale.map((file) => file.path) } : {}),
        entry,
        rewritten,
        rewrote: await rewrittenBranch(this.repo, entry).catch(() => undefined),
        // Taken off a branch (or a commit checked out): on no branch now, which is worth a word.
        detached:
          !after.branch &&
          after.head &&
          headMoved(from, after) &&
          (from.branch !== undefined || plan.operation.kind === 'checkout')
            ? after.head
            : undefined,
        waiting:
          plan.operation.kind === 'checkout' && after.branch && after.branch !== before.branch
            ? await changesLeftOn(this.repo, after.branch).catch(() => undefined)
            : undefined,
        fetched: brought || undefined,
      };
    }
    if (record.carries) {
      const conflicted = (await this.data.worktreeChanges()).conflicted.map((file) => file.path);
      if (conflicted.length > 0) {
        await this.noteApplied('carried');
        return {
          status: 'conflicts',
          title: plan.title,
          message:
            (plan.operation.kind === 'checkout' || plan.operation.kind === 'createBranch'
              ? `Switched; your changes conflict with the new branch in ${plural(conflicted.length, 'file')}. Resolve them (they are also kept on the stash list), or Undo.`
              : `${pastTense(plan.title)}; your changes conflict with the result in ${plural(conflicted.length, 'file')}. Resolve them (they are also kept on the stash list), or Undo.`) +
            (entry?.checkoutReview ? ' After resolving, compare your saved files in Stashes.' : '') +
            (stale ? ` ${describeStaleFiles(stale)}` : ''),
          entry,
          conflicts: conflicted,
        };
      }
    }
    if (leavesStaged(plan.operation)) {
      // Nothing is in progress: what git applied is staged, with the conflicts to resolve.
      const conflicted = (await this.data.worktreeChanges()).conflicted.map((file) => file.path);
      if (conflicted.length > 0) {
        await this.noteApplied('patch');
        return {
          status: 'conflicts',
          title: plan.title,
          message: stagedConflictsMessage(plan, failure, conflicted.length),
          entry,
          conflicts: conflicted,
        };
      }
    }
    if (
      plan.operation.kind === 'stashApply' ||
      plan.operation.kind === 'applyFileChanges' ||
      (plan.operation.kind === 'applyPatch' && !plan.operation.commit)
    ) {
      // Git applies what it can and leaves conflict markers (a stash stays on the list).
      const conflicted = (await this.data.worktreeChanges()).conflicted.map((file) => file.path);
      if (conflicted.length > 0) {
        await this.noteApplied(plan.operation.kind === 'stashApply' ? 'stash' : 'patch');
        return {
          status: 'conflicts',
          title: plan.title,
          message: `Applied with conflicts in ${conflicted.length} file${conflicted.length === 1 ? '' : 's'}${plan.operation.kind === 'stashApply' ? '; the stash stays on the list' : ''}. Resolve them, or Undo.`,
          entry,
          conflicts: conflicted,
        };
      }
    }
    const error = failure instanceof GitError ? failure : undefined;
    // In a submodule, git's words name files of another repository: say where.
    const inSubmodule = error && submoduleFailure(plan.operation, error);
    // A fetch of every remote goes on past one that fails: say what the others brought.
    const partly =
      syncBefore && (await fetchedDespiteFailure(this.repo, plan, syncBefore).catch(() => undefined));
    // A squash merge is two steps: when the commit fails (a hook, signing), the merged changes
    // are left staged.
    const squashLeft =
      plan.operation.kind === 'merge' &&
      plan.operation.strategy === 'squash' &&
      (await this.data.worktreeChanges().catch(() => undefined))?.staged.length
        ? ' The squashed changes are staged: commit them yourself, or discard them.'
        : '';
    // A hook that refused the commit: git says nothing of its own then.
    const hook = inSubmodule ? undefined : await this.hookRejection(plan.operation, failure);
    const failed = inSubmodule || hook?.message || (error ? describeGitFailure(error) : String(failure));
    // The branches a remote kept say why themselves; a push that failed as a whole, besides.
    const reason = !someDeleted
      ? failed
      : failure === refusal
        ? someDeleted.message
        : sentences(someDeleted.message, failed);
    const partialPush =
      error?.args[0] === 'push' && (plan.pushDestinations?.urls.length ?? 0) > 1
        ? ' Some destinations may already have updated. Check each before retrying.'
        : '';
    // What the steps before the one that failed did, which git does not take back: said first.
    // (A branch from a stash is checked out before the stash's changes are brought back.)
    const doneFirst =
      plan.operation.kind === 'stashBranch' && after.branch === plan.operation.name && entry
        ? `${plan.operation.name} was created and checked out, but the stash’s changes are not back (it stays on the list)`
        : failedAt === undefined || someDeleted
          ? undefined
          : record.doneFirst?.[failedAt];
    return {
      status: 'failed',
      title: plan.title,
      message:
        (doneFirst ? sentences(doneFirst, capitalized(reason.replace(/^Not deleted: /, ''))) : reason) +
        (halfDone?.putBack.length ? ` ${PUT_BACK}` : '') +
        partialPush +
        squashLeft +
        (partly ? ` ${partly}` : ''),
      entry,
      errorKind: inSubmodule ? 'submodule' : (hook?.errorKind ?? error?.kind),
      files: error?.files,
      hookOutput: hook?.hookOutput,
    };
  }

  /**
   * What to say of a failed `git commit` that a hook refused, with what the hook printed
   * (undefined when no hook did: git's own words tell what happened then).
   */
  private async hookRejection(
    operation: Operation,
    failure: unknown,
  ): Promise<Pick<OperationResult, 'message' | 'errorKind' | 'hookOutput'> | undefined> {
    if (!(failure instanceof GitError)) return undefined;
    const refusal = await hookRefusal(this.repo, failure).catch(() => undefined);
    return (
      refusal && {
        message: describeHookRefusal(refusal, operation.kind === 'commit'),
        errorKind: 'hookRejected',
        hookOutput: refusal.output || undefined,
      }
    );
  }

  /**
   * After git gave up half-way, unable to replace a file (see halfDone): puts back what it had
   * written, if HEAD is still where it was. A stash it had made of the changes goes once they
   * are all back (it holds nothing else).
   */
  private async putBackHalfDone(
    error: unknown,
    plan: OperationPlan,
    record: PlanRecord,
    before: RefState,
    snapshot: string | undefined,
    stashBefore: string | undefined,
    env: Record<string, string>,
  ): Promise<HalfDone | undefined> {
    if (!(error instanceof GitError) || error.kind !== 'fileInUse') return undefined;
    try {
      const now = await readRefState(this.repo);
      if (!before.head || now.head !== before.head || now.branch !== before.branch) return undefined;
      const done = await putBackHalfDone(this.repo, {
        // Changes a plan carries are set aside first: the files go back to HEAD, and the
        // changes come back after.
        snapshot: record.carries ? undefined : snapshot,
        versions: await writtenVersions(this.repo, plan.operation, before.head).catch(() => []),
        env,
        label: plan.title,
      });
      if (done && done.left.length === 0 && plan.operation.kind === 'stashPush') {
        const top = await stashTop(this.repo);
        if (top && top !== stashBefore)
          await this.repo.git(['stash', 'drop', '--quiet', 'stash@{0}'], { env, label: plan.title });
      }
      return done;
    } catch {
      return undefined;
    }
  }

  /**
   * Runs the command that decides a bisect on commit after commit (`git bisect run`), until it
   * is through, fails or is stopped. What it prints goes to the Git Console, not into memory: a
   * test suite prints a lot, on every commit.
   */
  private async decide(
    command: string,
    args: readonly string[],
    env: Record<string, string>,
    label: string,
  ): Promise<void> {
    const stop = new AbortController();
    this.deciding = { command, stop };
    this.progressed();
    try {
      await this.repo.gitStream(
        args,
        // Git says when it goes on to the next commit.
        (chunk) => {
          if (saysStep(chunk.toString('utf8'))) this.progressed();
        },
        { env, label, signal: stop.signal, withChildren: true },
      );
    } finally {
      this.deciding = undefined;
      clearTimeout(this.progress.timer);
      this.progress = { last: 0 };
    }
  }

  /** Says that the operation running got further: at once, then at most once a second. */
  private progressed(): void {
    const wait = this.progress.last + PROGRESS_MS - Date.now();
    if (wait <= 0) {
      this.progress.last = Date.now();
      this.onDidProgressEmitter.fire();
    } else
      this.progress.timer ??= setTimeout(() => {
        this.progress = { last: Date.now() };
        this.onDidProgressEmitter.fire();
      }, wait);
  }

  /**
   * Stops the command deciding a bisect, with the programs it started: the bisect stays in
   * progress at the commit it was testing. False when none is running.
   */
  stopBisectRun(): boolean {
    const deciding = this.deciding;
    deciding?.stop.abort();
    return deciding !== undefined;
  }

  /** The stash a plan that carries changes made before git stopped (on top since `before`). */
  private async setAside(before: string | undefined): Promise<string | undefined> {
    const top = await stashTop(this.repo).catch(() => undefined);
    return top && top !== before ? top : undefined;
  }

  /**
   * Brings back changes set aside for an operation that stopped, now that it is over: the stash
   * is popped (what was staged staged again where possible). Conflicts with the result leave
   * markers, and the stash stays on the list.
   */
  private async bringBack(
    sha: string,
    env: Record<string, string>,
    label: string,
  ): Promise<{ readonly conflicts: readonly string[] } | undefined> {
    const entry = (await readStashList(this.repo).catch(() => [])).find((stash) => stash.sha === sha);
    if (!entry) return undefined;
    const ref = `stash@{${entry.index}}`;
    try {
      await this.repo.git(['stash', 'pop', '--index', ref], { env, label });
    } catch {
      // Staged changes that cannot be staged again come back unstaged.
      if ((await conflictedPaths(this.repo)).length === 0)
        await this.repo.git(['stash', 'pop', ref], { env, label }).catch(() => undefined);
    }
    return { conflicts: await conflictedPaths(this.repo) };
  }

  /** What a stash operation actually did to the stash list (it may have failed half-way). */
  private async stashChange(
    effect: PlanRecord['stash'],
    topBefore: string | undefined,
  ): Promise<StashChange | undefined> {
    if (effect?.creates) {
      const top = await stashTop(this.repo);
      return top && top !== topBefore ? { created: top } : undefined;
    }
    const target = effect?.target;
    if (effect?.removes && target) {
      const list = await readStashList(this.repo);
      // Where it was: above the stashes that were under it (the list is one shorter now).
      if (!list.some((stash) => stash.sha === target.sha))
        return {
          removed: {
            sha: target.sha,
            subject: target.subject,
            below: Math.max(0, list.length - target.index),
          },
        };
    }
    return undefined;
  }

  private async runAmendRebase(
    range: readonly string[],
    fixup: string,
    args: readonly string[],
    env: Record<string, string>,
    label: string,
  ): Promise<void> {
    const script = this.options.rebaseScript;
    if (!script) throw new Error('History editing is not available.');
    // Check the original order including the temporary tip, then move only that tip.
    await runPlannedRebase(this.repo, script, {
      args: args.slice(1),
      expected: [...range, fixup],
      entries: [
        { sha: range[0]!, action: 'pick' },
        { sha: fixup, action: 'fixup' },
        ...range.slice(1).map((sha) => ({ sha, action: 'pick' as const })),
      ],
      messageOf: () => undefined,
      env,
      label,
      info: { amendInto: range[0] },
    });
  }

  private async runRewrite(record: PlanRecord, env: Record<string, string>): Promise<void> {
    const script = this.options.rebaseScript;
    const rewrite = record.rewrite!;
    if (!script) throw new Error('History editing is not available.');
    const messages = new Map(rewrite.range.commits.map((commit) => [commit.sha, commit.message]));
    const info = rewriteInfo(record);
    await runPlannedRebase(this.repo, script, {
      args: ['-i', ...rewrite.args.filter((arg) => arg !== '-i')],
      expected: listedCommits(rewrite.range).map((commit) => commit.sha),
      entries: rewrite.entries,
      exec: rewrite.exec,
      messageOf: (sha) => messages.get(sha),
      env,
      label: record.plan.title,
      // The sequence editor leaves this in rebase-merge/: it tells which `edit` stops are splits.
      info: {
        title: record.plan.title,
        base: info.base,
        groups: info.groups,
        splits: info.splits,
        plain: rewrite.plain,
      },
    });
  }

  /**
   * After a step Lanefold ran stopped at a commit to split: takes it apart (HEAD back to its
   * parent, its changes uncommitted). True when it did; a failure leaves the commit whole, and
   * the banner offers to try again.
   */
  private async openSplit(env: Record<string, string>, title: string): Promise<boolean> {
    // Only history edits split commits (most steps are not stopped in one).
    if (!existsSync(this.repo.gitPath(`rebase-merge/${HISTORY_EDIT_MARKER}`))) return false;
    try {
      const state = await readOpState(this.repo);
      const split = state.split;
      if (!split || split.opened || !state.editStop) return false;
      const [stopped, head] = await Promise.all([editStopCommit(this.repo), this.repo.head()]);
      if (!stopped || stopped !== head.sha) return false;
      await runSplitStep(
        this.repo,
        { step: 'open', commit: split.commit, from: 'commit' },
        { env, label: title },
      );
      return true;
    } catch {
      return false;
    }
  }

  private async mapRewritten(info: NonNullable<PendingEntry['rewrite']>) {
    const map = await mapRewritten(
      this.repo,
      info.base,
      info.groups,
      (sha) => info.authors[sha],
      info.splits,
    ).catch(() => undefined);
    // What a merge changed itself stood for the merge: that is the commit the history had.
    return (
      map &&
      Object.fromEntries(Object.entries(map).map(([from, to]) => [info.merges?.[from] ?? from, to] as const))
    );
  }

  /** After merges were laid out in a straight line where they are: whether any file changed. */
  private async filesAfterFlattening(
    from: string | undefined,
    to: string | undefined,
  ): Promise<string | undefined> {
    if (!from || !to || from === to) return undefined;
    try {
      const trees = await this.repo.git(['rev-parse', ...[from, to].map((sha) => `${sha}^{tree}`)], {
        readOnly: true,
        background: true,
        label: 'Files that change',
      });
      const [before, after] = trees.stdout.trim().split('\n');
      const files = await differingFiles(this.repo, before!, after!);
      return files.fileCount === 0
        ? 'Every file is the same as before.'
        : `${describeFiles(files)} ${files.fileCount === 1 ? 'is' : 'are'} not as before.`;
    } catch {
      return undefined;
    }
  }

  private setPending(pending: PendingEntry | undefined): void {
    this.pending = pending;
    this.persist();
  }

  /**
   * The operation that stopped is no longer in progress, but it was not finished through
   * Lanefold (a terminal `git rebase --continue`, say). A history edit or rebase that evidently
   * finished — HEAD back on its branch, whose last reflog entry is the rebase's "finish" — is
   * journaled; anything else is forgotten (Undo could otherwise take newer work with it).
   */
  private async settlePending(): Promise<void> {
    const pending = this.pending;
    if (!pending) return;
    const opState = await readOpState(this.repo);
    if (opState.kind) return;
    this.pending = undefined;
    this.stop = undefined;
    const after = await readRefState(this.repo);
    const branch = pending.before.branch;
    const ref = branch ? `refs/heads/${branch}` : undefined;
    if (
      (pending.kind === 'rewrite' ||
        pending.kind === 'rebase' ||
        pending.kind === 'pull' ||
        // A typed command that stopped in a rebase, like those.
        pending.kind === 'runGit') &&
      ref &&
      after.branch === branch &&
      !sameState(pending.before, after)
    ) {
      // Only that very rebase finishing: its last step moved the branch away from where the
      // stopped rebase started (any other rebase started from another commit).
      const [reflog, previous] = await Promise.all([
        this.repo
          .git(['reflog', '-1', '--format=%gs', ref], {
            readOnly: true,
            background: true,
            okExitCodes: [0, 128],
          })
          .then((result) => result.stdout.trim())
          .catch(() => ''),
        resolveCommit(this.repo, `${ref}@{1}`),
      ]);
      // git's finish entry names where the rebase put the branch: "… (finish): <ref> onto <sha>".
      const onto = /\(finish\): \S+ onto ([0-9a-f]+)$/.exec(reflog)?.[1];
      const [origHead, plannedOnto] = (pending.origin ?? '').split('+');
      if (onto && onto === plannedOnto && previous === origHead && previous === pending.before.refs[ref]) {
        this.record(entryFrom(pending, after));
        return;
      }
    }
    this.persist();
  }

  private record(entry: JournalEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > JOURNAL_LIMIT)
      this.undoStack.splice(0, this.undoStack.length - JOURNAL_LIMIT);
    this.redoStack = [];
    this.persist();
  }

  private persist(): void {
    this.options.store?.save({
      id: this.journalId,
      undo: this.undoStack,
      redo: this.redoStack,
      pending: this.pending,
      stop: this.stop,
    });
    this.onDidChangeEmitter.fire(this.undoInfo);
    // Snapshots no entry can restore any more need not be kept (git expires them in time).
    const needed = new Set(
      [...this.undoStack, ...this.redoStack, this.pending].flatMap((entry) =>
        entry?.snapshot ? [entry.snapshot] : [],
      ),
    );
    void releaseSnapshots(this.repo, this.journalId, needed).catch(() => undefined);
  }

  /**
   * Undo/redo: puts refs and HEAD back to an entry's `before` (or `after`) state, but only if
   * the repository is still exactly in the state the entry left it in.
   */
  private async travel(direction: 'undo' | 'redo', entryId?: string): Promise<OperationResult> {
    const stack = direction === 'undo' ? this.undoStack : this.redoStack;
    const verb = direction === 'undo' ? 'Undo' : 'Redo';
    const [current, opState] = await Promise.all([readRefState(this.repo), readOpState(this.repo)]);
    if (opState.kind)
      return this.refused(
        stack.at(-1) ? `${verb}: ${stack.at(-1)!.title}` : verb,
        `A ${opState.kind} is in progress. Continue or abort it first.`,
        'operationInProgress',
      );
    const settled = !!this.pending;
    if (settled) await this.settlePending();
    const last = stack.at(-1);
    if (entryId !== undefined && last?.id !== entryId) {
      return this.refused(
        verb,
        last
          ? `${quote(last.title)} was done since. Undo that first (the Undo button at the top steps back one operation at a time).`
          : 'That operation can no longer be undone.',
        'stale',
      );
    }
    return this.travelTo(direction, settled ? await readRefState(this.repo) : current);
  }

  private ignoredRefusal(title: string, verb: string, path: string): OperationResult {
    return this.refused(
      title,
      `${verb} would overwrite the ignored file ${path}. Move it to a safe place and try again.`,
      'dirtyWorkTree',
    );
  }

  /** Neither the ref state nor a normal worktree snapshot accounts for ignored files. */
  private async protectRecovery(
    title: string,
    verb: string,
    targets: (string | undefined)[],
  ): Promise<OperationResult | undefined> {
    for (const target of new Set(targets)) {
      if (!target) continue;
      const [path] = await ignoredInWay(this.repo, await incomingPaths(this.repo, target));
      if (path) return this.ignoredRefusal(title, verb, path);
    }
    return undefined;
  }

  /** Mixed reset changes only HEAD and the index. Its target commit tells us exactly
   * what was staged afterwards, even when it left a dirty working tree or HEAD stayed put. */
  private async moveMixedReset(
    entry: JournalEntry,
    direction: 'undo' | 'redo',
    title: string,
  ): Promise<OperationResult | undefined> {
    const undo = direction === 'undo';
    const from = undo ? entry.after : entry.before;
    const to = undo ? entry.before : entry.after;
    if (
      !from.head ||
      !to.head ||
      from.branch !== to.branch ||
      !sameState(await readRefState(this.repo), from)
    )
      return this.refused(title, 'The repository changed while waiting for Git.', 'stale');

    const expected = !undo && entry.snapshot ? `${entry.snapshot}^1` : from.head;
    const target = undo && entry.snapshot ? `${entry.snapshot}^1` : to.head;
    const changed = `The staging area changed since ${undo ? 'the reset' : 'Undo'}. ${undo ? 'Undo' : 'Redo'} would replace those changes.`;
    if (!(await indexMatches(this.repo, expected))) return this.refused(title, changed, 'dirtyWorkTree');

    // Only move the ref this reset owns, and only from the expected commit.
    // Reversing all ref changes on failure could delete another client's new branch.
    const ref = from.branch ? `refs/heads/${from.branch}` : 'HEAD';
    const move = (old: string, next: string, label: string) =>
      this.repo.git(['update-ref', '--no-deref', '-m', `lanefold: ${label}`, ref, next, old], { label });
    const moves = from.head !== to.head;
    if (moves) await move(from.head, to.head, title);
    try {
      if (moves) {
        // A hook or another client could have staged something as HEAD moved.
        if (!(await indexMatches(this.repo, expected))) throw new Error(changed);
        if (!sameState(await readRefState(this.repo), to))
          throw new Error('The repository changed while moving HEAD.');
      }
      // Two-tree merge against the expected index. -i keeps Git off the working tree.
      await this.repo.git(['read-tree', '-i', '-m', expected, target], { label: title });
    } catch (error) {
      if (moves) {
        try {
          await move(to.head, from.head, `rollback of ${title}`);
        } catch (rollback) {
          throw new Error(
            `Could not restore ${ref}. Check the branch and staging area. ${describeError(rollback)}`,
            { cause: rollback },
          );
        }
      }
      throw error;
    }
  }

  private async travelTo(direction: 'undo' | 'redo', current: RefState): Promise<OperationResult> {
    const stack = direction === 'undo' ? this.undoStack : this.redoStack;
    const entry = stack.at(-1);
    const verb = direction === 'undo' ? 'Undo' : 'Redo';
    if (!entry) return this.refused(verb, `Nothing to ${direction}.`);
    const title = `${verb}: ${entry.title}`;
    const from = direction === 'undo' ? entry.after : entry.before;
    const to = direction === 'undo' ? entry.before : entry.after;

    if (!sameState(current, from)) {
      return this.refused(
        title,
        `The repository changed since ${quote(entry.title)} (${describeRefs(from, current, 'changes').text}). ${verb} could lose that work, so it was not done.`,
        'stale',
      );
    }
    // A branch checked out in another worktree is that worktree's: moving it would change the
    // commit under its files.
    const elsewhere = await this.checkedOutElsewhere();
    const busy = diffRefStates(current, to).find((change) => elsewhere.has(change.ref));
    if (busy) {
      return this.refused(
        title,
        `${shortRef(busy.ref)} is checked out in another worktree (${elsewhere.get(busy.ref)}); ${verb} would change it under that worktree.`,
        'branchInWorktree',
      );
    }
    if (
      entry.snapshot &&
      (direction === 'undo' || entry.afterFiles || entry.mixedReset) &&
      !(await snapshotExists(this.repo, entry.snapshot))
    ) {
      return this.refused(
        title,
        `The safety snapshot of ${quote(entry.title)} is no longer in the repository, so ${verb} cannot bring the files back.`,
        'snapshotGone',
      );
    }
    if (entry.stash || entry.afterFiles) return this.undoExact(entry, title);
    const restoreFiles = direction === 'undo' && !entry.mixedReset && entry.snapshot;
    let untrackedSaved = false;
    if (restoreFiles && !entry.paths) {
      const tree = await this.data.workingTree();
      if (tree.staged + tree.unstaged + tree.conflicted > 0) {
        return this.refused(title, 'Commit or stash the changes you made since, then undo.', 'dirtyWorkTree');
      }
      // Untracked files survive the reset; one could be overwritten by the restore, so keep a
      // snapshot of them too.
      if (tree.untracked > 0) {
        await takeSnapshot(this.repo, `undo of ${entry.title}`);
        untrackedSaved = true;
      }
    }
    if (restoreFiles && entry.stoppedTracking) {
      // Tracked again since, with something else staged: putting the index back would drop that.
      const changed = await stagedSince(this.repo, entry.snapshot!, entry.stoppedTracking);
      if (changed !== undefined) {
        return this.refused(
          title,
          `${changed} is tracked again since ${quote(entry.title)}; Undo would replace what is staged of it. Unstage it first.`,
          'dirtyWorkTree',
        );
      }
    }
    if (!(await this.waitForLock()))
      return this.refused(
        title,
        'Another git process is using the repository (index.lock exists).',
        'lockFile',
      );

    const soft = entry.kind === 'commit' || entry.kind === 'amendInto' || !!entry.keepFiles;
    const movesFiles =
      !entry.mixedReset && current.head !== to.head && (!soft || current.branch !== to.branch);
    const blocked = await this.protectRecovery(title, verb, [
      movesFiles ? to.head : undefined,
      restoreFiles && !entry.paths ? entry.snapshot : undefined,
    ]);
    if (blocked) return blocked;

    // Validate the entire selection after any lock wait, before moving refs or writing files.
    if (restoreFiles && entry.paths?.length) {
      const saved = entry.pathsAfter;
      const ignored = await ignoredInWay(this.repo, entry.paths).catch(() => undefined);
      if (!ignored)
        return this.refused(
          title,
          'Undo cannot check for ignored files. Check folder permissions and try again.',
          'dirtyWorkTree',
        );
      const unsafe = ignored.find((path) => !saved?.[path] || !isRegularFile(this.repo, path));
      if (unsafe) return this.ignoredRefusal(title, verb, unsafe);

      const now = await fingerprintPaths(this.repo, entry.paths);
      for (const path of entry.paths) {
        const previous = saved && Object.hasOwn(saved, path) ? saved[path] : undefined;
        const reason = pathRestoreConflict(path, previous, now[path]);
        if (reason) return this.refused(title, reason, 'dirtyWorkTree');
      }
    }

    // (A typed command that did nothing but rename a branch is undone like Lanefold's own.)
    const renamed =
      entry.kind === 'renameBranch' || entry.kind === 'runGit' ? renamedBranches(from, to) : undefined;
    let moved = false;
    /** What git printed switching: files it could not replace, say. */
    let printed = '';
    try {
      if (entry.mixedReset) {
        const refused = await this.moveMixedReset(entry, direction, title);
        if (refused) return refused;
      } else {
        // A rename moves the branch's config (upstream) and reflog too: rename back, not re-create.
        if (renamed)
          await this.repo.git(['branch', '-m', '--end-of-options', renamed.from, renamed.to], {
            label: title,
          });
        // Undoing a commit, or an amend with staged changes, brings those changes back as staged.
        else printed = await moveRefs(this.repo, current, to, `lanefold: ${title}`, soft);
        moved = true;
      }
      // Branches it deleted come back with their settings (their upstream); Redo deletes those
      // again, as git did. The branches matter most: the settings are put back as far as they go.
      if (entry.branchSettings)
        await this.settleBranchSettings(entry.branchSettings, to, title).catch(() => undefined);
      if (restoreFiles && entry.stoppedTracking)
        await restoreIndexPaths(this.repo, entry.snapshot!, entry.stoppedTracking);
      if (restoreFiles && entry.paths) await restorePaths(this.repo, entry.snapshot!, entry.paths);
      else if (restoreFiles) await restoreSnapshot(this.repo, entry.snapshot!, to.head);
      if (restoreFiles && entry.cleaned) await restoreDeleted(this.repo, entry.snapshot!);
    } catch (error) {
      // Files that cannot come back must not leave the refs moved: all or nothing.
      if (moved) {
        if (renamed)
          await this.repo
            .git(['branch', '-m', '--end-of-options', renamed.to, renamed.from], { label: title })
            .catch(() => undefined);
        else
          await readRefState(this.repo)
            .then((now) => moveRefs(this.repo, now, from, `lanefold: rollback of ${title}`))
            .catch(() => undefined);
      }
      const gitError = error instanceof GitError ? error : undefined;
      return {
        status: 'failed',
        title,
        message: gitError ? describeGitFailure(gitError) : String(error),
        errorKind: gitError?.kind,
        files: gitError?.files,
      };
    }
    stack.pop();
    // A discard is not redone (the files are simply discarded again if wanted), nor is what
    // else changes files rather than refs: a clean, files no longer tracked.
    const discard =
      entry.kind === 'discard' ||
      entry.kind === 'restoreFiles' ||
      entry.kind === 'discardLines' ||
      entry.kind === 'stopTracking' ||
      entry.kind === 'clean';
    const redoable = !(direction === 'undo' && entry.paths && discard);
    if (redoable) (direction === 'undo' ? this.redoStack : this.undoStack).push(entry);
    this.persist();
    const after = await readRefState(this.repo);
    const summary = describeRefs(current, after, 'changes');
    const restored = entry.mixedReset
      ? ' Staging area restored. Files on disk unchanged.'
      : !restoreFiles
        ? ''
        : entry.stoppedTracking
          ? ' Tracked again, as before.'
          : entry.cleaned
            ? ' The deleted files are back.'
            : ' Uncommitted changes restored.';
    // Files came back, not refs: saying that says it all.
    const moves =
      (restored || entry.stoppedTracking || entry.cleaned) && summary.text === NOTHING_CHANGED
        ? ''
        : `${summary.text}.`;
    const saved = untrackedSaved ? ' (Untracked files were saved to a snapshot first.)' : '';
    // Files the switch went on past, with their old content still.
    const stale = await staleFiles(this.repo, printed, current.head, { label: title });
    return {
      status: 'done',
      title,
      outcome: `${direction === 'undo' ? 'Undid' : 'Redid'} ${quote(entry.title)}`,
      ...resultMessage(
        summary,
        `${moves}${restored}${saved}`.trim() + (stale ? ` ${describeStaleFiles(stale)}` : ''),
      ),
      ...(stale ? { errorKind: 'fileInUse', files: stale.map((file) => file.path) } : {}),
      redoable: direction === 'undo' && redoable,
      // Redone, it can be undone again (the toast offers it).
      entry: direction === 'redo' ? entry : undefined,
    };
  }

  /** Puts back the settings of branches `to` has, and deletes those of branches it does not. */
  private async settleBranchSettings(
    settings: NonNullable<JournalEntry['branchSettings']>,
    to: RefState,
    label: string,
  ): Promise<void> {
    for (const [branch, values] of Object.entries(settings)) {
      if (to.refs[`refs/heads/${branch}`]) await restoreBranchSettings(this.repo, branch, values, label);
      else await removeBranchSettings(this.repo, branch, label);
    }
  }

  /**
   * Undoes an operation journaled with its exact effect on the files and the stash list (the
   * stash operations): the index and working tree come back from the snapshot only if they are
   * still exactly as the operation left them, and the stash list change is reversed. These
   * entries are not redone.
   */
  private async undoExact(entry: JournalEntry, title: string): Promise<OperationResult> {
    const files = entry.afterFiles;
    if (files && entry.snapshot) {
      const now = await readWorkState(this.repo);
      if (!sameWorkState(now, files)) {
        return this.refused(
          title,
          `Files changed since ${quote(entry.title)}; Undo would overwrite those changes, so it was not done. Commit or stash them first.`,
          'dirtyWorkTree',
        );
      }
    }
    if (!(await this.waitForLock()))
      return this.refused(
        title,
        'Another git process is using the repository (index.lock exists).',
        'lockFile',
      );
    if (files && entry.snapshot) {
      // Switching back first resets the current checkout, then restores the old files.
      const moving =
        headMoved(entry.after, entry.before) || diffRefStates(entry.after, entry.before).length > 0;
      const blocked = await this.protectRecovery(
        title,
        'Undo',
        moving ? [entry.after.head, entry.before.head, entry.snapshot] : [entry.snapshot],
      );
      if (blocked) return blocked;
    }
    const done: string[] = [];
    try {
      if (files && entry.snapshot && headMoved(entry.after, entry.before)) {
        // Changes carried to another branch: go back, and they come back exactly as they were.
        await this.switchBackExactly(entry, files, title, await this.broughtUntracked(entry));
        done.push(`Back on ${entry.before.branch ?? short(entry.before.head)}, files restored`);
      } else if (files && entry.snapshot && diffRefStates(entry.after, entry.before).length > 0) {
        // Changes carried through a cherry-pick or revert: the branch goes back, and they too.
        await this.switchBackExactly(entry, files, title);
        done.push(`files restored, ${describeRefs(entry.after, entry.before, 'changes').text}`);
      } else if (files && entry.snapshot) {
        await restoreExact(this.repo, entry.snapshot, files, files.worktree);
        done.push('Files restored');
      }
      const { created, removed } = entry.stash ?? {};
      if (created) {
        if (entry.snapshot && files && !(await verifySnapshot(this.repo, entry.snapshot)))
          throw new Error('The restored files or staging area differ from the snapshot. The stash was kept.');
        const made = (await readStashList(this.repo)).find((stash) => stash.sha === created);
        if (made) {
          await this.repo.git(['stash', 'drop', '-q', `stash@{${made.index}}`], { label: title });
          done.push('stash removed');
        }
      }
      if (removed && isObjectId(removed.sha)) {
        const list = await readStashList(this.repo);
        if (!list.some((stash) => stash.sha === removed.sha)) {
          await restoreStash(this.repo, removed, title);
          done.push('stash back on the list');
        }
      }
    } catch (error) {
      const gitError = error instanceof GitError ? error : undefined;
      return {
        status: 'failed',
        title,
        message: gitError ? describeGitFailure(gitError) : String(error),
        errorKind: gitError?.kind,
        files: gitError?.files,
      };
    }
    this.undoStack.pop();
    this.persist();
    const message = done.join(', ');
    return {
      status: 'done',
      title,
      outcome: `Undid ${quote(entry.title)}`,
      message: message ? `${message[0]!.toUpperCase()}${message.slice(1)}.` : 'Nothing to restore.',
    };
  }

  /**
   * The untracked files a branch from a stash brought with the stash's changes. Going back, the
   * branch left may track files of those names: they are removed first (the files as they were
   * before come back from the snapshot after).
   */
  private async broughtUntracked(entry: JournalEntry): Promise<readonly string[]> {
    const stash = entry.kind === 'stashBranch' ? entry.stash?.removed : undefined;
    return stash && isObjectId(stash.sha) ? readStashUntracked(this.repo, stash.sha) : [];
  }

  /**
   * Undoes an operation that carried uncommitted changes (a checkout, a cherry-pick): the files
   * (exactly as it left them, which the caller checked) are snapshotted, cleared, HEAD and the
   * refs go back, and the files come back exactly as they were before. Any failure puts things
   * back as they were.
   */
  private async switchBackExactly(
    entry: JournalEntry,
    files: WorkState,
    title: string,
    /** Untracked files the operation brought, which the switch back must not find in its way. */
    brought: readonly string[] = [],
  ): Promise<void> {
    const carried = await takeSnapshot(this.repo, title, this.journalId);
    const message = `lanefold: ${title}`;
    let switched = false;
    try {
      await this.repo.git(['reset', '--hard', '--quiet'], { label: title });
      if (brought.length > 0)
        await this.repo.git(['clean', '-f', '-q', ...filePaths(...brought)], { label: title });
      await moveRefs(this.repo, entry.after, entry.before, message);
      switched = true;
      await restoreExact(this.repo, entry.snapshot!, files, entry.before.head);
    } catch (error) {
      if (switched)
        await readRefState(this.repo)
          .then((now) => moveRefs(this.repo, now, entry.after, `lanefold: rollback of ${title}`))
          .catch(() => undefined);
      await this.repo.git(['reset', '--hard', '--quiet'], { label: title }).catch(() => undefined);
      await restoreSnapshot(this.repo, carried, entry.after.head).catch(() => undefined);
      throw error;
    }
  }

  /** See `conflict.take` in the protocol. */
  takeSide(paths: readonly string[], side: ConflictSide, edited?: 'ask' | 'leave') {
    return this.enqueue(async () => {
      if (side !== 'ours' && side !== 'theirs') throw new Error(`Unknown side: ${String(side)}`);
      return this.conflictFiles.take(paths, side, await this.conflictOrigin(), edited);
    });
  }

  /** See `conflict.reopen` in the protocol. */
  reopenConflicts(paths: readonly string[]) {
    return this.enqueue(async () => this.conflictFiles.reopen(paths, await this.conflictOrigin()));
  }

  /** Forgets the conflicts settled where there is no operation to continue: the list is done with. */
  forgetConflicts(): Promise<void> {
    return this.enqueue(async () => {
      if ((await readOpState(this.repo)).kind) return;
      await this.conflictFiles.forget();
      this.conflictsSeen = undefined;
      if (!this.stop) return;
      this.stop = undefined;
      this.persist();
    });
  }

  /** What is known of the stop the conflicts are from. */
  private async conflictOrigin(): Promise<ConflictOrigin> {
    const read = await readOpState(this.repo);
    const state = read.kind ? read : await this.appliedConflicts(read);
    // The very conflicts of the record: a rebase may have gone on elsewhere to another step.
    const seen =
      this.stop?.conflicts &&
      this.stop.conflicts === (await this.conflictFiles.identity()) &&
      this.stop.origin === (read.kind ? await operationOrigin(this.repo, read) : await this.appliedOrigin());
    return { files: (seen && this.stop?.files.worktree) || undefined, names: markerNames(state) };
  }

  /**
   * Resolves a conflict over a submodule by recording one side's commit for it in the index (a
   * gitlink has no contents to merge). Its folder is left as it is: the result says what is
   * checked out there.
   */
  recordSubmoduleConflict(
    path: string,
    side: 'ours' | 'theirs',
  ): Promise<{ readonly recorded: string; readonly checkedOut?: string }> {
    return this.enqueue(async () => {
      if (side !== 'ours' && side !== 'theirs') throw new Error(`Unknown side: ${String(side)}`);
      const [conflict] = await readSubmoduleConflicts(this.repo, [path]);
      if (!conflict) throw new Error(`${path} is not a conflicted submodule.`);
      const commit = side === 'ours' ? conflict.ours : conflict.theirs;
      if (!commit)
        throw new Error(
          `The ${side === 'ours' ? 'current' : 'incoming'} side removed ${path}: record the other side’s commit, or remove it (git rm).`,
        );
      // A stage 0 entry replaces the conflict's stages: the path is resolved.
      await this.repo.git(['update-index', '--cacheinfo', `160000,${commit},${conflict.path}`], {
        label: `Record ${commit.slice(0, 8)} for ${conflict.path}`,
      });
      return { recorded: commit, checkedOut: conflict.checkedOut };
    });
  }

  /** Branches checked out in other worktrees of this repository, with the worktree's folder. */
  private async checkedOutElsewhere(): Promise<Map<string, string>> {
    const worktrees = await readWorktrees(this.repo).catch(() => []);
    return new Map(
      worktrees
        .filter((worktree) => !worktree.current && worktree.branch)
        .map((worktree) => [`refs/heads/${worktree.branch!}`, worktree.path]),
    );
  }

  dispose(): void {
    // Nothing would be left to stop it, or to say how it ended.
    this.stopBisectRun();
    this.onDidProgressEmitter.dispose();
    this.fetches.dispose();
    this.onDidChangeEmitter.dispose();
    this.plans.clear();
  }
}
