import type { BranchAuthor, BranchTips } from '../../shared/branches';
import type { ShortDiff } from '../../shared/hunks';
import { followedPath } from '../../shared/models';
import type {
  ChangedFile,
  CommitDetails,
  CommitMeta,
  CommitStats,
  CompareSummary,
  HeadInfo,
  RefInfo,
  RefsSnapshot,
  RemoteInfo,
  SearchQuery,
  SearchResult,
  StashDetails,
  StashEntry,
  ViewConfig,
  WorkingTreeSummary,
  WorktreeChanges,
} from '../../shared/models';
import type { CommitMatch } from '../../shared/searchMatch';
import { SharedReads } from '../../shared/sharedReads';
import { revisions } from '../git/args';
import { CatFileReader } from '../git/catFile';
import { GitError } from '../git/errors';
import { EarlierNames } from '../log/follow';
import { badPattern, hidesMany, searchArgs, startsAfter, viewStarts } from '../log/revList';
import { readSearchMatches } from '../log/searchMatches';
import { bodyOf, excerptOf, parseCommit, subjectOf, type RawCommit } from '../parsers/commit';
import { COMMIT_STATS_FLAGS, COMMIT_STATS_LINES_FLAG, parseCommitStats } from '../parsers/commitStats';
import { parseRawNumstat } from '../parsers/diff';
import {
  composeRefRecords,
  parseRefObject,
  parseRefRecords,
  parseRefs,
  pickTrunk,
  REFS_FAST_FORMAT,
  REFS_FORMAT,
  REFS_NAMES_FORMAT,
  REFS_PATTERNS,
  splitRefRecords,
  type RefObject,
} from '../parsers/refs';
import { parseStatus, summarizeStatus, type StatusResult } from '../parsers/status';
import { BranchChangesReader } from './branchChanges';
import { BranchStandingsReader } from './branchStandings';
import { parseRemoteBranches, remoteBranchesArgs } from './clone';
import { markUnfetched } from './fetchChoice';
import { LastFetch } from './lastFetch';
import { RemoteTags } from './remoteTags';
import { readConfiguredRemotes, readRemotes } from './remotes';
import type { Repository } from './repository';
import { readStashList } from './stash';
import { readShortDiff, type ShortDiffRequest } from './shortDiff';
import { completeSubmoduleChanges, withCheckedOutCommits } from './submodules';

/** The empty tree, used as the "before" side of root commits. */
export function emptyTree(objectFormat: 'sha1' | 'sha256'): string {
  return objectFormat === 'sha256'
    ? '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321'
    : '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
}

/**
 * Flags for every diff Lanefold parses: never run user diff drivers or textconv filters; full
 * object names (a submodule's commits).
 */
const DIFF_FLAGS = ['-z', '--raw', '--numstat', '-M', '--no-ext-diff', '--no-textconv', '--no-abbrev'];
/** The same without counting lines, for which git reads what is in the files: many times quicker. */
const LIST_FLAGS = DIFF_FLAGS.filter((flag) => flag !== '--numstat');

/** How changed files are read. */
export interface FilesRead {
  /** Their lines are counted too (as they are unless this is false: see {@link ChangedFile.uncounted}). */
  readonly lines?: boolean;
  /** Stops git when nobody waits for them any more. */
  readonly signal?: AbortSignal;
}

const META_CACHE_SIZE = 20_000;
/** Commits read in one go for the latest commit of every branch (well under what is remembered). */
const TIPS_AT_ONCE = 5000;
/** Commits whose file and line counts are remembered (a few numbers each). */
const STATS_CACHE_SIZE = 50_000;

/** Objects remembered for reading refs (a tag-heavy repository has tens of thousands). */
const REF_OBJECTS_LIMIT = 200_000;
/** Up to this many new ref objects are read one by one; more, and one full pass is quicker. */
const REF_OBJECTS_READ_MAX = 300;

