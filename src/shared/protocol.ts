import type { BranchStanding, BranchStandings, BranchTips } from './branches';
import type { CodeHost } from './codeHosts';
import type { TopologyChunk } from './graph/topology';
import type { FetchedBranches } from './fetchChoice';
import type { DiffArea, FileHunks, LineSelection, ShortDiff } from './hunks';
import type { IgnoreScope, IgnoreWhat } from './ignore';
import type {
  ChangedFile,
  CommitDetails,
  CommitMeta,
  CommitStats,
  CompareSummary,
  ConsoleEntry,
  DiffSide,
  GitInfo,
  HeadInfo,
  LookSetting,
  LostCommits,
  ReflogEntry,
  RefInfo,
  RefsSnapshot,
  RemoteInfo,
  RepoChangeKind,
  RepoSummary,
  RewriteComparison,
  RewritePairDetails,
  SearchQuery,
  SearchResult,
  Settings,
  StashDetails,
  StashEntry,
  SubmoduleInfo,
  TagDetails,
  TreeEntry,
  TreeMatches,
  ViewConfig,
  WorkingTreeSummary,
  WorktreeChanges,
  WorktreeInfo,
} from './models';
import type {
  CheckoutChoice,
  CheckoutReview,
  ConflictSide,
  ConflictsLeft,
  FetchProgress,
  WorkState,
  Operation,
  OperationPlan,
  OperationResult,
  OpState,
  PullMode,
  UndoInfo,
} from './operations';
import type { RebaseStart, ReplayOptions, RewriteEntry, RewriteRange, RewriteSimulation } from './rewrite';
import type { CommitMatch } from './searchMatch';
import type { CommitSignature, SignatureStatus } from './signature';
import type {
  LanguageStats,
  LineCount,
  LineCounting,
  StatsProgress,
  StatsQuery,
  StatsResult,
  StatsScope,
} from './stats';

export interface LogOpenResult {
  readonly logId: number;
  /** Bytes per object ID (20 SHA-1, 32 SHA-256). */
  readonly oidBytes: number;
  readonly refs: RefsSnapshot;
  readonly workingTree?: WorkingTreeSummary;
  /** True when the view has nothing to show (no chunks will follow, only `log.end`). */
  readonly empty: boolean;
  /**
   * The log starts from recently active refs only (fast first rows). Once loaded, refs whose
   * commits are missing mean the view must be reopened with `complete: true`.
   */
  readonly partial?: boolean;
  /** Only when the view is the history of one file (not of a folder), or of lines of one. */
  readonly file?: FileHistoryNames;
}

/** The names a file had before it was renamed, as far as its history follows them. */
export interface FileHistoryNames {
  /**
   * The earlier names the log includes besides the view's path, the latest first. None while
   * they are not known yet, when the file was never renamed, or when the view does not follow.
   * A log of lines goes on across renames by itself: it is whole before they are known.
   */
  readonly names: readonly string[];
  /** git is still looking for them: a `log.names` event follows. */
  readonly pending: boolean;
}

export interface LogEnd {
  readonly logId: number;
  readonly rowCount: number;
  readonly durationMs: number;
  readonly error?: string;
  readonly cancelled?: boolean;
  /** Multi-repository logs: the repositories whose history stopped with an error (by index). */
  readonly sourceErrors?: Readonly<Record<number, string>>;
}

/** One object store in a multi-repository log: a repository, with any open linked worktrees of it. */
export interface ReposLogSource {
  /** The repository its rows belong to (details, diffs and "Show in" use it). */
  readonly repoId: string;
  /** Other open worktrees of that repository: they share its commits and refs. */
  readonly worktrees: readonly string[];
  /** Where their HEADs are (same order as `worktrees`). */
  readonly worktreeHeads: readonly HeadInfo[];
  readonly refs: RefsSnapshot;
  /** Why its history is not in the log. */
  readonly error?: string;
}

export interface ReposLogOpenResult {
  readonly logId: number;
  /** Bytes per object ID (20 SHA-1, 32 SHA-256). */
  readonly oidBytes: number;
  /** Every repository asked for; rows (`TopologyChunk.repos`) index this list. */
  readonly sources: readonly ReposLogSource[];
  /** True when nothing has history to show (no chunks will follow, only `log.end`). */
  readonly empty: boolean;
  /** Some repository's log starts from its recently active refs only (see `LogOpenResult`). */
  readonly partial?: boolean;
}

