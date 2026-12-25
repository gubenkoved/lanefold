import { randomUUID } from 'node:crypto';
import { plural, summarizePaths } from '../util/wording';
import type { FetchChoicePreview } from '../../shared/fetchChoice';
import type { HeadInfo, RefsSnapshot, WorkingTreeSummary, WorktreeChanges } from '../../shared/models';
import type {
  CleanPreview,
  Operation,
  OperationKind,
  MergePreview,
  OperationPlan,
  UndoReach,
  OpState,
  PlannedCommand,
  PlanNotice,
  PullPreview,
  PushPreview,
  RefChange,
  RefState,
  RebasePreview,
  RewritePreview,
} from '../../shared/operations';
import type { RewriteEntry } from '../../shared/rewrite';
import type { Range, RebaseScript } from '../rebase/rewrite';
import { pushDestinations } from '../repo/remotes';
import type { RemoteTags } from '../repo/remoteTags';
import type { BranchSettings } from '../repo/branchSettings';
import type { SplitStep } from '../rebase/split';
import type { Repository } from '../repo/repository';
import type { StopRecord } from './opState';
import { planBisectMark, planBisectRun, planBisectStart } from './plans/bisect';
import {
  planCheckout,
  planCreateBranch,
  planCreateTag,
  planDeleteBranch,
  planDeleteBranches,
  planDeleteTag,
  planDeleteTags,
  planMoveBranch,
  planRenameBranch,
  planReset,
  planSetUpstream,
} from './plans/branches';
import {
  planApplyFileChanges,
  planApplyPatch,
  planCommit,
  planDiscard,
  planDiscardLines,
  planRestoreFiles,
  planSetIdentity,
  planStashApply,
  planStashDrop,
  planStashPush,
} from './plans/changes';
import { planControl } from './plans/control';
import { planChooseFetched } from './plans/fetchChoice';
import { planCherryPick, planMerge, planRebase, planRevert } from './plans/history';
import {
  planAddRemote,
  planRemoveRemote,
  planRenameRemote,
  planSetRemoteUrl,
  withoutCredentials,
} from './plans/remotes';
import { planAmendInto, planRewrite } from './plans/rewrite';
import { planStartSplit } from './plans/split';
import { planStashBranch, planStashStore } from './plans/stashes';
import { planRunGit } from './plans/typed';
import {
  planAddSubmodule,
  planDeinitSubmodules,
  planSyncSubmodules,
  planUpdateSubmodules,
} from './plans/submodules';
import {
  commitPushDestination,
  planDeleteRemoteBranch,
  planDeleteRemoteBranches,
  planDeleteRemoteTag,
  planFetch,
  planPull,
  planPush,
  planPushTag,
} from './plans/sync';
import { planMoveTag } from './plans/tags';
import type { CleanItem } from './cleanReview';
import { planClean, planStopTracking } from './plans/tidy';
import { planAddWorktree, planRemoveWorktree } from './plans/worktrees';
import { undoReach } from './undoReach';
import { actionLabel } from './verbs';

/** Everything a planner looks at; read once per plan. */
export interface PlanContext {
  readonly repo: Repository;
  readonly state: RefState;
  readonly head: HeadInfo;
  readonly refs: RefsSnapshot;
  readonly opState: OpState;
  readonly workingTree: WorkingTreeSummary;
  /** History editing is possible (Lanefold's sequence editor script is available). */
  readonly canRewrite: boolean;
  /** Lanefold's sequence editor, for plans that change a rebase's todo. */
  readonly rebaseScript?: RebaseScript;
  /** The changed files, read on demand (only some plans need them). */
  readonly worktreeChanges: () => Promise<WorktreeChanges>;
  /** What the remotes have of tags, as Lanefold last read it (none known when absent). */
  readonly remoteTags?: RemoteTags;
  /** The branches each remote had when it was last asked for all of them, by its name. */
  readonly remoteBranches?: ReadonlyMap<string, readonly string[]>;
  /** What git left when the operation in progress stopped (if Lanefold ran it). */
  readonly stop?: StopRecord;
  /** The operation Lanefold started that git stopped in (a history edit, a pull…). */
  readonly started?: { readonly kind: OperationKind; readonly title: string };
}