/** Read-side queries for one repository (refs, status, commit metadata, diffs). */
export class RepoData {
  private reader: CatFileReader | undefined;
  private metaCache = new Map<string, CommitMeta>();
  /** What commits changed, as far as it was read (with or without lines): commits are immutable. */
  private statsCache = new Map<string, CommitStats>();
  /** Type, peeled object and date of the objects refs point to (immutable per object ID). */
  private refObjects = new Map<string, RefObject>();
  /** A full read of every ref's object in progress: reads starting meanwhile wait, then go fast. */
  private fullRefRead: Promise<unknown> | undefined;
  /** Bumped when the repository is reported changed: reads started before are not fresh. */
  private epoch = 0;
  /** Reads in progress that views may share (see {@link status}). */
  private readonly sharedReads = new Map<
    string,
    { readonly epoch: number; readonly result: Promise<unknown> }
  >();

  /**
   * Where two revisions part and how far each went on, per state of the repository (see
   * {@link epoch}): git walks history for it, and a comparison is read twice (see `lines` in
   * {@link FilesRead}).
   */
  private readonly partings = new SharedReads<Pick<CompareSummary, 'mergeBase' | 'onlyInA' | 'onlyInB'>>(20);

  /** The names files had before they were renamed, for the histories that follow them. */
  readonly earlierNames: EarlierNames;
  /** How branches stand against one of them. */
  readonly standings: BranchStandingsReader;
  /** How much branches change since they left the one they are compared with. */
  readonly branchChanges: BranchChangesReader;
  /** What the remotes have of tags, as last read (shared by worktrees: given, then not disposed). */
  readonly remoteTags: RemoteTags;
  private readonly ownsRemoteTags: boolean;
  /** The commits the last fetch brought (shared by worktrees). */
  readonly lastFetch: LastFetch;
  /** The branches each remote had when it was last asked for all of them, by its name. */
  readonly remoteBranches = new Map<string, readonly string[]>();

  constructor(
    readonly repo: Repository,
    remoteTags?: RemoteTags,
    lastFetch?: LastFetch,
  ) {
    this.earlierNames = new EarlierNames(repo);
    this.standings = new BranchStandingsReader(repo);
    this.branchChanges = new BranchChangesReader(repo);
    this.remoteTags = remoteTags ?? new RemoteTags();
    this.ownsRemoteTags = !remoteTags;
    this.lastFetch = lastFetch ?? new LastFetch();
  }

  private catFile(): CatFileReader {
    this.reader ??= new CatFileReader(this.repo.runner, this.repo.root, {
      mailmap: this.repo.runner.features.catFileMailmap,
    });
    return this.reader;
  }

  /** Prepares the object reader so the first metadata request does not wait for a spawn. */
  warmUp(): void {
    try {
      this.catFile().warmUp();
    } catch {
      // The first read will report the problem.
    }
  }

  /** Every ref, HEAD and the trunk; `shared` as for {@link status}. */
  refs(read: { shared?: boolean } = {}): Promise<RefsSnapshot> {
    return read.shared ? this.shared('refs', () => this.readRefs()) : this.readRefs();
  }

  /** The branch checked out and its commit; `shared` as for {@link status}. */
  head(read: { shared?: boolean } = {}): Promise<HeadInfo> {
    return read.shared ? this.shared('head', () => this.repo.head()) : this.repo.head();
  }

  /** The configured remotes; `shared` as for {@link status}. */
  remotes(read: { shared?: boolean } = {}): Promise<RemoteInfo[]> {
    return read.shared ? this.shared('remotes', () => readRemotes(this.repo)) : readRemotes(this.repo);
  }

  /** Asks a remote which branches it has now, fetched here or not. */
  async askForBranches(remote: string): Promise<readonly string[]> {
    const configured = (await readConfiguredRemotes(this.repo)).some(({ name }) => name === remote);
    if (!configured) throw new Error(`There is no remote named ${remote}.`);
    const { stdout } = await this.repo.git(remoteBranchesArgs(remote), {
      readOnly: true,
      label: `Branches of ${remote}`,
    });
    const names = parseRemoteBranches(stdout);
    this.remoteBranches.set(remote, names);
    return names;
  }