export interface DiffRequest {
  readonly repoId: string;
  readonly title: string;
  /** Before; omitted for added files. */
  readonly left?: DiffSide;
  /** After; omitted for deleted files. */
  readonly right?: DiffSide;
}

export interface MultiDiffRequest {
  readonly repoId: string;
  readonly title: string;
  readonly files: readonly ChangedFile[];
  /** Revision of the "before" side (undefined: empty tree). */
  readonly base?: string;
  /** Revision of the "after" side, or 'WORKTREE'. */
  readonly target: string;
}

/** Where the webview app is hosted. */
export type HostKind = 'panel' | 'editor' | 'harness';

/** Boot data embedded in the webview HTML (available synchronously at startup). */
export interface Bootstrap {
  readonly host: HostKind;
  /** Webview state restored by VS Code (editor tabs) — opaque to the host. */
  readonly restoredState?: unknown;
}

/** The open repositories, as far as they are known. */
export interface ReposState {
  readonly repos: readonly RepoSummary[];
  readonly activeRepoId?: string;
}

/**
 * All that a view starts from, in one answer: events that come after it are newer than all of it.
 * (Asked for in parts, an event between two of them would be undone by the older part.)
 */
export interface InitState extends ReposState {
  readonly git?: GitInfo;
  /** Present when git could not be found or is too old. */
  readonly gitError?: string;
  /** The host still looks for git or for repositories: none so far does not mean there is none. */
  readonly searching: boolean;
  readonly settings: Settings;
  /** Persisted tabs of the active repository. */
  readonly tabs?: unknown;
  /** The persisted tab that every repository shows, if there is one. */
  readonly sharedTab?: unknown;
  /** The Git Console so far. */
  readonly consoleEntries: readonly ConsoleEntry[];
}

/** Host UI actions the webview may request (an allow-list, not arbitrary VS Code commands). */
export type HostCommand =
  'openInEditor' | 'openSettings' | 'showOutput' | 'selectRepository' | 'openFolder' | 'clone' | 'init';

export interface RepoState {
  readonly repoId: string;
  readonly head: HeadInfo;
}

/** Branches to rebase the checked-out one onto, by short name, as a picker groups them. */
export interface RebaseTargetList {
  // Use full ref names throughout so selecting a branch never resolves a same-named tag.
  /** Those something speaks for, with what does ("its upstream", "rebased onto last time"). */
  readonly suggested: readonly { readonly name: string; readonly reason: string }[];
  /** Local branches checked out lately. */
  readonly recent: readonly string[];
  readonly branches: readonly string[];
  readonly remotes: readonly string[];
}

/** Methods the backend (extension host or harness) implements for the webview. */
export interface HostApi {
  'app.init'(): InitState;

  'host.command'(params: { command: HostCommand; args?: unknown }): void;
  /** Writes one of the settings View options offers to the person's own settings. */
  'settings.set'(params: { setting: LookSetting; value: string }): void;
  'repo.select'(params: { repoId: string }): void;
  'repo.state'(params: { repoId: string }): RepoState;
  'console.clear'(): void;
  /**
   * Runs a git command typed in the console (`command`: what follows `git`, as typed) as an
   * operation: snapshot first, journaled when it changed something. Refused while another
   * operation runs, and when the line needs a shell. A command that can only read (`log`,
   * `status`…) just runs, at any time. Its output is its console entry.
   */
  'console.run'(params: { repoId: string; command: string }): OperationResult;
  /** Stops the typed commands running in a repository (nothing happens when none is). */
  'console.cancel'(params: { repoId: string }): void;
  'storage.get'(params: { key: string }): unknown;
  'storage.set'(params: { key: string; value: unknown }): void;