/** What running a history edit needs beyond the commands shown. */
export interface RewriteExecution {
  readonly range: Range;
  /** Normalized entries, oldest first. */
  readonly entries: readonly RewriteEntry[];
  /** `git rebase` arguments. */
  readonly args: readonly string[];
  /** A command to run after each resulting commit (`exec` lines in the todo). */
  readonly exec?: string;
  /** A rebase nobody arranged: where git stops, it is called a rebase and not a history edit. */
  readonly plain?: boolean;
}

/** A plan plus what the executor needs that the webview does not. */
export interface PlanRecord {
  readonly plan: OperationPlan;
  readonly pushDestination?: string | null;
  /** Check before the first local step and again before each subsequent push. */
  readonly verifyPush?: () => Promise<boolean>;
  /** Ref state the plan was made against (re-checked before running). */
  readonly expected: RefState;
  /** Take a working-tree snapshot first (the operation can discard uncommitted work). */
  readonly snapshot: boolean;
  /** 'none': no operation may be in progress; otherwise the one it continues/aborts. */
  readonly requiresOpState: 'none' | NonNullable<OpState['kind']>;
  /** History edits run through the planned rebase instead of `plan.commands`. */
  readonly rewrite?: RewriteExecution;
  /** It lays merges out in a straight line where they are: the files should end up the same. */
  readonly flattens?: boolean;
  /** Reviewed commits, target first. Only the new commit is folded into the target. */
  readonly amendRange?: readonly string[];
  /** Files Undo restores from the snapshot (instead of the whole working tree). */
  readonly restorePaths?: readonly string[];
  /** Undo restores the snapshot exactly, if the files are still as the operation left them. */
  readonly exactUndo?: boolean;
  /** Files and folders it takes out of the index: Undo puts them back from the snapshot. */
  readonly stopsTracking?: readonly string[];
  /** It deletes untracked files: Undo brings back those of the snapshot that are gone. */
  readonly cleans?: boolean;
  /** All Clean targets, including entries not visible in the preview. */
  readonly cleanItems?: readonly CleanItem[];
  /**
   * Runs once the commands went through, as part of the operation: what it does that is no git
   * command (a line added to an ignore file). A failure fails the operation.
   */
  readonly afterCommands?: () => Promise<void>;
  /** Stash operations: what they do to the stash list. */
  readonly stash?: StashEffect;
  /**
   * Abort and skip: changes made since git stopped are saved (as a stash) before git discards
   * them. Decided when it runs, from the files as they are then.
   */
  readonly protectWork?: boolean;
  /** Names the commands use, with the commit each named when planned: refused if one moved. */
  readonly pinned?: readonly { readonly rev: string; readonly sha: string }[];
  /** Ignored files the operation overwrites: kept in the snapshot too (git treats them as expendable). */
  readonly snapshotIgnored?: readonly string[];
  /** The commands as git runs them, when `plan.commands` shows them with credentials hidden. */
  readonly commands?: readonly PlannedCommand[];
  /** Splitting a commit at a history edit's stop: this step runs instead of `plan.commands`. */
  readonly split?: SplitStep;
  /** A step inside the stopped operation (a part committed while splitting): journaled with it. */
  readonly duringStop?: boolean;
  /** What commands read on stdin, by index in `plan.commands` (a patch Lanefold built). */
  readonly stdin?: Readonly<Record<number, Buffer>>;
  /** Checked right before running: why the plan no longer fits (refused as stale), or undefined. */
  readonly recheck?: () => Promise<string | undefined>;
  /** After merge --squash, check the exact staged result before running git commit. */
  readonly verifySquash?: () => Promise<boolean>;
  /** What the confirmation says once it ran (instead of how the refs moved). */
  readonly doneMessage?: string;
  /** Environment for the commands, besides the reflog message. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * The commands set uncommitted changes aside first (a stash) and bring them back last; when git
   * stops in between, they come back once the stopped operation is done or aborted.
   */
  readonly carries?: boolean;
  readonly compareTarget?: string;
  /**
   * Runs when a command fails, before anything looks at what git left: the plan commits nothing,
   * so there is nothing to continue. Git forgets the cherry-pick or revert it would take to be
   * in progress after a conflict (`--quit`); what was applied stays, conflicts and all.
   */
  readonly afterStop?: readonly string[];
  /** What the confirmation's headline says once it ran (instead of the title in the past tense). */
  readonly outcome?: string;
  /** Settings of the branches it deletes (see JournalEntry.branchSettings). */
  readonly branchSettings?: Readonly<Record<string, BranchSettings>>;
  /**
   * By index in the commands: what the commands before that one did, which git does not take
   * back when it fails (a branch deleted here, before deleting it from its remote failed). The
   * failure says so first.
   */
  readonly doneFirst?: Readonly<Record<number, string>>;
  /**
   * A command that decides a bisect, and the planned command (by index) that runs it on commit
   * after commit (`git bisect run`): that one takes as long as it takes, and can be stopped.
   */
  readonly bisectRun?: { readonly index: number; readonly command: string };
}