  private async readRefs(): Promise<RefsSnapshot> {
    const [records, head] = await Promise.all([this.readRefRecords(), this.repo.head()]);
    let refs = this.withRemoteTags(parseRefRecords(records), records);
    if (refs.some((ref) => ref.gone))
      refs = markUnfetched(refs, await readConfiguredRemotes(this.repo).catch(() => []));
    // The remote's default branch, from refs/remotes/<remote>/HEAD (prefer "origin").
    let remoteHead: string | undefined;
    for (const [name, , , , , , , symref] of records) {
      if (name?.endsWith('/HEAD') && symref?.startsWith('refs/remotes/')) {
        const short = symref.slice('refs/remotes/'.length);
        if (!remoteHead || name === 'refs/remotes/origin/HEAD') remoteHead = short;
      }
    }
    return { refs, head, trunk: pickTrunk(refs, remoteHead) };
  }

  /** Tags with what each remote whose tags are known has of their names (records: their objects). */
  private withRemoteTags(refs: RefInfo[], records: readonly (readonly string[])[]): RefInfo[] {
    if (this.remoteTags.remotes.length === 0) return refs;
    const objects = new Map<string, string>();
    for (const [name, , object] of records) {
      if (name?.startsWith('refs/tags/') && object) objects.set(name, object);
    }
    return refs.map((ref) =>
      ref.kind === 'tag' ? { ...ref, remotes: this.remoteTags.has(ref.short, objects.get(ref.name)) } : ref,
    );
  }

  /**
   * `for-each-ref` records in {@link REFS_FORMAT}. Reading every ref's object is the slow part
   * (a second or so with 40,000 tags), so objects are remembered: later reads list the refs
   * without opening objects and read only the few new ones.
   */
  private async readRefRecords(): Promise<string[][]> {
    const refObjects = this.refObjects;
    const options = { readOnly: true, background: true, label: 'Read refs' } as const;
    // Views load together: the first read opens every object, the others wait and reuse them.
    if (refObjects.size === 0 && this.fullRefRead) await this.fullRefRead.catch(() => undefined);
    if (refObjects.size > 0) {
      const { stdout } = await this.repo.git(
        ['for-each-ref', `--format=${REFS_FAST_FORMAT}`, ...REFS_PATTERNS],
        options,
      );
      const fast = splitRefRecords(stdout);
      const unknown = new Set<string>();
      for (const [, object, , , , symref] of fast) {
        if (object && !symref && !refObjects.has(object)) unknown.add(object);
      }
      if (unknown.size <= REF_OBJECTS_READ_MAX) {
        const objects = await this.catFile().readObjects([...unknown]);
        [...unknown].forEach((oid, index) => {
          const object = objects[index];
          if (object) this.rememberRefObject(refObjects, oid, parseRefObject(object.type, object.data));
        });
        return composeRefRecords(fast, refObjects);
      }
    }
    const read = this.repo.git(['for-each-ref', `--format=${REFS_FORMAT}`, ...REFS_PATTERNS], options);
    this.fullRefRead = read;
    let stdout: string;
    try {
      ({ stdout } = await read);
    } finally {
      if (this.fullRefRead === read) this.fullRefRead = undefined;
    }
    const records = splitRefRecords(stdout);
    for (const [, type, object, peeled, , , , symref, created] of records) {
      if (!object || symref || !type) continue;
      this.rememberRefObject(refObjects, object, {
        type,
        peeled: peeled || undefined,
        date: Number(created) || undefined,
      });
    }
    return records;
  }

  private rememberRefObject(refObjects: Map<string, RefObject>, oid: string, object: RefObject): void {
    if (refObjects.size >= REF_OBJECTS_LIMIT) refObjects.clear();
    refObjects.set(oid, object);
  }

  /** The repository changed (the watcher saw it, or an operation ran): reads in flight may be stale. */
  changed(history = false): void {
    this.epoch++;
    if (history) {
      this.reader?.dispose();
      this.reader = undefined;
      // A late response may still write to its old maps, never to the fresh ones.
      this.metaCache = new Map();
      this.statsCache = new Map();
      this.refObjects = new Map();
      this.fullRefRead = undefined;
    }
    this.earlierNames.changed();
  }

  /**
   * `git status`. With `shared`, a read already running since the last reported change is
   * shared instead of starting another: views refreshing after one change ask for the status
   * several times at once, and in a working tree with thousands of changes each read takes
   * half a second. Operations never share: they read right after running git, before any
   * change is reported.
   */
  status(options: { allUntracked?: boolean; shared?: boolean } = {}): Promise<StatusResult> {
    if (!options.shared) return this.readStatus(options);
    return this.shared(options.allUntracked ? 'status:all' : 'status', () => this.readStatus(options));
  }

