/** Data shapes shared by the extension host, the dev harness and the webview. */

import { HISTORY_OPERATORS, isHistoryOperator, searchTerms } from './searchTerms';
import { DEFAULT_LINK_SETTINGS, type LinkSettings } from './codeHosts';

export interface RepoSummary {
  /** Stable id (the repository root path). */
  readonly id: string;
  readonly root: string;
  /** Folder name, used as the display name. */
  readonly name: string;
  readonly gitDir: string;
  readonly commonDir: string;
}

export interface HeadInfo {
  /** Short branch name when HEAD is attached (e.g. "main"). */
  readonly branch?: string;
  /** Commit HEAD points to; undefined on an unborn branch. */
  readonly sha?: string;
  readonly detached: boolean;
  readonly unborn: boolean;
}

/**
 * Categories of repository change, derived from which files in the git dir changed; and
 * `remoteTags`: what Lanefold knows of the remotes' tags (read from them, not from a file);
 * `lastFetch`: another fetch brought commits (see {@link SearchQuery.fetched}).
 */
export type RepoChangeKind =
  | 'head'
  | 'history' // A changed shallow boundary or replacement can even change a commit's diff.
  | 'mailmap' // Author identities changed without affecting diffs.
  | 'refs'
  | 'fetchHead'
  | 'index'
  | 'worktree'
  | 'opState'
  | 'config'
  | 'stash'
  | 'remoteTags'
  | 'lastFetch';

export type ConfirmLevel = 'always' | 'destructive' | 'never';
export type AnimationLevel = 'full' | 'reduced' | 'off';
export type GraphStyle = 'curved' | 'angular';
export type Density = 'compact' | 'comfortable' | 'spacious';
/** How dates are written in the graph: how long ago, or the day and the time. */
export type DateFormat = 'relative' | 'absolute';
export type LogOrder = 'date' | 'topo';

export interface Settings {
  readonly confirm: ConfirmLevel;
  /**
   * How old, in minutes, the last fetch of a repository may get before its remotes are fetched
   * in the background (`lanefold.fetch.interval`); 0: never.
   */
  readonly fetchInterval: number;
  readonly animations: AnimationLevel;
  /** Background tint behind explicitly opened popups, in percent. */
  readonly popupTint: number;
  readonly graphStyle: GraphStyle;
  readonly density: Density;
  readonly colors: readonly string[];
  readonly logOrder: LogOrder;
  readonly dateFormat: DateFormat;
  readonly defaultTabs: readonly DefaultTabTemplate[];
  /** Code hosts Lanefold cannot tell by name, and issue references to link (`lanefold.links.*`). */
  readonly links: LinkSettings;
  /**
   * VS Code's own `diffEditor.ignoreTrimWhitespace`: its diff editor leaves out lines that differ
   * only in whitespace at their start or end.
   */
  readonly ignoreTrimWhitespace: boolean;
  /** Of those Lanefold changes itself: the ones this workspace's own settings decide. */
  readonly ofWorkspace: readonly LookSetting[];
}

/** The settings View options changes itself, and what each can be. */
export const LOOK_VALUES = {
  density: ['compact', 'comfortable', 'spacious'],
  dateFormat: ['relative', 'absolute'],
  graphStyle: ['curved', 'angular'],
} as const satisfies { readonly [Setting in keyof Settings]?: readonly Settings[Setting][] };

export type LookSetting = keyof typeof LOOK_VALUES;

export const LOOK_SETTINGS = Object.keys(LOOK_VALUES) as readonly LookSetting[];

export interface DefaultTabTemplate {
  readonly name: string;
  readonly refs: string;
}

/**
 * The background fetch interval a setting asks for, in minutes: a positive number, at least 1
 * (fetching more often than every minute helps nobody); anything else is 0, for never.
 */
export function fetchIntervalMinutes(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.max(1, value) : 0;
}

export const DEFAULT_SETTINGS: Settings = {
  confirm: 'destructive',
  fetchInterval: 0,
  animations: 'full',
  popupTint: 50,
  graphStyle: 'curved',
  density: 'comfortable',
  colors: [],
  logOrder: 'topo',
  dateFormat: 'relative',
  defaultTabs: [
    { name: 'All', refs: 'all' },
    { name: 'HEAD', refs: 'head' },
  ],
  links: DEFAULT_LINK_SETTINGS,
  ignoreTrimWhitespace: true,
  ofWorkspace: [],
};