  /** Starts streaming a log view: `log.chunk` events follow, then `log.end`. */
  'log.open'(params: { repoId: string; view: ViewConfig; complete?: boolean }): LogOpenResult;
  'log.close'(params: { logId: number }): void;
  /** Metadata for graph rows (missing commits are omitted). */
  'log.meta'(params: { repoId: string; shas: readonly string[] }): readonly CommitMeta[];
  /**
   * How much commits changed, for the graph's Files and Lines columns (missing commits are
   * omitted). Counting lines reads the files' contents, which takes many times longer than
   * counting files: it is asked for with `lines` only.
   */
  'log.stats'(params: { repoId: string; shas: readonly string[]; lines?: boolean }): readonly CommitStats[];
  /**
   * Checks the signatures of signed commits, for the graph's Signature column: each as
   * `signature.verify` does. Every check runs GnuPG or ssh-keygen, so it is asked for the commits
   * on screen only, a few at a time; cancelling stops it.
   */
  'log.signatures'(params: { repoId: string; shas: readonly string[] }): readonly CommitSignature[];
  /**
   * Commits in a view's scope matching a search (newest first, capped at `limit`). A search for
   * what commits changed (`query.changed`) reads every commit's changes: on a large repository
   * it takes a while, and cancelling stops it. A regular expression git cannot read fails with
   * the code 'badPattern' and a message that gives git's reason.
   */
  'log.search'(params: {
    repoId: string;
    view: ViewConfig;
    query: SearchQuery;
    /** Compound expression text. The host parses it with the same bounds as the editor. */
    expression?: string;
    limit?: number;
  }): SearchResult;
  /**
   * Where commits a search found match it, beyond what their rows in the log show: the words of
   * the description, the files, the changed lines (missing commits are omitted). For
   * `query.changed` git reads what the commits changed once more: it is asked for the commits on
   * screen, and cancelling stops it.
   */
  'log.matches'(params: {
    repoId: string;
    shas: readonly string[];
    query: SearchQuery;
  }): readonly CommitMatch[];
  /**
   * Starts streaming the history of several repositories as one log, newest first by commit
   * date (each repository keeps its own order): `log.chunk` events with each row's repository
   * follow, then `log.end`. Scopes 'all', 'local' and 'head' only.
   */
  'log.openRepos'(params: {
    repoIds: readonly string[];
    view: ViewConfig;
    complete?: boolean;
  }): ReposLogOpenResult;
  'repo.refs'(params: { repoId: string }): RefsSnapshot;
  /**
   * The names of the branches checked out lately, the latest first, without the current one. Some
   * may have been deleted since.
   */
  'branches.recent'(params: { repoId: string }): readonly string[];
  'repo.workingTree'(params: { repoId: string }): WorkingTreeSummary;
  /** Uncommitted changes as file lists. */
  'repo.worktreeChanges'(params: { repoId: string }): WorktreeChanges;
  /**
   * A commit's message and changed files. Counting their lines is the slow part (git reads the
   * files' contents): with `lines` false the files come without (`uncounted`), many times sooner
   * where a commit changed thousands. So for the other reads of files that take `lines`.
   */
  'commit.details'(params: { repoId: string; sha: string; lines?: boolean }): CommitDetails;
  /**
   * The branches, remote branches and tags whose history holds a commit, the oldest first
   * (without upstreams). git walks history for it: on a large repository it takes a while, and
   * cancelling stops it.
   */
  'commit.containedIn'(params: { repoId: string; sha: string }): readonly RefInfo[];
  /**
   * The authors of the repository's recent commits, each as “Name <email>”, those with the most
   * commits first and without oneself: who a commit's author or co-authors are likely to be.
   */
  'commit.authors'(params: { repoId: string }): readonly string[];
  /**
   * What a tag says about itself: an annotated tag's tagger, date and message, and whether it is
   * signed. Read on demand, one tag at a time (never for every tag of a view).
   */
  'tag.details'(params: { repoId: string; name: string }): TagDetails;
  /**
   * Checks the signature of a commit, or of an annotated tag (`object`: its full ID): whether it
   * is good and whose it is, or why it cannot be checked (never an error for that). git runs
   * GnuPG or ssh-keygen for it, so it is asked for one commit or tag at a time, when that one is
   * looked at; it gives up after a while, and cancelling stops it.
   */
  'signature.verify'(params: { repoId: string; kind: 'commit' | 'tag'; object: string }): SignatureStatus;
  /**
   * The entries of one folder as of a commit: `tree` is the commit (for its top folder) or a
   * folder's own tree, as the entry for it names it. One folder at a time, however large the
   * repository.
   */
  'tree.list'(params: { repoId: string; tree: string }): readonly TreeEntry[];
  /**
   * The files of a commit whose name holds `query` (whose path does, when the query has a “/”),
   * anywhere in its tree: at most `limit` of them, found in one pass that cancelling stops.
   */
  'tree.find'(params: { repoId: string; commit: string; query: string; limit?: number }): TreeMatches;
  /** The commits as a patch (git format-patch, oldest first), for the clipboard. */
  'patch.text'(params: { repoId: string; shas: readonly string[] }): string;
  /** Saves the commits as a patch file where the person chooses; the path, or null if cancelled. */
  'patch.save'(params: { repoId: string; shas: readonly string[] }): string | null;
  /** Asks the person to choose a file; its path, or null if cancelled. */
  'host.pickFile'(params: { repoId: string; title: string }): string | null;
  /** Opens a web page (an http or https URL) in the browser. */
  'host.openExternal'(params: { url: string }): void;
  /** The repository's working trees (the main one first). */
  'worktree.list'(params: { repoId: string }): readonly WorktreeInfo[];
  /** Who made the latest commit of every local and remote branch, and what it says. */
  'branches.tips'(params: { repoId: string }): BranchTips;
  /**
   * How every local and remote branch stands against `base` (a branch, or any commit): the
   * commits each has of its own, and those it lacks. With thousands of branches git takes seconds
   * for it, the first time; cancelling stops it.
   */
  'branches.standings'(params: { repoId: string; base: string }): BranchStandings;
  /** The same for a few branches, by their commits: for git that cannot count for all at once. */
  'branches.count'(params: {
    repoId: string;
    base: string;
    tips: readonly string[];
  }): Readonly<Record<string, BranchStanding>>;
  /**
   * How much branches change since they left `base` (their commits, and the one compared with), for
   * the Files and Lines columns of the Branches view: as the commit's counts, `sha` being the
   * branch's. Git reads each branch by itself, and with `lines` its files' contents too: it is asked
   * for those on screen, and cancelling stops it. A branch with no commit in common is left out.
   */
  'branches.changes'(params: {
    repoId: string;
    base: string;
    tips: readonly string[];
    lines?: boolean;
  }): readonly CommitStats[];
  /** The repository's remotes, fetched or not (URLs with credentials hidden). */
  'repo.remotes'(params: { repoId: string }): readonly RemoteInfo[];
  /** Which of a remote's branches are fetched, as its settings say. */
  'remote.fetched'(params: { repoId: string; remote: string }): FetchedBranches;
  /** The names of the branches a remote has now, asked of the remote itself. */
  'remote.branches'(params: { repoId: string; remote: string }): readonly string[];
  /** How many commits the last fetch brought, of those that brought any (0: none is known). */
  'repo.lastFetch'(params: { repoId: string }): number;
  /** The Pull menu names the configured strategy. The planner reads it again on review. */
  'repo.pullSetting'(params: {
    repoId: string;
    branch: string;
  }): { mode: PullMode; setting: string } | undefined;
  /**
   * The repository's remotes on a code host (GitHub, GitLab…), in the order links prefer them:
   * the remote and its repository, and where it is on the web. Empty when none is.
   */
  'repo.codeHosts'(params: { repoId: string }): readonly CodeHost[];
  /** The repository's submodules (top-level ones, in .gitmodules order). */
  'submodule.list'(params: { repoId: string }): readonly SubmoduleInfo[];
  /**
   * Shows a repository linked to this one in Lanefold: a submodule (by its path) or a worktree
   * (by its folder). It becomes the active repository, registered first if the host had not
   * found it. Anything else is refused.
   */
  'repo.openLinked'(params: { repoId: string; path: string }): { repoId: string };
  /**
   * A reflog, newest first (at most `limit` entries): HEAD's, or with `ref` (a branch's full
   * name, "refs/heads/main" or "refs/remotes/origin/main") that branch's.
   */
  'reflog.list'(params: { repoId: string; limit: number; ref?: string }): readonly ReflogEntry[];
  /** The local and remote branches that have a reflog, by their full names. */
  'reflog.refs'(params: { repoId: string }): readonly string[];
  /**
   * The commits nothing points at any more, a reflog neither: dropped stashes, the commits of
   * branches deleted long ago. git reads the whole object store for it (`git fsck`): on a large
   * repository it takes a while, and cancelling stops it.
   */
  'reflog.lost'(params: { repoId: string }): LostCommits;
  /** The stash list, newest first. */
  'stash.list'(params: { repoId: string }): readonly StashEntry[];
  /** The files a stash holds (`lines`: see `commit.details`). */
  'stash.details'(params: { repoId: string; sha: string; lines?: boolean }): StashDetails;
  /** Files changed from `base` (undefined: the empty tree) to `target` (`lines`: see `commit.details`). */
  'diff.files'(params: {
    repoId: string;
    base?: string;
    target: string;
    lines?: boolean;
  }): readonly ChangedFile[];
  /**
   * The first changed lines of a file from `base` to `target`, and how many there are besides.
   * `ignoreTrimWhitespace`: without lines that differ only in whitespace at their start or end.
   */
  'diff.excerpt'(params: {
    repoId: string;
    base?: string;
    target: string;
    path: string;
    oldPath?: string;
    ignoreTrimWhitespace?: boolean;
  }): ShortDiff;
  /** How two revisions differ (`lines`: see `commit.details`). */
  'compare.summary'(params: {
    repoId: string;
    a: string;
    b: string;
    mode?: 'three-dot' | 'two-dot';
    lines?: boolean;
  }): CompareSummary;
  /** Commits reachable from `include` but not `exclude` (newest first). */
  'compare.commits'(params: {
    repoId: string;
    exclude: string;
    include: string;
    limit?: number;
  }): readonly string[];
  /**
   * A branch before (`a`) and after (`b`) it was rewritten, commit by commit (`git range-diff`):
   * which commits are the same, which changed, which were dropped or added. Each side's own
   * commits are told from those under it by `onto`, the commit the rewrite that made `tip`
   * replayed the branch onto (while `tip` is still one of the two), else by the branch's
   * upstream or the main branch, else by where the two part. git reads every commit's changes
   * for it: cancelling stops it.
   */
  'compare.rewrite'(params: {
    repoId: string;
    a: string;
    b: string;
    onto?: { sha: string; tip: string };
  }): RewriteComparison;
  /** What differs between a commit before a rewrite and the commit it became (full hashes). */
  'compare.rewritePair'(params: { repoId: string; old: string; new: string }): RewritePairDetails;
  /** Opens a native diff editor. */
  'diff.open'(params: DiffRequest): void;
  /** Opens VS Code's multi-file diff editor. */
  'diff.openAll'(params: MultiDiffRequest): void;