/** How a stash operation changes the stash list (journaled so Undo can reverse it). */
export interface StashEffect {
  /** It adds a stash. */
  readonly creates?: boolean;
  /** The stash it acts on: still at this position when it runs, or it is refused. */
  readonly target?: { readonly index: number; readonly sha: string; readonly subject: string };
  /** It removes the target from the list (drop, or pop when the changes apply cleanly). */
  readonly removes?: boolean;
}

function noticeText(text: string, detail?: string | readonly string[]) {
  if (detail && typeof detail !== 'string')
    return { headline: text, text: [text, ...detail].join(' '), lines: detail };
  return detail ? { headline: text, text: `${text} ${detail}` } : { text };
}

export class PlanBuilder {
  readonly commands: PlannedCommand[] = [];
  readonly notices: PlanNotice[] = [];
  readonly changes: RefChange[] = [];
  destructive = false;
  /** What Undo does with it, where that is not all of it (see undoReach). */
  undo: UndoReach | undefined;
  blocked = false;
  snapshot = false;
  orphaned: number | undefined;
  resetFiles: string[] | undefined;
  detachedReview: string | undefined;
  conflicts: OperationPlan['conflicts'];
  rewrite: RewriteExecution | undefined;
  flattens = false;
  /** What the plan does, where that is not what its commands do one after the other. */
  summary: string | undefined;
  amendRange: PlanRecord['amendRange'];
  rewritePreview: RewritePreview | undefined;
  /** A plain rebase: its commits and where it starts, for the review. */
  rebasePreview: RebasePreview | undefined;
  fetchRemotes: readonly string[] | undefined;
  /** A pull: how it brings the incoming commits in, for the review. */
  pullPreview: PullPreview | undefined;
  /** Choosing what is fetched: what stays here and what leaves, for the review. */
  fetchPreview: FetchChoicePreview | undefined;
  /** A push to another branch: where it goes, for the review. */
  syncTarget: OperationPlan['syncTarget'];
  pushRemote: string | undefined;
  pushPreview: PushPreview | undefined;
  /** A push to a branch with commits the one pushed lacks. */
  diverged: OperationPlan['diverged'];
  /** A switch with uncommitted changes in its way: what can become of them. */
  yourChanges: OperationPlan['yourChanges'];
  /** A merge: its two sides, for the review. */
  mergePreview: MergePreview | undefined;
  restorePaths: string[] | undefined;
  exactUndo = false;
  /** See PlanRecord.stopsTracking. */
  stopsTracking: readonly string[] | undefined;
  /** See PlanRecord.cleans. */
  cleans = false;
  afterCommands: PlanRecord['afterCommands'];
  /** A clean: what it would delete, for the review. */
  cleanPreview: CleanPreview | undefined;
  cleanItems: PlanRecord['cleanItems'];
  stash: StashEffect | undefined;
  protectWork = false;
  readonly pinned: { rev: string; sha: string }[] = [];
  snapshotIgnored: string[] | undefined;
  carryOver: OperationPlan['carryOver'];
  /** Blocked for want of a remote (the review sheet offers to add one). */
  needsRemote = false;
  split: SplitStep | undefined;
  duringStop = false;
  stdin: Record<number, Buffer> | undefined;
  recheck: PlanRecord['recheck'];
  verifySquash: PlanRecord['verifySquash'];
  doneMessage: string | undefined;
  env: Record<string, string> | undefined;
  /** The run button’s label, when the operation’s usual verb is not the best one. */
  action: string | undefined;
  /** What makes the plan destructive, in a few words each (see {@link risk}). */
  readonly risks: string[] = [];
  /** Blocked whatever the form says (see {@link block}). */
  impossible = false;
  /** Blocked by a worktree that has the branch checked out (its folder). */
  worktree: string | undefined;
  carries = false;
  compareTarget?: string;
  /** See PlanRecord.afterStop. */
  afterStop: string[] | undefined;
  outcome: string | undefined;
  /** A branch deletion or rename: the branch's upstream, which it can delete or rename there too. */
  remoteBranch: string | undefined;
  /** A rename: the remote of {@link remoteBranch}. */
  upstreamRemote: string | undefined;
  branchSettings: Record<string, BranchSettings> | undefined;
  /** See PlanRecord.doneFirst. */
  readonly doneFirst: Record<number, string> = {};
  /** See PlanRecord.bisectRun. */
  bisectRun: PlanRecord['bisectRun'];