  /** The read of `key` running since the last reported change, or a new one others may share. */
  private shared<T>(key: string, read: () => Promise<T>): Promise<T> {
    const running = this.sharedReads.get(key);
    if (running?.epoch === this.epoch) return running.result as Promise<T>;
    const entry = { epoch: this.epoch, result: read() };
    this.sharedReads.set(key, entry);
    const done = () => {
      if (this.sharedReads.get(key) === entry) this.sharedReads.delete(key);
    };
    entry.result.then(done, done);
    return entry.result;
  }

  private async readStatus(options: { allUntracked?: boolean }): Promise<StatusResult> {
    const args = ['status', '--porcelain=v2', '--branch', '-z'];
    if (this.repo.runner.features.statusShowStash) args.push('--show-stash');
    if (options.allUntracked) args.push('--untracked-files=all');
    const { stdout } = await this.repo.git(args, { readOnly: true, background: true, label: 'Read status' });
    return parseStatus(stdout);
  }

  /** Uncommitted changes as file lists (staged, unstaged, untracked, conflicted). */
  async worktreeChanges(read: { shared?: boolean; signal?: AbortSignal } = {}): Promise<WorktreeChanges> {
    const options = { readOnly: true, background: true, signal: read.signal } as const;
    const [status, staged, unstaged] = await Promise.all([
      this.status({ allUntracked: true, shared: read.shared }),
      this.repo.git(['diff', '--cached', ...DIFF_FLAGS], { ...options, label: 'Staged changes' }),
      this.repo.git(['diff', ...DIFF_FLAGS], { ...options, label: 'Unstaged changes' }),
    ]);
    const file = (path: string, status: ChangedFile['status']): ChangedFile => ({
      path,
      status,
      additions: 0,
      deletions: 0,
      binary: false,
    });
    // A conflicted submodule: the commits of the current and the incoming side.
    const conflicted = status.entries
      .filter((e) => e.kind === 'unmerged')
      .map((e) =>
        e.submodule
          ? { ...file(e.path, 'U'), submodule: { from: e.headOid, to: e.theirsOid } }
          : file(e.path, 'U'),
      );
    const conflictPaths = new Set(conflicted.map((f) => f.path));
    // Unmerged paths also show up in both diffs; they belong to the conflicts group only.
    const tracked = (output: string) =>
      parseRawNumstat(output).filter((f) => f.status !== 'U' && !conflictPaths.has(f.path));
    return {
      staged: tracked(staged.stdout),
      // Submodules: the commit checked out in each, and what is edited inside.
      unstaged: await completeSubmoduleChanges(this.repo, tracked(unstaged.stdout), status),
      untracked: status.entries.filter((e) => e.kind === 'untracked').map((e) => file(e.path, 'A')),
      conflicted,
    };
  }

  async workingTree(read: { shared?: boolean } = {}): Promise<WorkingTreeSummary> {
    // Counted like the file lists (every untracked file, not folders), so the numbers agree.
    return summarizeStatus(await this.status({ allUntracked: true, shared: read.shared }));
  }

  private async rawCommit(sha: string): Promise<RawCommit | undefined> {
    const bytes = await this.catFile().read(sha);
    return bytes ? parseCommit(bytes) : undefined;
  }

  private toMeta(sha: string, raw: RawCommit): CommitMeta {
    return {
      sha,
      parents: raw.parents,
      author: raw.author.name,
      authorEmail: raw.author.email,
      authorTime: raw.author.time,
      committer: raw.committer.name,
      committerEmail: raw.committer.email,
      committerTime: raw.committer.time,
      subject: subjectOf(raw.message),
      excerpt: excerptOf(raw.message),
      signed: raw.signed,
    };
  }

  /** Metadata for graph rows, served from one persistent `cat-file` process with an LRU cache. */
  async commitMetas(shas: readonly string[]): Promise<CommitMeta[]> {
    const metaCache = this.metaCache;
    const missing = shas.filter((sha) => !metaCache.has(sha));
    if (missing.length > 0) {
      const raws = await Promise.all(missing.map((sha) => this.rawCommit(sha)));
      missing.forEach((sha, i) => {
        const raw = raws[i];
        if (raw) metaCache.set(sha, this.toMeta(sha, raw));
      });
      while (metaCache.size > META_CACHE_SIZE) {
        metaCache.delete(metaCache.keys().next().value as string);
      }
    }
    return shas.flatMap((sha) => {
      const meta = metaCache.get(sha);
      return meta ? [meta] : [];
    });
  }