/** One git command as shown in the Git Console. */
export interface ConsoleEntry {
  readonly id: number;
  readonly cwd: string;
  readonly args: readonly string[];
  readonly label?: string;
  readonly readOnly: boolean;
  /** A chatty background query (de-emphasized in the console). */
  readonly background?: boolean;
  readonly startedAt: number;
  readonly state: 'running' | 'ok' | 'error' | 'cancelled';
  readonly durationMs?: number;
  readonly exitCode?: number | null;
  readonly stderr?: string;
  readonly stdoutTail?: string;
  /** Typed in the console by the person, rather than run by Lanefold for something it does. */
  readonly typed?: boolean;
  /** A typed command's output from its start, up to a cap (`stdoutCut`: there was more). */
  readonly stdout?: string;
  readonly stdoutCut?: boolean;
}

export type RefKind = 'branch' | 'remote' | 'tag';

export interface RefInfo {
  /** Full name, e.g. "refs/heads/main". */
  readonly name: string;
  /** Short name, e.g. "main", "origin/main", "v1.0". */
  readonly short: string;
  readonly kind: RefKind;
  /** Commit the ref points to (peeled for annotated tags). */
  readonly target: string;
  /** Remote name for remote-tracking branches. */
  readonly remote?: string;
  /** Upstream short name (local branches). */
  readonly upstream?: string;
  /** Server-side identity reported by Git, independent of the local tracking name. */
  readonly upstreamTarget?: { readonly remote: string; readonly branch: string };
  readonly ahead?: number;
  readonly behind?: number;
  /** The upstream branch is not here any more: it was deleted there, unless it is `unfetched`. */
  readonly gone?: boolean;
  /** The upstream is `gone` only because the remote's fetches leave it out (see FetchChoice). */
  readonly unfetched?: boolean;
  /** Checked out in this worktree. */
  readonly isHead?: boolean;
  /** Annotated tag. */
  readonly annotated?: boolean;
  /** When the ref's commit (or annotated tag) was created, in seconds since the epoch. */
  readonly date?: number;
  /**
   * A tag: what each configured remote has of this name. A remote that could not be
   * checked is unknown, so a partial answer cannot make a tag look local-only.
   */
  readonly remotes?: Readonly<Record<string, TagOnRemote>>;
}

/** List a ref by its short name, unless another ref has it too. */
export function distinctRefName(ref: RefInfo, refs: readonly RefInfo[]): string {
  return refs.some((other) => other.name !== ref.name && other.short === ref.short) ? ref.name : ref.short;
}

/** What a remote has of a tag's name: this very tag, another tag of that name, or none. */
export type TagOnRemote = 'same' | 'other' | 'none' | 'unknown';

/** What a remote has of a tag's name (see {@link RefInfo.remotes}), and as of when. */
export interface TagRemoteInfo {
  readonly remote: string;
  readonly has: TagOnRemote;
  /** The commit the remote's tag of that name points to, when it is another tag. */
  readonly commit?: string;
  /** Last successful check, if any, in milliseconds since the epoch. */
  readonly at?: number;
  /** The latest check failed. The card can still show the last successful observation. */
  readonly stale?: boolean;
}

/**
 * What a tag says about itself, read when it is looked at (a hover, a commit's details): an
 * annotated tag is an object of its own, with a tagger, a date and a message; a lightweight one
 * is only a name for a commit.
 */
export interface TagDetails {
  /** Short name ("v1.0"). */
  readonly name: string;
  readonly annotated: boolean;
  /** An annotated tag's own object (what its signature covers). */
  readonly object?: string;
  readonly tagger?: string;
  readonly taggerEmail?: string;
  /** When it was tagged, in seconds since the epoch. */
  readonly time?: number;
  /** Its message, without the signature. */
  readonly message?: string;
  /** It carries a signature (GPG, SSH or X.509). */
  readonly signed?: boolean;
  /** What each remote whose tags are known has of its name (see {@link RefInfo.remotes}). */
  readonly remotes?: readonly TagRemoteInfo[];
}

export interface RefsSnapshot {
  readonly refs: readonly RefInfo[];
  readonly head: HeadInfo;
  /** Short name of the branch treated as the trunk (default branch), if any. */
  readonly trunk?: string;
}