  command(
    args: string[],
    explanation: string,
    flags: [string, string][] = [],
    options: { onFailure?: string[]; fallback?: string[] } = {},
  ): void {
    this.commands.push({
      args,
      explanation,
      flags: flags.map(([flag, meaning]) => ({ flag, meaning })),
      ...options,
    });
  }

  notice(level: PlanNotice['level'], text: string, detail?: string): void {
    this.notices.push({ level, ...noticeText(text, detail) });
  }

  /**
   * Blocks the plan, saying why. `field`: the form input it is about; `missing`: only for want
   * of input (an empty name); `final`: nothing in the form can change it.
   */
  block(
    text: string,
    options: {
      field?: string;
      missing?: boolean;
      final?: boolean;
      detail?: string | readonly string[];
      paths?: readonly string[];
    } = {},
  ): void {
    this.blocked = true;
    if (options.final) this.impossible = true;
    this.notices.push({
      level: 'danger',
      ...noticeText(text, options.detail),
      ...(options.paths?.length ? { paths: options.paths } : {}),
      ...(options.field ? { field: options.field } : {}),
      ...(options.missing ? { missing: true } : {}),
    });
  }

  /** Marks the plan destructive, saying how in a few words (“Discards changes”). */
  risk(label: string): void {
    this.destructive = true;
    if (!this.risks.includes(label)) this.risks.push(label);
  }
}

/** Continue, skip and abort go on with (or stop) what git is in the middle of, as does splitting. */
export const isControl = (operation: Operation) =>
  operation.kind === 'continue' ||
  operation.kind === 'skip' ||
  operation.kind === 'abort' ||
  operation.kind === 'startSplit';