  /** Who made the latest commit of every local and remote branch, and its subject. */
  async branchTips(signal?: AbortSignal): Promise<BranchTips> {
    const [{ refs }, self] = await Promise.all([this.refs({ shared: true }), this.ownAddress(signal)]);
    const tips = [...new Set(refs.filter((ref) => ref.kind !== 'tag').map((ref) => ref.target))];
    const authors: BranchAuthor[] = [];
    const known = new Map<string, number>();
    const commits: Record<string, readonly [number, string]> = {};
    for (let from = 0; from < tips.length; from += TIPS_AT_ONCE) {
      signal?.throwIfAborted();
      for (const meta of await this.commitMetas(tips.slice(from, from + TIPS_AT_ONCE))) {
        const key = `${meta.author}\0${meta.authorEmail}`;
        let author = known.get(key);
        if (author === undefined) {
          author = authors.push({ name: meta.author, email: meta.authorEmail }) - 1;
          known.set(key, author);
        }
        commits[meta.sha] = [author, meta.subject];
      }
    }
    return { authors, commits, self };
  }

  /** The address git makes commits with here (none while it does not know who one is). */
  private async ownAddress(signal?: AbortSignal): Promise<string | undefined> {
    const ident = await this.repo
      .git(['var', 'GIT_AUTHOR_IDENT'], {
        readOnly: true,
        background: true,
        label: 'Your identity',
        okExitCodes: [0, 128],
        signal,
      })
      .catch(() => undefined);
    return ident?.exitCode === 0 ? /<([^<>]*)>/.exec(ident.stdout)?.[1] : undefined;
  }

  /**
   * How much commits changed, for the graph's Files and Lines columns: files added, changed and
   * removed against the first parent and, with `lines`, their lines (git then reads the files'
   * contents, which takes many times longer). One git process reads all that is not remembered;
   * commits that are not in the repository are left out.
   */
  async commitStats(shas: readonly string[], lines: boolean, signal?: AbortSignal): Promise<CommitStats[]> {
    const statsCache = this.statsCache;
    const known = (sha: string) => {
      const stats = statsCache.get(sha);
      return stats && (!lines || stats.lines) ? stats : undefined;
    };
    const missing = [...new Set(shas.filter((sha) => !known(sha)))];
    // Their parents say what a merge is compared with, and which commits the repository has
    // (git stops at one it does not have). The graph read them already for the rows it shows.
    const metas = missing.length > 0 ? await this.commitMetas(missing) : [];
    if (metas.length > 0) {
      const { stdout } = await this.repo.git(
        ['diff-tree', ...COMMIT_STATS_FLAGS, ...(lines ? [COMMIT_STATS_LINES_FLAG] : [])],
        {
          // A merge's line names the parent to compare it with: its first.
          stdin: metas
            .map((meta) => (meta.parents.length > 1 ? `${meta.sha} ${meta.parents[0]}\n` : `${meta.sha}\n`))
            .join(''),
          readOnly: true,
          background: true,
          label: lines ? 'Lines changed by commits' : 'Files changed by commits',
          signal,
        },
      );
      for (const stats of parseCommitStats(stdout, lines)) {
        // Read again, a commit is the newest remembered.
        statsCache.delete(stats.sha);
        statsCache.set(stats.sha, stats);
      }
      while (statsCache.size > STATS_CACHE_SIZE) {
        statsCache.delete(statsCache.keys().next().value as string);
      }
    }
    return shas.flatMap((sha) => {
      const stats = known(sha);
      return stats ? [stats] : [];
    });
  }