/** Commit metadata shown in graph rows (kept small: the graph requests it in pages). */
export interface CommitMeta {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly author: string;
  readonly authorEmail: string;
  /** Seconds since the epoch. */
  readonly authorTime: number;
  readonly committer: string;
  readonly committerEmail: string;
  readonly committerTime: number;
  readonly subject: string;
  /** How its description starts, on one line and cut short (undefined: it has none). */
  readonly excerpt?: string;
  readonly signed: boolean;
}

/**
 * How much a commit changed, for the graph's Files and Lines columns: against its first parent
 * (as the commit's file list is), a root commit against nothing.
 */
export interface CommitStats {
  readonly sha: string;
  /** Files added, changed in place (modified, renamed, of another type) and removed. */
  readonly added: number;
  readonly modified: number;
  readonly removed: number;
  /** The lines of those files; undefined when only the files were asked for. */
  readonly lines?: CommitLineStats;
}

export interface CommitLineStats {
  readonly added: number;
  readonly removed: number;
  /** Files whose lines git does not count (binary ones). */
  readonly binary: number;
}

export type FileStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U' | 'X';

export interface ChangedFile {
  readonly path: string;
  /** Source path for renames and copies. */
  readonly oldPath?: string;
  readonly status: FileStatus;
  /** Similarity percentage for renames/copies. */
  readonly score?: number;
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
  /** Its lines are not counted (yet): the counts say nothing, nor does `binary`. */
  readonly uncounted?: boolean;
  /** The path is a submodule (a gitlink) on either side: which commits it records. */
  readonly submodule?: SubmoduleChange;
}

/** A submodule's change: the commit recorded before and after (a pointer, not file contents). */
export interface SubmoduleChange {
  /** The commit before (undefined: the submodule was added, or was a file). */
  readonly from?: string;
  /**
   * The commit after (undefined: removed, or became a file). In uncommitted changes, the commit
   * checked out in the submodule's folder.
   */
  readonly to?: string;
  /** Uncommitted changes only: files edited inside the submodule (not committed there). */
  readonly modified?: boolean;
  /** Uncommitted changes only: new files inside the submodule. */
  readonly untracked?: boolean;
}

export interface CommitDetails extends CommitMeta {
  readonly body: string;
  /** The parent the file list is relative to (first parent; undefined for root commits). */
  readonly diffBase?: string;
  readonly files: readonly ChangedFile[];
}

/** What an entry of a commit's tree is (a submodule: a commit of another repository). */
export type TreeEntryKind = 'file' | 'folder' | 'symlink' | 'submodule';

/** One entry of a commit's tree, as of that commit: changed by it or not. */
export interface TreeEntry {
  /**
   * Its path from the folder that was listed: its name there, or, where a whole tree was
   * searched, its path from the root.
   */
  readonly path: string;
  readonly kind: TreeEntryKind;
  /** The object it names: a file's contents, a folder's own tree, the commit a submodule records. */
  readonly oid: string;
  /** A file git marks as executable. */
  readonly executable?: boolean;
}

/** The files of a commit's tree found by name. */
export interface TreeMatches {
  /** The files that match (never folders), with their paths from the root, in git's order. */
  readonly entries: readonly TreeEntry[];
  /** More files match than are listed here. */
  readonly truncated: boolean;
}

export interface CompareSummary {
  readonly a: string;
  readonly b: string;
  readonly mergeBase?: string;
  /** Commits reachable from A but not from B. */
  readonly onlyInA: number;
  /** Commits reachable from B but not from A. */
  readonly onlyInB: number;
  /** Changes on B since the merge base (three-dot) or from A to B directly (two-dot). */
  readonly files: readonly ChangedFile[];
  readonly mode: 'three-dot' | 'two-dot';
}

/**
 * What a rewrite (a rebase, a history edit, an amend, a force push) made of a commit, as
 * `git range-diff` pairs the commits before with those after: `unchanged` (the same message and
 * changes, whatever the hash), `changed` (the changes differ), `message` (only the message
 * differs), `author` (only the author does), `added` (no commit before is like it) and `before`
 * (no commit after is). Of the last, an edit of history that Lanefold made tells more: `folded`
 * (into another commit), `split` (into several) and `dropped` (gone).
 */
export type RewriteStatus =
  'unchanged' | 'changed' | 'message' | 'author' | 'added' | 'folded' | 'split' | 'dropped' | 'before';

/** A commit on one side of a pair (see {@link RewritePair}). */
export interface PairedCommit {
  readonly sha: string;
  readonly subject: string;
}