  /** Plans an operation (nothing runs): commands, effects, warnings, predicted conflicts. */
  'op.plan'(params: { repoId: string; operation: Operation }): OperationPlan;
  /** Runs a plan after re-checking that the repository is still as planned. */
  'op.checkoutReview'(params: { repoId: string; entryId: string }): CheckoutReview;
  'op.applyCheckoutReview'(params: {
    repoId: string;
    entryId: string;
    state: WorkState;
    choices: readonly CheckoutChoice[];
  }): OperationResult;
  'op.execute'(params: { repoId: string; planId: string }): OperationResult;
  /** Undoes the last journaled operation; with `entryId`, only if it is still that one. */
  'op.undo'(params: { repoId: string; entryId?: string }): OperationResult;
  'op.redo'(params: { repoId: string }): OperationResult;
  'op.undoInfo'(params: { repoId: string }): UndoInfo;

  /** The fetch an operation is running, or null; `op.fetching` events then say how far it is. */
  'op.fetching'(params: { repoId: string }): FetchProgress | null;

  /** The operation git is in the middle of (merge, rebase, …), with its conflicts. */
  'repo.opState'(params: { repoId: string }): OpState;
  /**
   * Stops the command deciding a bisect (`OpState.bisect.running`), with the programs it
   * started: the bisect stays in progress where it was, and the `op.execute` that ran the
   * command answers. `stopped` is false when none was running.
   */
  'bisect.stop'(params: { repoId: string }): { stopped: boolean };
  /**
   * The commits a history edit after `base` covers (oldest first); undefined without commits.
   * With `onto`, the commits a rebase onto it replays: those it lacks, or only those after
   * `start` (else after `base`, when given), and the range says onto what — unless HEAD already
   * contains `onto` in a straight line, which leaves an ordinary edit of the commits after it.
   */
  'rewrite.range'(params: {
    repoId: string;
    base: string | null;
    onto?: string;
    start?: RebaseStart;
  }): RewriteRange | undefined;
  /** What the checked-out branch can be rebased onto, the likeliest first (for a picker). */
  'rebase.targets'(params: { repoId: string }): RebaseTargetList;
  /** Dry-runs a history edit with `git merge-tree`: which steps would conflict or become empty. */
  'rewrite.simulate'(params: {
    repoId: string;
    base: string | null;
    onto?: string;
    entries: readonly RewriteEntry[];
    /** The side whose lines the rebase keeps where both changed the same ones. */
    prefer?: ReplayOptions['prefer'];
  }): RewriteSimulation;
  /**
   * Settles conflicted files with one side: they get its version (or are deleted, when it has
   * none) and are staged. Files that are settled already are left alone. A file changed by hand
   * since git stopped is copied to `<file>.orig` first (`copies`); with `edited: 'ask'` nothing is
   * done when there are such files, and they are named instead; with 'leave' they stay open.
   * `open`: submodules left open, because that side has no commit for them.
   */
  'conflict.take'(params: {
    repoId: string;
    paths: readonly string[];
    side: ConflictSide;
    edited?: 'ask' | 'leave';
  }): {
    edited?: readonly string[];
    taken: readonly string[];
    copies: readonly string[];
    open: readonly string[];
  };
  /**
   * Brings conflicts back as git left them, in the index and in the file: of settled files, and of
   * open ones that lost their markers. `copies`: as for `conflict.take`.
   */
  'conflict.reopen'(params: { repoId: string; paths: readonly string[] }): { copies: readonly string[] };
  /** Forgets the settled files of a stop that has no operation to continue (a stash applied, say). */
  'conflict.done'(params: { repoId: string }): void;
  /**
   * Resolves a conflicted submodule by recording one side's commit for it (it has no contents to
   * merge). Says which commit is checked out in it (undefined: none).
   */
  'conflict.recordSubmodule'(params: { repoId: string; path: string; side: 'ours' | 'theirs' }): {
    recorded: string;
    checkedOut?: string;
  };
  /** Stages files (new, modified and deleted ones). */
  'index.stage'(params: { repoId: string; paths: readonly string[] }): void;
  /** Unstages files (their changes stay in the working tree). */
  'index.unstage'(params: { repoId: string; paths: readonly string[] }): void;
  /**
   * Adds a rule to an ignore file, for a file of the repository, the folder it is in, or every
   * file with its extension: to .gitignore at the repository's root (`shared`), or to
   * .git/info/exclude, for this clone only (`local`). Says the rule and the file it is in
   * (“.gitignore”); `added` is false when the file had it already. A tracked file stays tracked:
   * no ignore rule hides it.
   */
  'ignore.add'(params: { repoId: string; path: string; what: IgnoreWhat; scope: IgnoreScope }): {
    pattern: string;
    file: string;
    added: boolean;
  };
  /** One file's unstaged, staged or untracked changes as hunks and lines (for staging parts of them). */
  'diff.hunks'(params: { repoId: string; path: string; area: DiffArea }): FileHunks;
  /**
   * Stages hunks or lines of a file's unstaged (or untracked) diff, named by position in the diff
   * `diff.hunks` returned with `fingerprint`: refused if the file changed since.
   */
  'index.stageLines'(params: {
    repoId: string;
    path: string;
    area: 'unstaged' | 'untracked';
    fingerprint: string;
    selection: LineSelection;
  }): void;
  /** Unstages hunks or lines of a file's staged diff (they stay in the working tree). */
  'index.unstageLines'(params: {
    repoId: string;
    path: string;
    area: 'staged';
    fingerprint: string;
    selection: LineSelection;
  }): void;
  /**
   * Marks conflicted files as resolved (stages them). When some of them still have conflicts
   * marked, none is staged and `left` names those: `anyway` stages them as they are.
   */
  'conflict.markResolved'(params: { repoId: string; paths: readonly string[]; anyway?: boolean }): {
    left: readonly ConflictsLeft[];
  };
  /** Opens a file in an editor: the working-tree file, or (read-only) its content at `rev`. */
  'file.open'(params: { repoId: string; path: string; rev?: string }): void;
  /**
   * Opens a conflicted file in the 3-way merge editor, its sides titled as given (the file with
   * its conflict markers where there is no merge editor, or the conflict is not between two
   * versions: a deletion, say).
   */
  'conflict.mergeEditor'(params: {
    repoId: string;
    path: string;
    current: { title: string; detail?: string };
    incoming: { title: string; detail?: string };
  }): { opened: 'mergeEditor' | 'file' };
  /**
   * Statistics of a scope's commits (reading the commits new since the last call). Lines come
   * from the commits counted so far: `stats.countLines` counts them.
   */
  'stats.get'(params: StatsQuery): StatsResult;
  /**
   * Counts the changed lines of the scope's newest commits (`lines: 'all'`: of all its commits)
   * not counted yet (`stats.progress` events say how far it is). Resolves when they are all
   * counted; cancelling stops it.
   */
  'stats.countLines'(params: {
    repoId: string;
    scope: StatsScope;
    lines?: LineCounting;
    refresh?: boolean;
  }): LineCount;
  /** HEAD's files by language. */
  'stats.languages'(params: { repoId: string }): LanguageStats;
  /** The commit message being written in a repository, as last kept ('' for none). */
  'draft.get'(params: { repoId: string }): string;
  /** Keeps it, so that it outlives the window. The other views are told (`draft.changed`). */
  'draft.set'(params: { repoId: string; message: string }): void;
}