/** Plans an operation: commands, predicted effects and everything worth knowing first. */
export async function planOperation(ctx: PlanContext, operation: Operation): Promise<PlanRecord> {
  const b = new PlanBuilder();
  const control = isControl(operation);
  // Committing the parts of a commit being split is how that history edit goes on.
  const splitPart = operation.kind === 'commit' && !!ctx.opState.split?.opened;
  // Marking commits is how a bisect goes on, by hand or by a command: it needs one in progress.
  const bisectStep = operation.kind === 'bisectMark' || operation.kind === 'bisectRun';
  // Settings, not history: fine whatever git is in the middle of (a merge cannot be concluded
  // before git knows who you are).
  const settings = operation.kind === 'setIdentity';
  // A command typed in the console runs whatever git is in the middle of: it may be the way on.
  const typed = operation.kind === 'runGit';
  if (!control && !bisectStep && !settings && !splitPart && !typed && ctx.opState.kind) {
    b.block(
      ctx.opState.kind === 'bisect'
        ? 'A bisect is in progress. Finish or stop it first.'
        : `A ${ctx.opState.kind} is in progress. Continue or abort it first.`,
      { final: true },
    );
  }
  let title: string;
  let pushDestination: string | null | undefined;
  switch (operation.kind) {
    case 'checkout':
      title = await planCheckout(ctx, operation, b);
      break;
    case 'createBranch':
      title = await planCreateBranch(ctx, operation, b);
      break;
    case 'deleteBranch':
      title = await planDeleteBranch(ctx, operation, b);
      break;
    case 'deleteBranches':
      title = await planDeleteBranches(ctx, operation, b);
      break;
    case 'deleteRemoteBranch':
      title = await planDeleteRemoteBranch(ctx, operation, b);
      break;
    case 'deleteRemoteBranches':
      title = await planDeleteRemoteBranches(ctx, operation, b);
      break;
    case 'setUpstream':
      title = await planSetUpstream(ctx, operation, b);
      break;
    case 'renameBranch':
      title = await planRenameBranch(ctx, operation, b);
      break;
    case 'moveBranch':
      title = await planMoveBranch(ctx, operation, b);
      break;
    case 'createTag':
      title = await planCreateTag(ctx, operation, b);
      break;
    case 'deleteTags':
      title = planDeleteTags(ctx, operation, b);
      break;
    case 'deleteTag':
      title = await planDeleteTag(ctx, operation, b);
      break;
    case 'moveTag':
      title = await planMoveTag(ctx, operation, b);
      break;
    case 'reset':
      title = await planReset(ctx, operation, b);
      break;
    case 'cherryPick':
      title = await planCherryPick(ctx, operation, b);
      break;
    case 'revert':
      title = await planRevert(ctx, operation, b);
      break;
    case 'merge':
      title = await planMerge(ctx, operation, b);
      break;
    case 'rebase':
      title = await planRebase(ctx, operation, b);
      break;
    case 'rewrite':
      title = await planRewrite(ctx, operation, b);
      break;
    case 'amendInto':
      title = await planAmendInto(ctx, operation, b);
      break;
    case 'commit':
      title = await planCommit(ctx, operation, b);
      if (operation.pushFrom) {
        // (The push that follows is an operation of its own.)
        b.undo = { takes: 'all', text: 'Undo takes back the commit, not the push' };
        const { branch, head } = operation.pushFrom;
        if (branch !== ctx.state.branch || head !== ctx.state.head) {
          b.block('The branch or its tip changed. Check the staged files again.', { final: true });
        } else if (branch && !b.blocked) {
          pushDestination = (await commitPushDestination(ctx.repo, branch))?.key ?? null;
        }
      }
      break;
    case 'setIdentity':
      title = planSetIdentity(operation, b);
      break;
    case 'discard':
      title = await planDiscard(ctx, operation, b);
      break;
    case 'restoreFiles':
      title = await planRestoreFiles(ctx, operation, b);
      break;
    case 'stopTracking':
      title = await planStopTracking(ctx, operation, b);
      break;
    case 'clean':
      title = await planClean(ctx, operation, b);
      break;
    case 'discardLines':
      title = await planDiscardLines(ctx, operation, b);
      break;
    case 'applyPatch':
      title = await planApplyPatch(ctx, operation, b);
      break;
    case 'applyFileChanges':
      title = await planApplyFileChanges(ctx, operation, b);
      break;
    case 'stashPush':
      title = planStashPush(ctx, operation, b);
      break;
    case 'stashApply':
      title = await planStashApply(ctx, operation, b);
      break;
    case 'stashDrop':
      title = await planStashDrop(ctx, operation, b);
      break;
    case 'stashBranch':
      title = await planStashBranch(ctx, operation, b);
      break;
    case 'stashStore':
      title = await planStashStore(ctx, operation, b);
      break;
    case 'fetch':
      title = await planFetch(ctx, operation, b);
      break;
    case 'pull':
      title = await planPull(ctx, operation, b);
      break;
    case 'push':
      title = await planPush(ctx, operation, b);
      break;
    case 'pushTag':
      title = await planPushTag(ctx, operation, b);
      break;
    case 'bisectStart':
      title = await planBisectStart(ctx, operation, b);
      break;
    case 'addWorktree':
      title = await planAddWorktree(ctx, operation, b);
      break;
    case 'removeWorktree':
      title = await planRemoveWorktree(ctx, operation, b);
      break;
    case 'updateSubmodules':
      title = await planUpdateSubmodules(ctx, operation, b);
      break;
    case 'addSubmodule':
      title = await planAddSubmodule(ctx, operation, b);
      break;
    case 'syncSubmodules':
      title = await planSyncSubmodules(ctx, operation, b);
      break;
    case 'deinitSubmodules':
      title = await planDeinitSubmodules(ctx, operation, b);
      break;
    case 'bisectMark':
      title = await planBisectMark(ctx, operation, b);
      break;
    case 'bisectRun':
      title = planBisectRun(ctx, operation, b);
      break;
    case 'deleteRemoteTag':
      title = await planDeleteRemoteTag(ctx, operation, b);
      break;
    case 'addRemote':
      title = await planAddRemote(ctx, operation, b);
      break;
    case 'renameRemote':
      title = await planRenameRemote(ctx, operation, b);
      break;
    case 'removeRemote':
      title = await planRemoveRemote(ctx, operation, b);
      break;
    case 'setRemoteUrl':
      title = await planSetRemoteUrl(ctx, operation, b);
      break;
    case 'chooseFetched':
      title = await planChooseFetched(ctx, operation, b);
      break;
    case 'runGit':
      title = planRunGit(operation, b);
      break;
    case 'continue':
    case 'skip':
    case 'abort':
      title = await planControl(ctx, operation, b);
      break;
    case 'startSplit':
      title = await planStartSplit(ctx, b);
      break;
    default:
      // A webview newer than this backend (or a malformed request): never guess.
      title = 'Unsupported operation';
      b.block(`This version of Lanefold cannot run “${String((operation as { kind?: unknown }).kind)}”.`);
  }
  if (b.conflicts?.predicted) {
    const files = b.conflicts.files;
    const summary = summarizePaths(files);
    const headline = files.length
      ? `Predicted conflicts in ${plural(files.length, 'file')}.`
      : 'Predicted conflicts.';
    b.notices.push({
      level: 'warning',
      ...noticeText(
        headline,
        `${summary.text ? summary.text + '. ' : ''}Git will stop so you can resolve them, or abort.`,
      ),
      ...(summary.paths ? { paths: summary.paths } : {}),
    });
  }
  // Credentials written into URLs stay here: the webview sees them hidden, git gets them as written.
  let destinations: OperationPlan['pushDestinations'];
  let verifyPush: PlanRecord['verifyPush'];
  if (!typed && b.commands.some((command) => command.args[0] === 'push')) {
    try {
      if (!b.pushRemote) throw new Error('Missing push remote');
      const captured = await pushDestinations(ctx.repo, b.pushRemote);
      destinations = captured.review;
      verifyPush = () => captured.unchanged().catch(() => false);
    } catch {
      b.block('Cannot verify the push destinations. Check the remote settings and try again.');
    }
  }
  const shown = withoutCredentials(b.commands);
  const plan: OperationPlan = {
    id: randomUUID(),
    operation,
    title,
    summary: b.summary ?? b.commands.map((command) => command.explanation).join(' '),
    commands: shown ?? b.commands,
    notices: b.notices,
    destructive: b.destructive,
    undo: undoReach(operation.kind, b.undo),
    changes: b.changes,
    orphaned: b.orphaned,
    resetFiles: b.resetFiles,
    detachedReview: b.detachedReview,
    conflicts: b.conflicts,
    blocked: b.blocked || undefined,
    carryOver: b.carryOver,
    rewrite: b.rewritePreview,
    rebase: b.rebasePreview,
    fetchRemotes: b.fetchRemotes,
    pull: b.pullPreview,
    fetched: b.fetchPreview,
    syncTarget: b.syncTarget,
    push: b.pushPreview,
    pushDestinations: destinations,
    merge: b.mergePreview,
    needsRemote: b.needsRemote || undefined,
    action: b.action ?? actionLabel(operation),
    risk: b.destructive ? b.risks.join(' · ') || 'Rewrites or discards' : undefined,
    impossible: (b.blocked && b.impossible) || undefined,
    worktree: b.blocked ? b.worktree : undefined,
    remoteBranch: b.remoteBranch,
    upstreamRemote: b.upstreamRemote,
    clean: b.cleanPreview,
    diverged: b.diverged,
    yourChanges: b.yourChanges,
  };
  return {
    plan,
    pushDestination,
    verifyPush,
    expected: ctx.state,
    snapshot: b.snapshot,
    requiresOpState:
      control || settings || splitPart || typed
        ? (ctx.opState.kind ?? 'none')
        : bisectStep
          ? 'bisect'
          : 'none',
    rewrite: b.rewrite,
    flattens: b.flattens || undefined,
    amendRange: b.amendRange,
    restorePaths: b.restorePaths,
    exactUndo: b.exactUndo || undefined,
    stopsTracking: b.stopsTracking,
    cleans: b.cleans || undefined,
    cleanItems: b.cleanItems,
    afterCommands: b.afterCommands,
    stash: b.stash,
    protectWork: b.protectWork || undefined,
    pinned: b.pinned.length > 0 ? b.pinned : undefined,
    snapshotIgnored: b.snapshotIgnored,
    commands: shown ? b.commands : undefined,
    split: b.split,
    duringStop: b.duringStop || undefined,
    stdin: b.stdin,
    recheck: b.recheck,
    verifySquash: b.verifySquash,
    doneMessage: b.doneMessage,
    env: b.env,
    carries: b.carries || undefined,
    compareTarget: b.compareTarget,
    afterStop: b.afterStop,
    outcome: b.outcome,
    branchSettings: b.branchSettings,
    doneFirst: Object.keys(b.doneFirst).length > 0 ? b.doneFirst : undefined,
    bisectRun: b.bisectRun,
  };
}