/** A commit before a rewrite and the commit it became; one alone when nothing pairs with it. */
export interface RewritePair {
  readonly status: RewriteStatus;
  /** As it was before (undefined: added). */
  readonly old?: PairedCommit;
  /** As it is after (undefined: there is none like it). */
  readonly new?: PairedCommit;
  /** `folded`: the commit after that has its changes. */
  readonly into?: PairedCommit;
}

/** One side of a rewrite: the branch before, or after. */
export interface RewriteSide {
  readonly tip: string;
  /** The commit its own commits come after (undefined: all of its history is its own). */
  readonly base?: string;
  /** How many commits of its own it has, merge commits apart. */
  readonly commits: number;
  /** Merge commits among its own: git pairs none of them. */
  readonly merges: number;
  /** Only its newest commits are compared (it has more than Lanefold pairs at once). */
  readonly capped: boolean;
}

/**
 * How each side's own commits were told from those under them: `target` (what the operation
 * replayed the branch onto), `upstream` (the branch's upstream, which it sits on), `trunk` (the
 * main branch), `ancestor` (where the two sides part), `none` (they share no commit).
 */
export type RewriteBasis = 'target' | 'upstream' | 'trunk' | 'ancestor' | 'none';

/** A branch before and after it was rewritten, commit by commit. */
export interface RewriteComparison {
  /** The two revisions as asked for. */
  readonly a: string;
  readonly b: string;
  readonly old: RewriteSide;
  readonly new: RewriteSide;
  readonly basis: RewriteBasis;
  /** The branch the sides were told from (`upstream` and `trunk`). */
  readonly basisName?: string;
  /** How many commits of a side are compared at most (see {@link RewriteSide.capped}). */
  readonly cap: number;
  /**
   * In the order of the commits after, newest first. One only before is above the commits that
   * came before it (git shows it once they are shown).
   */
  readonly pairs: readonly RewritePair[];
}

/** A file whose changes differ between the two commits of a pair. */
export interface RewriteFile {
  /** How the commit before changed it (undefined: it did not). */
  readonly old?: ChangedFile;
  /** How the commit after changes it (undefined: it does not). */
  readonly new?: ChangedFile;
}

/** What differs between the two commits of a pair. */
export interface RewritePairDetails {
  /** The whole messages, when they differ. */
  readonly message?: { readonly old: string; readonly new: string };
  /** The authors ("Name <email>"), when they differ. */
  readonly author?: { readonly old: string; readonly new: string };
  /** The files the two change differently, or only one of them changes. */
  readonly files: readonly RewriteFile[];
}

/** One side of a diff: a file at a revision, the working tree, or nothing (added/deleted). */
export interface DiffSide {
  readonly path: string;
  /** Commit/tree-ish, 'WORKTREE' for the file on disk or 'INDEX' for the staged version. */
  readonly rev: string;
  /**
   * Not the file itself but what the commit `rev` (a full hash) changed in it, as a patch: two
   * of them side by side show how a rewrite changed a commit.
   */
  readonly patch?: boolean;
}

/** Uncommitted changes, grouped the way a commit dialog shows them. */
export interface WorktreeChanges {
  /** Index vs HEAD. */
  readonly staged: readonly ChangedFile[];
  /** Working tree vs index (tracked files). */
  readonly unstaged: readonly ChangedFile[];
  readonly untracked: readonly ChangedFile[];
  readonly conflicted: readonly ChangedFile[];
}

/** One entry of the stash list (`stash@{index}`). */
export interface StashEntry {
  readonly index: number;
  readonly sha: string;
  /** The stash's reflog subject: "On main: message", or git's "WIP on main: 1a2b3c4 subject". */
  readonly subject: string;
  /** The message alone (without the "On <branch>:" prefix). */
  readonly message: string;
  /** Git wrote the message (no message was given when stashing). */
  readonly generated: boolean;
  /** The branch it was made on; undefined when HEAD was detached. */
  readonly branch?: string;
  /** The commit it was made on. */
  readonly base: string;
  /** It holds untracked files too. */
  readonly untracked: boolean;
  /** When it was made (seconds since the epoch). */
  readonly time: number;
}

/** A working tree of the repository (`git worktree list`). */
export interface WorktreeInfo {
  readonly path: string;
  readonly head?: string;
  /** The branch checked out there (short name); undefined when detached. */
  readonly branch?: string;
  readonly bare: boolean;
  /** Locked against pruning (with the reason, if one was given). */
  readonly locked?: string;
  /** Its folder is gone: `git worktree prune` would forget it. */
  readonly prunable?: string;
  /** The first worktree (where the repository's .git is). */
  readonly main: boolean;
  /** The worktree this window has open. */
  readonly current: boolean;
}