/** Events the backend pushes to the webview. */
export interface HostEvents {
  'repos.changed': ReposState;
  /** The host started or finished looking for repositories (see `InitState.searching`). */
  'repos.searching': { readonly searching: boolean };
  'repo.changed': { readonly repoId: string; readonly kinds: readonly RepoChangeKind[] };
  'console.entry': ConsoleEntry;
  'settings.changed': Settings;
  /** A VS Code command routed into the webview (e.g. refresh, undo). */
  'command.run': { readonly command: string; readonly args?: unknown };
  /** Messages were dropped while the view was hidden; the webview should reload its state. */
  'app.resync': Record<string, never>;
  'log.chunk': TopologyChunk;
  'log.end': LogEnd;
  /**
   * The earlier names of the file a log is the history of, now that git looked for them (see
   * `LogOpenResult.file`). When they are not the ones the log includes, the view opens it again.
   */
  'log.names': { readonly logId: number; readonly names: readonly string[] };
  /** The operation journal changed (labels for Undo/Redo). */
  'op.changed': { readonly repoId: string; readonly undo: UndoInfo };
  /** How far the fetch an operation runs is; null: it is over (what it brought is read next). */
  'op.fetching': { readonly repoId: string; readonly fetching: FetchProgress | null };
  /** How far a statistics read is (commits read, lines counted). */
  'stats.progress': StatsProgress;
  /** The commit message being written in a repository changed in another view ('' for none). */
  'draft.changed': { readonly repoId: string; readonly message: string };
}