  /**
   * Files changed between two revisions. `base` undefined means the empty tree; `target` may be
   * 'WORKTREE' (files on disk) or 'INDEX' (staged), and `base` may be 'INDEX' for unstaged changes.
   */
  async diffFiles(
    base: string | undefined,
    target: string,
    { lines = true, signal }: FilesRead = {},
  ): Promise<ChangedFile[]> {
    const from = base ?? emptyTree(this.repo.objectFormat);
    const flags = lines ? DIFF_FLAGS : LIST_FLAGS;
    let args: string[];
    if (target === 'WORKTREE') args = ['diff', ...flags, ...(from === 'INDEX' ? [] : revisions(from))];
    else if (target === 'INDEX') args = ['diff', '--cached', ...flags, ...revisions(from)];
    else args = ['diff-tree', '-r', ...flags, ...revisions(from, target)];
    const { stdout } = await this.repo.git(args, {
      readOnly: true,
      label: lines ? 'Changed files' : 'Names of changed files',
      signal,
    });
    const files = parseRawNumstat(stdout, lines);
    // On disk, a submodule is at the commit checked out in it (git's diff leaves it out).
    return target === 'WORKTREE' ? withCheckedOutCommits(this.repo, files) : files;
  }

  /** The first changed lines of a file between two revisions (see {@link diffFiles} for those). */
  shortDiff(
    base: string | undefined,
    request: Omit<ShortDiffRequest, 'from'>,
    signal?: AbortSignal,
  ): Promise<ShortDiff> {
    return readShortDiff(this.repo, { ...request, from: base ?? emptyTree(this.repo.objectFormat) }, signal);
  }

  async commitDetails(sha: string, read: FilesRead = {}): Promise<CommitDetails> {
    const raw = await this.rawCommit(sha);
    if (!raw) throw Object.assign(new Error(`Commit ${sha} not found`), { code: 'badRevision' });
    const diffBase = raw.parents[0];
    const files = await this.diffFiles(diffBase, sha, read);
    return { ...this.toMeta(sha, raw), body: bodyOf(raw.message), diffBase, files };
  }

  /**
   * The branches, remote branches and tags whose history holds a commit, the oldest first (by
   * the date of their commit or tag), without upstreams. git walks history for it: on a large
   * repository it can take a while, so it runs in the background and stops when `signal` aborts.
   */
  async refsContaining(sha: string, signal?: AbortSignal): Promise<RefInfo[]> {
    const { stdout } = await this.repo.git(
      [
        'for-each-ref',
        `--contains=${sha}`,
        '--sort=creatordate',
        `--format=${REFS_NAMES_FORMAT}`,
        ...REFS_PATTERNS,
      ],
      { readOnly: true, background: true, label: 'Branches containing a commit', signal },
    );
    return parseRefs(stdout);
  }

  stashList(): Promise<StashEntry[]> {
    return readStashList(this.repo);
  }

  /** The files a stash holds: its working-tree changes, the staged part, and untracked files. */
  async stashDetails(sha: string, read: FilesRead = {}): Promise<StashDetails> {
    const raw = await this.rawCommit(sha);
    if (!raw || raw.parents.length < 2)
      throw Object.assign(new Error(`${sha} is not a stash`), { code: 'badRevision' });
    const [base, indexCommit, untrackedCommit] = raw.parents as [string, string, string?];
    const [files, staged, untracked] = await Promise.all([
      this.diffFiles(base, sha, read),
      this.diffFiles(base, indexCommit, read),
      untrackedCommit ? this.diffFiles(undefined, untrackedCommit, read) : Promise.resolve([]),
    ]);
    return { sha, base, files, staged, untracked, indexCommit, untrackedCommit };
  }

  async mergeBase(a: string, b: string, signal?: AbortSignal): Promise<string | undefined> {
    const result = await this.repo.git(['merge-base', ...revisions(a, b)], {
      readOnly: true,
      label: 'Merge base',
      okExitCodes: [0, 1],
      signal,
    });
    return result.exitCode === 0 ? result.stdout.trim() : undefined;
  }

  /** Ahead/behind counts plus file changes between two revisions. */
  async compare(
    a: string,
    b: string,
    mode: 'three-dot' | 'two-dot' = 'three-dot',
    read: FilesRead = {},
  ): Promise<CompareSummary> {
    const parting = await this.partings.read(
      `${this.epoch}\0${a}\0${b}`,
      (signal) => this.readParting(a, b, signal),
      read.signal,
    );
    const base = mode === 'three-dot' ? (parting.mergeBase ?? emptyTree(this.repo.objectFormat)) : a;
    const files = await this.diffFiles(base, b, read);
    return { a, b, ...parting, files, mode };
  }