/**
 * A remote of the repository (`git remote`), whether or not it was ever fetched. Credentials
 * written into its URLs never leave the host: they show as `***`.
 */
export interface RemoteInfo {
  readonly name: string;
  /** Where it fetches from (and pushes to, without `pushUrl`); undefined when none is set. */
  readonly url?: string;
  /** Where pushes go, when that is not `url`. */
  readonly pushUrl?: string;
  /** All destinations when one push goes to more than one URL. */
  readonly pushUrls?: readonly string[];
  /** A password or token in one of its URLs was hidden. */
  readonly credentialsHidden?: boolean;
}

/**
 * Where a submodule stands: `uninitialized` (not set up here: nothing cloned or checked out),
 * `missing` (set up, but not checked out: its folder was deleted, or cloning it failed),
 * `upToDate` (at the recorded commit), `otherCommit` (another commit is checked out), `dirty`
 * (uncommitted changes inside it), `conflicted` (a merge left two commits for it).
 */
export type SubmoduleState =
  'uninitialized' | 'missing' | 'upToDate' | 'otherCommit' | 'dirty' | 'conflicted';

/** A submodule of the repository: what .gitmodules says, the commits recorded for it, its checkout. */
export interface SubmoduleInfo {
  /** Its name in .gitmodules (often its path). */
  readonly name: string;
  /** Its folder, relative to the repository root (forward slashes). */
  readonly path: string;
  /**
   * Where it is cloned from: the URL in .gitmodules, a relative one resolved the way git does
   * (passwords and tokens hidden).
   */
  readonly url?: string;
  /**
   * Only when it differs from `url`: the URL this repository's settings have for it, which
   * fetches use until it is synced (.gitmodules changed it since it was initialized).
   */
  readonly settingsUrl?: string;
  /** The branch it follows (`branch` in .gitmodules), if one is set. */
  readonly branch?: string;
  /** The commit HEAD records (undefined: added but not committed yet, or conflicted). */
  readonly head?: string;
  /** The commit the index records: what `git submodule update` checks out (undefined: conflicted). */
  readonly recorded?: string;
  /** The commit checked out in its folder (undefined: not checked out). */
  readonly checkedOut?: string;
  /** The most important of its states (see {@link SubmoduleState}). */
  readonly state: SubmoduleState;
  /** Files edited inside it, not committed there (also when it is at another commit). */
  readonly modified: boolean;
  /** New files inside it. */
  readonly untracked: boolean;
  /** It has submodules of its own. */
  readonly nested: boolean;
}

/** One entry of a reflog (HEAD's, or a branch's): where it pointed, and what moved it there. */
export interface ReflogEntry {
  /** 0 is the newest (HEAD@{0}). */
  readonly index: number;
  readonly sha: string;
  /** What git recorded: "commit", "checkout", "reset", "rebase (finish)", "lanefold: …". */
  readonly action: string;
  /** The rest of the entry ("moving from main to feature", the commit subject…). */
  readonly detail: string;
  /** When it moved (seconds since the epoch). */
  readonly time: number;
  /** The commit's subject. */
  readonly subject: string;
  /** No branch, tag or remote branch contains the commit any more (only the reflog keeps it). */
  readonly lost: boolean;
}

/** A commit nothing points at any more: no branch, tag or stash, and no reflog either. */
export interface LostCommit {
  readonly sha: string;
  readonly subject: string;
  readonly author: string;
  /** When it was committed (seconds since the epoch); for a stash, when it was stashed. */
  readonly time: number;
  /**
   * It is a stash that left the stash list (dropped, or popped): its message there, whether git
   * wrote it, and the branch it was made on (undefined: a detached HEAD).
   */
  readonly stash?: { readonly message: string; readonly generated: boolean; readonly branch?: string };
}

/** The lost commits of a repository, newest first. */
export interface LostCommits {
  readonly commits: readonly LostCommit[];
  /** How many there are in all: more than `commits` lists, in a repository that lost very many. */
  readonly total: number;
}