/** A snapshot of the theme VS Code injected into the webview (used to build harness themes). */
export interface ThemeSnapshot {
  readonly bodyClass: string;
  readonly themeKind: string;
  /** All `--vscode-*` custom properties, as `name: value` pairs. */
  readonly variables: Readonly<Record<string, string>>;
}

/** Methods the webview implements for the backend. */
export interface WebviewApi {
  'debug.theme'(): ThemeSnapshot;
}

/** Events the webview sends to the backend. */
export interface WebviewEvents {
  /** The webview script is running and its RPC handlers are registered. */
  'ui.ready': Record<string, never>;
  /** Manual Refresh checks the repositories of the visible view. */
  'ui.refresh': { readonly repoIds: readonly string[] };
  /**
   * Where focus is: `focused` when the webview has it, `graphFocused` when Lanefold's own
   * shortcuts may act (not while typing, nor in a view with its own undo).
   */
  'ui.focus': { readonly focused: boolean; readonly graphFocused: boolean };
  /**
   * The repository whose operation is being reviewed in this view (the review sheet or the
   * history editor is open), or none: nothing is fetched there in the background meanwhile.
   */
  'ui.reviewing': { readonly repoId?: string };
  /** The title for an editor tab: the view it shows. */
  'ui.title': { readonly title: string };
}