  private async readParting(a: string, b: string, signal: AbortSignal) {
    const [mergeBase, counts] = await Promise.all([
      this.mergeBase(a, b, signal),
      this.repo.git(['rev-list', '--left-right', '--count', ...revisions(`${a}...${b}`)], {
        readOnly: true,
        label: 'Compare',
        signal,
      }),
    ]);
    const [onlyInA, onlyInB] = counts.stdout.trim().split(/\s+/).map(Number);
    return { mergeBase, onlyInA: onlyInA ?? 0, onlyInB: onlyInB ?? 0 };
  }

  /**
   * Commits in a view's scope matching a search. Plain text runs as two queries (message, author)
   * whose results are merged; `truncated` reports that some query hit the limit. A search for
   * what commits changed reads every commit's changes: it can take long, and `signal` stops it.
   * What the last fetch brought is not looked for further down than where it begins.
   */
  async search(
    view: ViewConfig,
    head: HeadInfo,
    query: SearchQuery,
    limit = 2000,
    signal?: AbortSignal,
  ): Promise<SearchResult> {
    const starts = viewStarts(
      view,
      head,
      hidesMany(view) ? (await this.refs({ shared: true })).refs : undefined,
    );
    if (!starts) return { shas: [], truncated: false };
    // A file's history is searched as it is shown: under the names the file had before, too.
    const file = view.follow === false ? undefined : followedPath(view);
    const names = file === undefined ? [] : this.earlierNames.recall(starts, file).names;
    const fetched = query.fetched ? await this.lastFetch.read(this.repo, signal) : undefined;
    if (query.fetched && !fetched?.commits.size) return { shas: [], truncated: false };
    const from = fetched ? startsAfter(starts, fetched.known) : starts;
    // Others may be among those git finds there: the limit is for the ones that were fetched.
    const variants = searchArgs(
      view,
      head,
      query,
      fetched || limit === Infinity ? undefined : limit,
      names,
      from,
    );
    if (!variants) return { shas: [], truncated: false };
    const options = { readOnly: true, label: 'Search', signal, stdin: from.stdin };
    const outputs = await Promise.all(variants.map((args) => this.repo.git(args, options))).catch(
      (error: unknown) => {
        // An expression git cannot read is the search's own mistake: told as such, with git's
        // reason, not as a command that failed.
        const reason = error instanceof GitError ? badPattern(error.stderr, query) : undefined;
        throw reason ? Object.assign(new Error(reason), { code: 'badPattern' }) : error;
      },
    );
    const seen = new Set<string>();
    let truncated = false;
    for (const { stdout } of outputs) {
      const lines = stdout.split('\n').filter(Boolean);
      const found = fetched ? lines.filter((sha) => fetched.commits.has(sha)) : lines;
      if (found.length >= limit) truncated = true;
      for (const sha of found.slice(0, limit)) seen.add(sha);
    }
    return { shas: [...seen], truncated };
  }

  /** Where commits a search found match it (see {@link readSearchMatches}); missing ones are left out. */
  async searchMatches(
    shas: readonly string[],
    query: SearchQuery,
    signal?: AbortSignal,
  ): Promise<CommitMatch[]> {
    const raws = await Promise.all(shas.map((sha) => this.rawCommit(sha)));
    const commits = raws.flatMap((raw, index) => (raw ? [{ ...raw, sha: shas[index]! }] : []));
    return readSearchMatches(this.repo, commits, query, signal);
  }

  /** Commits reachable from `include` but not from `exclude` (newest first, capped). */
  async commitsBetween(
    exclude: string,
    include: string,
    limit = 500,
    signal?: AbortSignal,
  ): Promise<string[]> {
    const { stdout } = await this.repo.git(
      ['rev-list', `--max-count=${limit}`, ...revisions(include, `^${exclude}`)],
      { readOnly: true, label: 'Commits between', signal },
    );
    return stdout.split('\n').filter(Boolean);
  }

  dispose(): void {
    this.reader?.dispose();
    this.reader = undefined;
    this.metaCache.clear();
    this.statsCache.clear();
    this.branchChanges.dispose();
    if (this.ownsRemoteTags) this.remoteTags.dispose();
  }
}