/** What a stash holds. Diffs: `base` → `sha` (tracked files), empty → `untrackedCommit`. */
export interface StashDetails {
  readonly sha: string;
  readonly base: string;
  /** Changes to tracked files, as they were in the working tree. */
  readonly files: readonly ChangedFile[];
  /** The part of those changes that was staged. */
  readonly staged: readonly ChangedFile[];
  /** Untracked files it saved (stashed with --include-untracked). */
  readonly untracked: readonly ChangedFile[];
  readonly indexCommit: string;
  readonly untrackedCommit?: string;
}

export interface WorkingTreeSummary {
  readonly staged: number;
  readonly unstaged: number;
  readonly untracked: number;
  readonly conflicted: number;
  /** All of these files, each counted once (one can be staged, and changed again since). */
  readonly files: number;
  /** The submodules among the unstaged, if any: they are updated, never discarded. */
  readonly submodules?: number;
  /**
   * While git is stopped on files and none differs any more (all were kept as they are here): how
   * many are settled. The stop is still there, to conclude or to take back.
   */
  readonly settled?: number;
}

/** Whether there is anything for the row of the uncommitted changes to show. */
export function hasChanges(tree: WorkingTreeSummary): boolean {
  return tree.staged + tree.unstaged + tree.untracked + tree.conflicted + (tree.settled ?? 0) > 0;
}

/** Which refs a log view starts from. */
export type RefScope =
  | { readonly type: 'all' }
  | { readonly type: 'head' }
  | { readonly type: 'local' }
  | { readonly type: 'refs'; readonly refs: readonly string[] };

/** A saved log view — what a log tab shows. */
export interface ViewConfig {
  readonly scope: RefScope;
  readonly order?: LogOrder;
  readonly firstParent?: boolean;
  readonly noMerges?: boolean;
  /** Limit history to commits touching these paths (git keeps the graph connected). */
  readonly paths?: readonly string[];
  /**
   * The history of one file (a single path that is not a folder) goes on under the names the
   * file had before it was renamed. `false` keeps to the path as it is; on when not said.
   */
  readonly follow?: boolean;
  /**
   * Refs (full names) left out of an 'all' or 'local' view: their pills, and commits only they
   * reach.
   */
  readonly hidden?: readonly string[];
  /**
   * Refs (full names) shown besides a 'head' or 'local' view's own: the current branch and
   * `main`, say, or the local branches and a remote branch.
   */
  readonly extra?: readonly string[];
  /** Line history: the commits that changed these lines of a file, followed back through edits (`git log -L`). */
  readonly lines?: LineRange;
}

/** Lines `start`–`end` (1-based, inclusive) of a file. */
export interface LineRange {
  readonly path: string;
  readonly start: number;
  readonly end: number;
}

export function isLineRange(value: unknown): value is LineRange {
  if (!value || typeof value !== 'object') return false;
  const { path, start, end } = value as Partial<LineRange>;
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    !/[\0\n]/.test(path) &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start! >= 1 &&
    end! >= start!
  );
}

/**
 * The path of a view that is the history of one path and may follow it across renames (line
 * history aside: git follows that itself). A folder is not followed, and only git can tell that
 * a path is one unless it ends in a slash: see `LogOpenResult.file`.
 */
export function followedPath(view: ViewConfig): string | undefined {
  if (view.lines || view.paths?.length !== 1) return undefined;
  const path = view.paths[0]!;
  return path === '' || path.endsWith('/') ? undefined : path;
}

/** The uncommitted-changes row belongs in views of the whole working tree only. */
export function viewShowsWorkingTree(view: ViewConfig): boolean {
  return view.scope.type !== 'refs' && !view.paths?.length && !view.lines;
}

/** A ref name that can be hidden from a view: a branch, remote branch or tag, no patterns. */
export function isHideableRef(name: string): boolean {
  return /^refs\/(?:heads|remotes|tags)\/[^*?[\\\s]+$/.test(name) && !name.includes('..');
}

/** A single author (including older saved filters), or any of several authors. */
export type AuthorFilter = string | readonly string[];

export function authorNames(filter?: AuthorFilter): readonly string[] {
  return typeof filter === 'string' ? [filter] : (filter ?? []);
}

/** Parsed search box query. Plain text matches messages and authors; operators narrow it. */
export interface SearchQuery {
  /** Positive leaves to mark in a Boolean search. Only used when locating matches. */
  readonly highlights?: readonly (SearchQuery & { readonly hash?: string })[];
  /** Calendar periods in the viewer's time zone. Multiple constraints intersect. */
  readonly authored?: readonly string[];
  readonly committed?: readonly string[];
  readonly timeZone?: string;
  /** Exact, mailmapped contributor keys as used by Statistics. */
  readonly contributor?: readonly string[];
  readonly committer?: readonly string[];
  readonly branch?: readonly string[];
  readonly exclude?: readonly string[];
  readonly is?: readonly string[];
  /** A Statistics path, under its newest name in the selected line window. */
  readonly hotspot?: readonly string[];
  readonly folder?: readonly string[];
  readonly counted?: readonly string[];
  readonly text?: string;
  readonly author?: AuthorFilter;
  readonly message?: string;
  /**
   * Text the commits added or removed: git's pickaxe (`-S`), which reads what every commit
   * changed and so takes far longer than the rest. With `regex`, an expression that a line they
   * added or removed matches (`-G`).
   */
  readonly changed?: string;
  /**
   * `text`, `message`, `author` and `changed` are extended regular expressions (as git reads
   * them), not the words themselves. Either way, letter case does not matter.
   */
  readonly regex?: boolean;
  readonly paths?: readonly string[];
  /** Dates in any format git understands ("2024-01-01", "2 weeks ago"). */
  readonly after?: string;
  readonly before?: string;
  /** Only commits that the last fetch brought, of those that brought any (`fetched:last`). */
  readonly fetched?: boolean;
}

/** The search for what the last fetch brought, as it is typed. */
export { FETCHED_LAST, HISTORY_OPERATORS } from './searchTerms';

export interface SearchResult {
  readonly shas: readonly string[];
  /** More matches exist than were returned. */
  readonly truncated: boolean;
}

export function hasHistoryFilter(query: SearchQuery): boolean {
  return HISTORY_OPERATORS.some((op) => query[op] !== undefined);
}

/**
 * Parses "fix @alice file:src/ after:2024-01-01 message:login changed:retry #abc" into a query.
 * Whether its words are regular expressions is not written in it: the search box has a switch.
 */
export function parseSearch(input: string, regex = false): SearchQuery & { readonly hash?: string } {
  const filters: Partial<Record<(typeof HISTORY_OPERATORS)[number], string[]>> = {};
  const words: string[] = [];
  const authors: string[] = [];
  let message: string | undefined;
  let changed: string | undefined;
  let hash: string | undefined;
  let after: string | undefined;
  let before: string | undefined;
  let fetched: boolean | undefined;
  const paths: string[] = [];
  for (const { raw, key, prefix, quoted, incomplete } of searchTerms(input)) {
    if (incomplete) {
      words.push(raw);
      continue;
    }
    const argument = raw.slice(prefix);
    const value = quoted ? argument.slice(1, -1) : argument;
    let literal = value;
    if ((isHistoryOperator(key) && !(regex && key === 'committer')) || key === 'file') {
      // Structured operators use JSON quoting. Regex patterns keep their escapes.
      if (quoted && value.includes('\\')) {
        try {
          literal = JSON.parse(argument) as string;
        } catch {
          /* literal path */
        }
      }
    }
    if (isHistoryOperator(key)) {
      (filters[key] ??= []).push(literal);
      continue;
    }
    if (key === 'author') {
      if (value) authors.push(value);
    } else if (key === 'message') message = value;
    else if (key === 'changed') changed = value || undefined;
    else if (key === 'file') paths.push(literal);
    else if (key === 'after') after = value;
    else if (key === 'before') before = value;
    else if (key === 'fetched') fetched = true;
    else if (key === 'hash') hash = value.toLowerCase();
    else words.push(quoted ? value : raw);
  }
  const text = words.join(' ').trim();
  return {
    ...filters,
    text: text || undefined,
    author: authors.length > 1 ? authors : authors[0],
    message,
    changed,
    hash,
    paths: paths.length > 0 ? paths : undefined,
    after,
    before,
    fetched,
  };
}

/** Parses the `refs` string of a default-tab template ('all', 'head', 'local' or ref names/globs). */
export function parseRefScope(refs: string): RefScope {
  const trimmed = refs.trim();
  if (trimmed === 'all' || trimmed === '') return { type: 'all' };
  if (trimmed === 'head' || trimmed === 'HEAD') return { type: 'head' };
  if (trimmed === 'local') return { type: 'local' };
  return { type: 'refs', refs: trimmed.split(/\s+/) };
}

export interface GitInfo {
  readonly path: string;
  readonly version: string;
  readonly supported: boolean;
}
