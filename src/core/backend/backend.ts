import { parseRebaseMemory, rebaseMemoryKey } from '../../shared/rebaseMemory';
import { readFetched } from '../repo/fetchChoice';
import { branchRevision, readRebaseTargets, recentBranches, type RebaseTargets } from '../repo/branchChoices';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { COUNT_LIMIT } from '../../shared/branches';
import { isReadOnlyGitCommand, parseCommandLine } from '../../shared/commandLine';
import {
  followedPath,
  hasChanges,
  viewShowsWorkingTree,
  type GitInfo,
  type RepoChangeKind,
  type WorkingTreeSummary,
} from '../../shared/models';
import { ignorePattern } from '../../shared/ignore';
import { isObjectId } from '../../shared/oid';
import type { OperationResult } from '../../shared/operations';
import type { HostApi, HostEvents, ReposState, WebviewApi, WebviewEvents } from '../../shared/protocol';
import { RpcEndpoint, type Handlers, type RpcTransport } from '../../shared/rpc';
import type { ConsoleLog } from '../console/consoleLog';
import { filePaths } from '../git/args';
import { isSupportedVersion } from '../git/binary';
import type { GitRunner } from '../git/runner';
import { pathKind, viewTip } from '../log/follow';
import { searchHistory } from '../log/historySearch';
import { searchExpression } from '../log/expressionSearch';
import { parseExpression } from '../../shared/searchExpression';
import { LogEngine, type LogStream } from '../log/logEngine';
import { preloadTips, revListArgs, viewStarts } from '../log/revList';
import { validJournal } from '../ops/journal';
import { RepoOperations } from '../ops/operations';
import { conflictStages, readOpState } from '../ops/opState';
import { takeSnapshot } from '../ops/snapshot';
import { readRecentAuthors } from '../repo/authors';
import { readCodeHosts } from '../repo/codeHosts';
import { tagChoices, type TagChoice } from '../repo/commandChoices';
import { conflictsLeft } from '../repo/conflictMarkers';
import { addIgnorePatterns, ignoreFile } from '../repo/ignore';
import {
  applyToIndex,
  checkArea,
  checkFilePath,
  differsOnDisk,
  lineRequest,
  linePatchFor,
  readFileDiff,
  toFileHunks,
} from '../repo/lineStaging';
import { formatPatches, patchFileName } from '../repo/patches';
import { readLostCommits } from '../repo/lostCommits';
import { LastFetch } from '../repo/lastFetch';
import { readPullSettings } from '../repo/pullSettings';
import { readReflog, readReflogRefs } from '../repo/reflog';
import type { RepositoryRegistry } from '../repo/registry';
import { RemoteTags } from '../repo/remoteTags';
import { RepoData } from '../repo/repoData';
import type { Repository } from '../repo/repository';
import { compareRewrite, rewritePairDetails } from '../repo/rewriteCompare';
import { verifyCommitSignatures, verifySignature } from '../repo/signature';
import { linkedRepositoryFolder, readSubmoduleConflicts, readSubmodules } from '../repo/submodules';
import { readTag } from '../repo/tags';
import { findInTree, listTree, TREE_MATCH_LIMIT } from '../repo/tree';
import { readWorktrees } from '../repo/worktrees';
import { checkLineCounting, checkStatsQuery, checkStatsScope, StatsService } from '../stats/repoStats';
import { DisposableStore, Emitter, type Disposable } from '../util/emitter';
import { paths } from '../util/paths';
import {
  checkCount,
  checkFilePaths,
  checkLook,
  checkObjectId,
  checkObjectIds,
  checkOneOf,
  checkRefName,
  checkReflogRef,
  checkRev,
  checkRewriteTarget,
  checkText,
  checkWebUrl,
} from './params';
import { BackgroundFetch } from './backgroundFetch';
import type { Platform } from './platform';
import { openReposLog } from './reposLog';

export type HostEndpoint = RpcEndpoint<HostApi, WebviewApi, HostEvents, WebviewEvents>;

const COMPARE_MODES = ['three-dot', 'two-dot'] as const;
const IGNORE_WHATS = ['file', 'folder', 'extension'] as const;
const IGNORE_SCOPES = ['shared', 'local'] as const;
const MINUTE_MS = 60_000;
/** The longest commit message kept while it is written (characters). */
const MAX_DRAFT = 1_000_000;
/** What carries a signature Lanefold checks. */
const SIGNED_KINDS = ['commit', 'tag'] as const;

/** The commits a merge in progress brings in (MERGE_HEAD; several for an octopus merge). */
async function mergeHeads(repo: Repository): Promise<string[]> {
  try {
    const text = await readFile(repo.gitPath('MERGE_HEAD'), 'utf8');
    return text.split('\n').filter(isObjectId);
  } catch {
    return [];
  }
}

/**
 * The file is in the working tree, to open: one listed in a commit, a compare or a stash may have
 * been renamed or deleted since, or be on another branch only. A path outside the repository is
 * left to the platform, which refuses any path that is not a file of it.
 */
async function assertWorkingTreeFile(repo: Repository, file: string): Promise<void> {
  const full = resolve(repo.root, file);
  if (paths.relativeInside(repo.root, full) === undefined) return;
  const found = await stat(full).then(
    (stats) => stats.isFile(),
    () => false,
  );
  if (!found)
    throw new Error(
      `${file} is not in the working tree: it was renamed or deleted, or is on another branch only.`,
    );
}

export interface BackendOptions {
  readonly platform: Platform;
  readonly registry: RepositoryRegistry;
  readonly console: ConsoleLog;
}

/**
 * Implements the webview-facing API on top of the core services. One backend serves every
 * connected webview (the panel and any pop-out editor tabs) and broadcasts events to all.
 */
export class Backend implements Disposable {
  private readonly endpoints = new Set<HostEndpoint>();
  private readonly ready = new Set<HostEndpoint>();
  private readonly onDidConnectEmitter = new Emitter<HostEndpoint>();
  /** Fires when a webview finished loading and is ready for calls. */
  readonly onDidConnect = this.onDidConnectEmitter.event;
  private readonly store = new DisposableStore();
  private runner: GitRunner | undefined;
  private gitError: string | undefined;
  private searching = false;
  private readonly logEngine: LogEngine;
  private readonly repoData = new Map<string, RepoData>();
  /** What the remotes have of tags, per repository (its worktrees share it: by common git dir). */
  private readonly remoteTags = new Map<string, RemoteTags>();
  /** The commits the last fetch brought, per repository in the same way. */
  private readonly lastFetches = new Map<string, LastFetch>();
  private readonly repoOps = new Map<string, RepoOperations>();
  /** Repositories running an operation: changes seen meanwhile, broadcast once it is over. */
  private readonly held = new Map<string, Set<RepoChangeKind>>();
  /** The commands typed in the console that each repository is running, to stop them from there. */
  private readonly typed = new Map<string, Set<AbortController>>();
  /** Open log streams per webview, cancelled when the webview goes away. */
  private readonly logStreams = new Map<HostEndpoint, Map<number, LogStream>>();
  private readonly transports = new Map<HostEndpoint, RpcTransport>();
  /** How each view's host brings it forward, with keyboard focus (a view that can be). */
  private readonly reveals = new Map<HostEndpoint, () => void>();
  /** The main view (the panel), which host commands fall back to. */
  private primary: HostEndpoint | undefined;
  /**
   * The view that had focus last, on screen or not: commands such as Undo act there, and only
   * there, and a command that needs a view brings it back when none is on screen.
   */
  private lastFocused: HostEndpoint | undefined;
  /** Commits read for the Statistics view, kept per repository for a while. */
  private readonly stats = new StatsService({
    onProgress: (progress) => this.broadcast('stats.progress', progress),
  });
  /** Views with an operation under review, and the repository it is for. */
  private readonly reviewing = new Map<HostEndpoint, string>();
  /** Fetches the open repositories in the background, as often as the settings ask. */
  private readonly backgroundFetch = new BackgroundFetch({
    repositories: () => this.options.registry.all,
    quiet: (repo) => this.quiet(repo),
    // It fetched: what it brought is noted, and what the remotes have of tags is read too, as
    // after a fetch asked for.
    fetched: (repo, before) => {
      if (this.options.registry.get(repo.id) !== repo) return;
      if (before)
        void this.lastFetchOf(repo)
          .note(repo, before)
          .catch(() => undefined);
      void this.remoteTagsOf(repo)
        .afterFetch(repo)
        .catch(() => undefined);
    },
  });

  constructor(private readonly options: BackendOptions) {
    const { registry, console, platform } = options;
    this.logEngine = new LogEngine({ workerPath: platform.logWorkerPath, listener: console });
    this.store.add(this.backgroundFetch);
    this.store.add(
      registry.onDidChangeRepos(() => {
        // Drop cached data for repositories that were closed.
        for (const [id, data] of this.repoData) {
          if (!registry.get(id)) {
            data.dispose();
            this.repoData.delete(id);
            this.repoOps.get(id)?.dispose();
            this.repoOps.delete(id);
          }
        }
        for (const [commonDir, tags] of this.remoteTags) {
          if (!registry.all.some((repo) => repo.commonDir === commonDir)) {
            tags.dispose();
            this.remoteTags.delete(commonDir);
          }
        }
        for (const [commonDir, last] of this.lastFetches) {
          if (!registry.all.some((repo) => repo.commonDir === commonDir)) {
            last.dispose();
            this.lastFetches.delete(commonDir);
          }
        }
        this.stats.retain((id) => registry.get(id) !== undefined);
        this.broadcast('repos.changed', this.reposPayload());
      }),
    );
    this.store.add(
      registry.onDidChangeRepo(({ repo, kinds }) => {
        const history = kinds.has('history') || kinds.has('config');
        const mailmap = kinds.has('mailmap');
        this.repoData.get(repo.id)?.changed(history || mailmap);
        // What the remotes have of tags is no history, nor is which commits came last.
        if (!history && mailmap) this.stats.refreshMetadata(repo.id);
        else if (history || kinds.has('refs') || kinds.has('head') || kinds.has('fetchHead'))
          this.stats.changed(repo.id, history);
        // While an operation runs, git's intermediate states are not worth reloading for.
        const held = this.held.get(repo.id);
        if (held) for (const kind of kinds) held.add(kind);
        else {
          if (kinds.has('fetchHead') && !this.backgroundFetch.isFetching(repo))
            void this.remoteTagsOf(repo)
              .afterFetch(repo, { observed: true })
              .catch(() => undefined);
          if (kinds.has('config')) this.remoteTags.get(repo.commonDir)?.configurationChanged(repo);
          this.broadcast('repo.changed', { repoId: repo.id, kinds: [...kinds] });
        }
      }),
    );
    this.store.add(console.onDidChange((entry) => this.broadcast('console.entry', entry)));
    this.store.add(
      platform.onDidChangeSettings((settings) => {
        this.broadcast('settings.changed', settings);
        if (this.runner) this.backgroundFetch.start(settings.fetchInterval * MINUTE_MS);
      }),
    );
  }

  /**
   * Whether nothing goes on in a repository that a background fetch would get in the way of:
   * no operation of Lanefold's is running or under review there, and git is not stopped in the
   * middle of one.
   */
  private async quiet(repo: Repository): Promise<boolean> {
    if (this.held.has(repo.id)) return false;
    for (const reviewed of this.reviewing.values()) if (reviewed === repo.id) return false;
    return readOpState(repo).then(
      (state) => !state.kind,
      () => false,
    );
  }

  /** Called once git has been located (or failed to be). Views that loaded first reload. */
  setGit(runner: GitRunner | undefined, error?: string): void {
    this.runner = runner;
    this.gitError = error;
    // From now on there is something to fetch with (or no longer).
    this.backgroundFetch.start(runner ? this.options.platform.getSettings().fetchInterval * MINUTE_MS : 0);
    this.broadcast('app.resync', {});
  }

  /**
   * Whether the host still looks for git and the workspace's repositories. Views say so
   * meanwhile, rather than that there is no repository.
   */
  setSearching(searching: boolean): void {
    if (this.searching === searching) return;
    this.searching = searching;
    this.broadcast('repos.searching', { searching });
  }

  /**
   * Attaches a webview; the returned endpoint is disposed by {@link disconnect}. The `primary`
   * view (the panel) is where host commands go when no other view is in use; `reveal` brings the
   * view forward with keyboard focus (see {@link showView}).
   */
  connect(
    transport: RpcTransport,
    options: { readonly primary?: boolean; readonly reveal?: () => void } = {},
  ): HostEndpoint {
    this.logEngine.warmUp();
    const endpoint: HostEndpoint = new RpcEndpoint(transport);
    endpoint.implement(this.handlers(endpoint));
    endpoint.on('ui.ready', () => {
      this.ready.add(endpoint);
      this.onDidConnectEmitter.fire(endpoint);
    });
    endpoint.on('ui.refresh', ({ repoIds }) => {
      if (!Array.isArray(repoIds)) return;
      const requested = new Set(repoIds);
      const seen = new Set<string>();
      for (const repo of this.options.registry.all) {
        if (!requested.has(repo.id)) continue;
        // A manual refresh also recovers from missed ref and mailmap notifications.
        this.repoData.get(repo.id)?.changed(true);
        this.stats.refreshMetadata(repo.id, true);
        if (seen.has(repo.commonDir)) continue;
        seen.add(repo.commonDir);
        void this.remoteTagsOf(repo)
          .refresh(repo)
          .catch(() => undefined);
      }
    });
    endpoint.on('ui.focus', ({ focused }) => {
      if (focused) this.lastFocused = endpoint;
    });
    endpoint.on('ui.reviewing', ({ repoId }) => {
      if (typeof repoId === 'string') this.reviewing.set(endpoint, repoId);
      else this.reviewing.delete(endpoint);
    });
    this.endpoints.add(endpoint);
    this.transports.set(endpoint, transport);
    if (options.reveal) this.reveals.set(endpoint, options.reveal);
    if (options.primary) this.primary = endpoint;
    return endpoint;
  }

  disconnect(endpoint: HostEndpoint): void {
    for (const stream of this.logStreams.get(endpoint)?.values() ?? []) stream.cancel();
    this.logStreams.delete(endpoint);
    this.endpoints.delete(endpoint);
    this.ready.delete(endpoint);
    this.transports.delete(endpoint);
    this.reveals.delete(endpoint);
    this.reviewing.delete(endpoint);
    if (this.primary === endpoint) this.primary = undefined;
    if (this.lastFocused === endpoint) this.lastFocused = undefined;
    endpoint.dispose();
  }

  /** Webviews whose script has loaded and registered its handlers. */
  get readyConnections(): readonly HostEndpoint[] {
    return [...this.ready];
  }

  /** Whether the primary view is connected and ready for commands. */
  get primaryReady(): boolean {
    return this.primary !== undefined && this.ready.has(this.primary);
  }

  broadcast<K extends keyof HostEvents & string>(event: K, payload: HostEvents[K]): void {
    for (const endpoint of this.endpoints) endpoint.emit(event, payload);
  }

  /** Whether a view is connected and ready for commands. */
  private usable(endpoint: HostEndpoint | undefined): endpoint is HostEndpoint {
    return endpoint !== undefined && this.ready.has(endpoint);
  }

  /** The view a command goes to among those on screen: the focused one, else the primary, else any. */
  private onScreen(): HostEndpoint | undefined {
    return [this.lastFocused, this.primary, ...this.ready].find(
      (endpoint): endpoint is HostEndpoint =>
        this.usable(endpoint) && this.transports.get(endpoint)?.visible !== false,
    );
  }

  /**
   * The view in use, where a command that needs a view goes: one on screen (see
   * {@link sendCommand}), so that nothing moves while Lanefold is in sight; else the view that
   * had focus last, wherever it is hidden. Undefined when there is neither: the host opens the
   * primary view then.
   */
  viewInUse(): HostEndpoint | undefined {
    return this.onScreen() ?? (this.usable(this.lastFocused) ? this.lastFocused : undefined);
  }

  /** Whether `endpoint` is the primary view (the panel) rather than one popped out of it. */
  isPrimary(endpoint: HostEndpoint): boolean {
    return endpoint === this.primary;
  }

  /** Brings a view forward, with keyboard focus (what its host does for it; nothing without one). */
  showView(endpoint: HostEndpoint): void {
    this.reveals.get(endpoint)?.();
  }

  /**
   * Runs a command in one view, never in several (an Undo must undo once): the focused view if
   * it is on screen, else the primary one, else any view on screen. With `to: 'primary'` only
   * the primary view qualifies (it may still be opening); a view given as `to` takes it itself
   * (hidden, it runs once shown). Returns whether a view took it.
   */
  sendCommand(
    command: string,
    args?: unknown,
    to: 'focused' | 'primary' | HostEndpoint = 'focused',
  ): boolean {
    const candidate = to === 'focused' ? this.onScreen() : to === 'primary' ? this.primary : to;
    const target = this.usable(candidate) ? candidate : undefined;
    target?.emit('command.run', { command, args });
    return target !== undefined;
  }

  private gitInfo(): GitInfo | undefined {
    const binary = this.runner?.binary;
    return (
      binary && {
        path: binary.path,
        version: binary.version.raw,
        supported: isSupportedVersion(binary.version),
      }
    );
  }

  private reposPayload(): ReposState {
    return {
      repos: this.options.registry.all.map((repo) => repo.summary()),
      activeRepoId: this.options.registry.active?.id,
    };
  }

  /**
   * What a repository's checked-out branch can be rebased onto, the likeliest first: where it
   * was rebased onto last time (as remembered for the workspace), its upstream, its recorded
   * base, the main branch.
   */
  async rebaseTargets(repoId: string): Promise<RebaseTargets> {
    const repo = this.repo(repoId);
    const [head, refs] = await Promise.all([repo.head(), this.data(repoId).refs()]);
    const memory = parseRebaseMemory(this.options.platform.storageGet(`ui:${rebaseMemoryKey(repoId)}`));
    return readRebaseTargets(repo, {
      lastUsed: head.branch ? memory.targets[head.branch] : undefined,
      trunk: refs.trunk,
    });
  }

  /** A repository's tags, the newest first (from the refs its views read, which are remembered). */
  async tags(repoId: string): Promise<TagChoice[]> {
    return tagChoices((await this.data(repoId).refs({ shared: true })).refs);
  }

  private repo(repoId: string): Repository {
    const repo = this.options.registry.get(repoId);
    if (!repo) throw Object.assign(new Error(`Unknown repository: ${repoId}`), { code: 'unknownRepo' });
    return repo;
  }

  private data(repoId: string): RepoData {
    let data = this.repoData.get(repoId);
    if (!data) {
      const repo = this.repo(repoId);
      data = new RepoData(repo, this.remoteTagsOf(repo), this.lastFetchOf(repo));
      this.repoData.set(repoId, data);
    }
    return data;
  }

  /**
   * What the remotes of a repository have of tags, kept in the workspace's storage; when it
   * changes, the views of the repository (and of its other worktrees) show it.
   */
  private remoteTagsOf(repo: Repository): RemoteTags {
    let tags = this.remoteTags.get(repo.commonDir);
    if (!tags) {
      const { platform, registry } = this.options;
      const key = `remoteTags:${repo.commonDir}`;
      tags = new RemoteTags({
        load: () => platform.storageGet(key),
        save: (value) => void platform.storageSet(key, value),
      });
      tags.onDidChange(() => {
        for (const other of registry.all)
          if (other.commonDir === repo.commonDir) registry.notifyChange(other.id, ['remoteTags']);
      });
      this.remoteTags.set(repo.commonDir, tags);
      // A saved snapshot may predate a change to the configured remotes.
      tags.configurationChanged(repo);
    }
    return tags;
  }

  /** The commits the last fetch brought, kept and shared as {@link remoteTagsOf} is. */
  private lastFetchOf(repo: Repository): LastFetch {
    let last = this.lastFetches.get(repo.commonDir);
    if (!last) {
      const { platform, registry } = this.options;
      const key = `lastFetch:${repo.commonDir}`;
      last = new LastFetch({
        load: () => platform.storageGet(key),
        save: (value) => void platform.storageSet(key, value),
      });
      last.onDidChange(() => {
        for (const other of registry.all)
          if (other.commonDir === repo.commonDir) registry.notifyChange(other.id, ['lastFetch']);
      });
      this.lastFetches.set(repo.commonDir, last);
    }
    return last;
  }

  /** The uncommitted changes, counted; where there are none, the files settled at a stop are. */
  private async workingTree(repoId: string): Promise<WorkingTreeSummary> {
    const tree = await this.data(repoId).workingTree({ shared: true });
    if (hasChanges(tree)) return tree;
    const settled = await this.ops(repoId)
      .settledFiles()
      .catch(() => 0);
    return settled > 0 ? { ...tree, settled } : tree;
  }

  private ops(repoId: string): RepoOperations {
    let ops = this.repoOps.get(repoId);
    if (!ops) {
      const { platform } = this.options;
      const key = `journal:${repoId}`;
      ops = new RepoOperations(this.repo(repoId), this.data(repoId), {
        store: {
          load: () => validJournal(platform.storageGet(key)),
          save: (journal) => void platform.storageSet(key, journal),
        },
        rebaseScript: platform.sequenceEditorPath
          ? { node: process.execPath, sequenceEditor: platform.sequenceEditorPath }
          : undefined,
      });
      ops.onDidChange((undo) => this.broadcast('op.changed', { repoId, undo }));
      // A long operation got further (a command deciding a bisect went on to another commit):
      // views show how far it is, while what else changes on the way is held back until it is over.
      ops.onDidProgress(() => this.broadcast('repo.changed', { repoId, kinds: ['opState', 'head'] }));
      ops.onDidFetch(({ fetching, remoteAdded }) => {
        // A remote just added: views list it while its branches arrive, not only once they have.
        if (remoteAdded) {
          this.repoData.get(repoId)?.changed();
          this.broadcast('repo.changed', { repoId, kinds: ['config'] });
        }
        this.broadcast('op.fetching', { repoId, fetching: fetching ?? null });
      });
      this.repoOps.set(repoId, ops);
    }
    return ops;
  }

  /**
   * Runs an operation with repository change events held back; views then reload once, for the
   * final state (the watcher would report it a bit later anyway).
   */
  private async operation<T extends { status: string }>(repoId: string, task: () => Promise<T>): Promise<T> {
    const outer = !this.held.has(repoId);
    if (outer) this.held.set(repoId, new Set());
    let result: T | undefined;
    let resume: (() => void) | undefined;
    try {
      // A background fetch of the repository that is running stops, and none starts meanwhile.
      const repo = this.options.registry.get(repoId);
      resume = repo && (await this.backgroundFetch.makeWay(repo));
      result = await task();
      return result;
    } finally {
      resume?.();
      if (outer) {
        const held = this.held.get(repoId)!;
        this.held.delete(repoId);
        const kinds = new Set(held);
        if (result?.status !== 'refused') {
          for (const kind of ['head', 'refs', 'index', 'worktree', 'opState', 'stash'] as const)
            kinds.add(kind);
        }
        this.options.registry.notifyChange(repoId, kinds);
      }
    }
  }

  /**
   * Runs a git command typed in the console: split as a shell would split it (there is none:
   * what needs one is refused, saying why), then run as an operation.
   */
  private async runTyped(repoId: string, command: unknown): Promise<OperationResult> {
    const ops = this.ops(repoId);
    const parsed = parseCommandLine(typeof command === 'string' ? command : '');
    const title = 'Run a git command';
    if (!parsed.ok) return { status: 'refused', title, message: parsed.error, errorKind: 'commandLine' };
    if (parsed.args.length === 0)
      return { status: 'refused', title, message: 'Type a git command to run.', errorKind: 'commandLine' };
    const controller = new AbortController();
    const running = this.typed.get(repoId) ?? new Set();
    this.typed.set(repoId, running.add(controller));
    const run = async () => {
      try {
        return await ops.runTyped(parsed.args, controller.signal);
      } finally {
        running.delete(controller);
        if (running.size === 0 && this.typed.get(repoId) === running) this.typed.delete(repoId);
      }
    };
    // A command that only reads changes nothing for the views to reload, and holds nothing up.
    return isReadOnlyGitCommand(parsed.args) ? run() : this.operation(repoId, run);
  }

  /** Tells views that something changed the repository (the watcher would, a bit later). */
  private changed(repoId: string): void {
    this.options.registry.notifyChange(repoId, ['head', 'refs', 'index', 'worktree', 'opState', 'stash']);
  }

  /**
   * Changes the index once the operations queued before are done with it (both would take
   * index.lock), then tells the views.
   */
  private async indexChange(repoId: string, task: (repo: Repository) => Promise<unknown>): Promise<void> {
    const repo = this.repo(repoId);
    await this.ops(repoId).enqueue(() => task(repo));
    this.options.registry.notifyChange(repoId, ['index', 'worktree']);
  }

  private handlers(endpoint: HostEndpoint): Handlers<HostApi> {
    const { registry, console, platform } = this.options;
    return {
      'app.init': () => {
        const repos = this.reposPayload();
        return {
          git: this.gitInfo(),
          gitError: this.gitError,
          ...repos,
          searching: this.searching,
          settings: platform.getSettings(),
          tabs: repos.activeRepoId ? platform.storageGet(`ui:tabs:${repos.activeRepoId}`) : undefined,
          sharedTab: platform.storageGet('ui:tabs:shared'),
          consoleEntries: console.history(),
        };
      },

      'host.command': ({ command, args }) => platform.runCommand(command, args),
      'settings.set': ({ setting, value }) => {
        const [name, to] = checkLook(setting, value);
        return platform.writeSetting(name, to);
      },
      'repo.select': ({ repoId }) => {
        registry.setActive(repoId);
      },
      'repo.state': async ({ repoId }) => ({ repoId, head: await this.data(repoId).head({ shared: true }) }),
      'console.clear': () => console.clear(),
      'console.run': ({ repoId, command }) => this.runTyped(repoId, command),
      'console.cancel': ({ repoId }) => {
        for (const controller of this.typed.get(repoId) ?? []) controller.abort();
      },
      // The webview's own keys live apart from the host's (the journal must not be writable).
      'storage.get': ({ key }) => platform.storageGet(`ui:${key}`),
      'storage.set': ({ key, value }) => platform.storageSet(`ui:${key}`, value),

      'log.open': async ({ repoId, view, complete }) => {
        const repo = this.repo(repoId);
        const data = this.data(repoId);
        // Metadata requests follow right after the first rows.
        data.warmUp();
        // The history of one path follows it across renames when it is a file: git says which.
        // Lines git follows by itself: there the names only tell the file in each commit.
        const path = followedPath(view) ?? view.lines?.path;
        const [refs, workingTree, kind] = await Promise.all([
          data.refs({ shared: true }),
          this.workingTree(repoId).catch(() => undefined),
          path === undefined ? undefined : pathKind(repo, viewTip(view), path),
        ]);
        const file = kind === 'folder' ? undefined : path;
        // The names remembered for it open the log; git looks for them again meanwhile, when the
        // repository changed since (the log itself never waits for that).
        const starts = viewStarts(view, refs.head, refs.refs);
        const known =
          file !== undefined && view.follow !== false ? data.earlierNames.recall(starts, file) : undefined;
        const tips = complete ? undefined : preloadTips(view, refs);
        const query = revListArgs(view, refs.head, platform.getSettings().logOrder, {
          tips,
          names: known?.names,
          exact: kind === 'file',
          refs: refs.refs,
        });
        const oidBytes = repo.objectFormat === 'sha256' ? 32 : 20;
        let streams = this.logStreams.get(endpoint);
        if (!streams) this.logStreams.set(endpoint, (streams = new Map()));
        // Uncommitted changes appear as a synthetic first row ("all zeros" object ID) whose parent is
        // HEAD, so the working tree shows up in the graph right above the checked-out commit. Before
        // the first commit it has no parent: it is where that commit will be made.
        const head = refs.head.sha;
        const showsChanges = !!workingTree && hasChanges(workingTree) && viewShowsWorkingTree(view);
        if (!query.args && !(showsChanges && !head)) {
          const logId = -Date.now();
          queueMicrotask(() => endpoint.emit('log.end', { logId, rowCount: 0, durationMs: 0 }));
          const none = file === undefined ? undefined : { names: [], pending: false };
          return { logId, oidBytes, refs, workingTree, empty: true, file: none };
        }
        const owned = streams;
        const zeros = '0'.repeat(oidBytes * 2);
        // During a merge the changes become a merge commit: the incoming commits are its parents too.
        const parents = showsChanges && head ? [head, ...(await mergeHeads(repo))] : [];
        const prefix = showsChanges ? `${[zeros, ...parents].join(' ')}\n` : '';
        // The log stays open until git is also done looking for the file's names.
        let running = 1;
        const done = () => {
          if (--running === 0) owned.delete(stream.logId);
        };
        const stream = this.logEngine.open(
          repo,
          // Nothing to list but the changes: rev-list with no starting points prints nothing.
          query.args ?? ['rev-list', '--stdin'],
          {
            onChunk: (chunk) => endpoint.emit('log.chunk', chunk),
            onEnd: (info) => {
              done();
              endpoint.emit('log.end', { logId: stream.logId, ...info });
            },
          },
          prefix,
          query.args ? query.stdin : '',
        );
        const looking = known && !known.fresh ? new AbortController() : undefined;
        if (known && looking) {
          running++;
          const names = (found: readonly string[]) =>
            endpoint.emit('log.names', { logId: stream.logId, names: found });
          void data.earlierNames
            .read(starts, file!, { mayExist: kind === 'file', signal: looking.signal })
            .then(names, () => {
              // Closed with the log: nobody waits. Any other failure leaves the log as it opened.
              if (!looking.signal.aborted) names(known.names);
            })
            .finally(done);
        }
        owned.set(stream.logId, {
          logId: stream.logId,
          cancel: () => {
            stream.cancel();
            looking?.abort();
          },
        });
        return {
          logId: stream.logId,
          oidBytes,
          refs,
          workingTree,
          empty: false,
          partial: !!tips,
          file: file === undefined ? undefined : { names: known?.names ?? [], pending: !!looking },
        };
      },
      'log.close': ({ logId }) => {
        const streams = this.logStreams.get(endpoint);
        streams?.get(logId)?.cancel();
        streams?.delete(logId);
      },
      'log.meta': ({ repoId, shas }) => this.data(repoId).commitMetas(shas),
      'log.stats': ({ repoId, shas, lines }, { signal }) =>
        this.data(repoId).commitStats(checkObjectIds(shas, 500), lines === true, signal),
      'log.signatures': ({ repoId, shas }, { signal }) =>
        verifyCommitSignatures(this.repo(repoId), checkObjectIds(shas, 50), signal),
      'log.search': async ({ repoId, view, query, expression, limit }, { signal }) => {
        const data = this.data(repoId);
        const index = () => this.stats.for(data.repo);
        if (expression !== undefined) {
          if (typeof expression !== 'string' || expression.length > 65536)
            throw new Error('Search expression is too long.');
          const tree = parseExpression(expression, query.regex);
          return searchExpression(data, index, view, tree, query.timeZone, !!query.regex, signal);
        }
        return searchHistory(data, index, view, query, checkCount(limit, 20_000, 2000), signal);
      },
      'log.matches': ({ repoId, shas, query }, { signal }) =>
        this.data(repoId).searchMatches(checkObjectIds(shas, 200), query, signal),
      'log.openRepos': async (params) => {
        let streams = this.logStreams.get(endpoint);
        if (!streams) this.logStreams.set(endpoint, (streams = new Map()));
        const owned = streams;
        const { result, stream } = await openReposLog(
          { repo: (id) => registry.get(id), data: (id) => this.data(id), engine: this.logEngine },
          params,
          {
            onChunk: (chunk) => endpoint.emit('log.chunk', chunk),
            onEnd: (end) => {
              owned.delete(end.logId);
              endpoint.emit('log.end', end);
            },
          },
        );
        if (stream) owned.set(stream.logId, stream);
        return result;
      },
      'repo.refs': ({ repoId }) => this.data(repoId).refs({ shared: true }),
      'branches.recent': ({ repoId }) => recentBranches(this.repo(repoId), 30),
      'repo.workingTree': ({ repoId }) => this.workingTree(repoId),
      'repo.worktreeChanges': ({ repoId }, { signal }) =>
        this.data(repoId).worktreeChanges({ shared: true, signal }),
      'commit.details': ({ repoId, sha, lines }, { signal }) =>
        this.data(repoId).commitDetails(sha, { lines: lines !== false, signal }),
      'commit.containedIn': ({ repoId, sha }, { signal }) =>
        this.data(repoId).refsContaining(checkObjectId(sha), signal),
      'commit.authors': ({ repoId }, { signal }) => readRecentAuthors(this.repo(repoId), signal),
      'tag.details': async ({ repoId, name }, { signal }) => {
        const repo = this.repo(repoId);
        const tag = await readTag(repo, checkRefName(name), signal);
        if (!tag) throw Object.assign(new Error(`There is no tag named ${name}.`), { code: 'badRevision' });
        const remotes = this.remoteTagsOf(repo).describe(name, tag.object);
        return remotes.length > 0 ? { ...tag.details, remotes } : tag.details;
      },
      'signature.verify': ({ repoId, kind, object }, { signal }) =>
        verifySignature(
          this.repo(repoId),
          checkOneOf(kind, SIGNED_KINDS, 'commit'),
          checkObjectId(object),
          signal,
        ),
      'tree.list': ({ repoId, tree }, { signal }) => listTree(this.repo(repoId), checkObjectId(tree), signal),
      'tree.find': ({ repoId, commit, query, limit }, { signal }) =>
        findInTree(
          this.repo(repoId),
          checkObjectId(commit),
          checkText(query, 400),
          checkCount(limit, 5000, TREE_MATCH_LIMIT),
          signal,
        ),
      'reflog.list': ({ repoId, limit, ref }, { signal }) =>
        readReflog(this.repo(repoId), checkCount(limit, 5000), checkReflogRef(ref), signal),
      'reflog.refs': ({ repoId }) => readReflogRefs(this.repo(repoId)),
      'reflog.lost': ({ repoId }, { signal }) => readLostCommits(this.repo(repoId), signal),
      'worktree.list': ({ repoId }) => readWorktrees(this.repo(repoId)),
      'branches.tips': ({ repoId }, { signal }) => this.data(repoId).branchTips(signal),
      'branches.standings': ({ repoId, base }, { signal }) =>
        this.data(repoId).standings.read(checkRev(base), signal),
      'branches.count': ({ repoId, base, tips }, { signal }) =>
        this.data(repoId).standings.count(checkRev(base), checkObjectIds(tips, COUNT_LIMIT), signal),
      'branches.changes': ({ repoId, base, tips, lines }, { signal }) =>
        this.data(repoId).branchChanges.read(
          checkObjectId(base),
          checkObjectIds(tips, COUNT_LIMIT),
          lines === true,
          signal,
        ),
      'repo.remotes': ({ repoId }) => this.data(repoId).remotes({ shared: true }),
      'remote.fetched': async ({ repoId, remote }) => {
        const read = await readFetched(this.repo(repoId), String(remote));
        if (!read) throw new Error(`There is no remote named ${String(remote)}.`);
        return read.fetched;
      },
      'remote.branches': ({ repoId, remote }) => this.data(repoId).askForBranches(String(remote)),
      'repo.lastFetch': ({ repoId }) => this.data(repoId).lastFetch.count,
      'repo.pullSetting': async ({ repoId, branch }) =>
        (await readPullSettings(this.repo(repoId), checkRefName(branch))).configured,
      'repo.codeHosts': ({ repoId }) => readCodeHosts(this.repo(repoId), platform.getSettings().links),
      'submodule.list': ({ repoId }) => readSubmodules(this.repo(repoId)),
      // Only a submodule or worktree of a repository already open: never any folder asked for.
      'repo.openLinked': async ({ repoId, path }) => {
        const folder = await linkedRepositoryFolder(this.repo(repoId), path);
        // Record the explicit open even when built-in Git already discovered it.
        const linked = await platform.openRepository(folder);
        if (!linked || !registry.get(linked.id)) throw new Error(`Lanefold could not open ${folder}.`);
        registry.setActive(linked.id);
        return { repoId: linked.id };
      },
      'patch.text': async ({ repoId, shas }) =>
        (await formatPatches(this.repo(repoId), shas)).toString('utf8'),
      'patch.save': async ({ repoId, shas }) => {
        const repo = this.repo(repoId);
        const [content, name] = await Promise.all([formatPatches(repo, shas), patchFileName(repo, shas)]);
        return (await platform.saveFile(repo, name, content)) ?? null;
      },
      'host.pickFile': async ({ repoId, title }) =>
        (await platform.pickFile(this.repo(repoId), title)) ?? null,
      'host.openExternal': ({ url }) => platform.openExternal(checkWebUrl(url)),
      'stash.list': ({ repoId }) => this.data(repoId).stashList(),
      'stash.details': ({ repoId, sha, lines }, { signal }) =>
        this.data(repoId).stashDetails(sha, { lines: lines !== false, signal }),
      'diff.files': ({ repoId, base, target, lines }, { signal }) =>
        this.data(repoId).diffFiles(base === undefined ? undefined : checkRev(base), checkRev(target), {
          lines: lines !== false,
          signal,
        }),
      'diff.excerpt': ({ repoId, base, target, path, oldPath, ignoreTrimWhitespace }, { signal }) =>
        this.data(repoId).shortDiff(
          base === undefined ? undefined : checkRev(base),
          {
            target: checkRev(target),
            paths:
              oldPath === undefined ? [checkFilePath(path)] : [checkFilePath(oldPath), checkFilePath(path)],
            ignoreTrimWhitespace: ignoreTrimWhitespace === true,
          },
          signal,
        ),
      'compare.summary': ({ repoId, a, b, mode, lines }, { signal }) =>
        this.data(repoId).compare(checkRev(a), checkRev(b), checkOneOf(mode, COMPARE_MODES, 'three-dot'), {
          lines: lines !== false,
          signal,
        }),
      'compare.commits': ({ repoId, exclude, include, limit }, { signal }) =>
        this.data(repoId).commitsBetween(
          checkRev(exclude),
          checkRev(include),
          checkCount(limit, 5000, 500),
          signal,
        ),
      'compare.rewrite': ({ repoId, a, b, onto }, { signal }) =>
        compareRewrite(this.data(repoId), checkRev(a), checkRev(b), {
          target: checkRewriteTarget(onto),
          edits: this.ops(repoId).edits,
          signal,
        }),
      'compare.rewritePair': ({ repoId, old, new: now }, { signal }) =>
        rewritePairDetails(this.repo(repoId), checkObjectId(old), checkObjectId(now), signal),
      'diff.open': ({ repoId, title, left, right }) =>
        platform.openDiff({ repo: this.repo(repoId), title, left, right }),
      'diff.openAll': ({ repoId, title, files, base, target }) =>
        platform.openMultiDiff({ repo: this.repo(repoId), title, files, base, target }),

      'op.plan': ({ repoId, operation }) => this.ops(repoId).plan(operation),
      'op.checkoutReview': ({ repoId, entryId }) => this.ops(repoId).checkoutReview(entryId),
      'op.applyCheckoutReview': ({ repoId, entryId, state, choices }) =>
        this.operation(repoId, () => this.ops(repoId).applyCheckoutReview(entryId, state, choices)),
      'op.execute': ({ repoId, planId }) => this.operation(repoId, () => this.ops(repoId).execute(planId)),
      'op.undo': ({ repoId, entryId }) => this.operation(repoId, () => this.ops(repoId).undo(entryId)),
      'op.redo': ({ repoId }) => this.operation(repoId, () => this.ops(repoId).redo()),
      'op.undoInfo': ({ repoId }) => this.ops(repoId).undoInfo,

      'op.fetching': ({ repoId }) => this.ops(repoId).fetching ?? null,
      'repo.opState': ({ repoId }) => this.ops(repoId).opState(),
      'bisect.stop': ({ repoId }) => ({ stopped: this.ops(repoId).stopBisectRun() }),
      'rewrite.range': ({ repoId, base, onto, start }) =>
        this.ops(repoId).rewriteRange(
          base,
          onto === undefined ? undefined : checkRev(onto),
          start?.kind === 'after' ? { kind: 'after', rev: checkRev(start.rev) } : start,
        ),
      'rebase.targets': async ({ repoId }) => {
        const targets = await this.rebaseTargets(repoId);
        return {
          suggested: targets.suggested.map(({ choice, reason }) => ({
            name: branchRevision(choice),
            reason,
          })),
          recent: targets.recent.map(branchRevision),
          branches: targets.branches.map(branchRevision),
          remotes: targets.remotes.map(branchRevision),
        };
      },
      'rewrite.simulate': ({ repoId, base, onto, entries, prefer }, { signal }) =>
        this.ops(repoId).simulate(
          base,
          entries,
          signal,
          onto === undefined ? undefined : checkRev(onto),
          prefer === 'target' || prefer === 'branch' ? prefer : undefined,
        ),
      'conflict.take': async ({ repoId, paths, side, edited }) => {
        const result = await this.ops(repoId).takeSide(
          checkFilePaths(paths),
          side,
          edited === 'ask' || edited === 'leave' ? edited : undefined,
        );
        this.changed(repoId);
        return result;
      },
      'conflict.mergeEditor': async ({ repoId, path, current, incoming }) => {
        const repo = this.repo(repoId);
        if ((await readSubmoduleConflicts(repo, [path])).length > 0)
          throw new Error(
            `${path} is a submodule: it has no text to merge. Record one side's commit for it.`,
          );
        const label = (side: unknown) => {
          const { title, detail } = (side ?? {}) as { title?: unknown; detail?: unknown };
          if (typeof title !== 'string' || (detail !== undefined && typeof detail !== 'string'))
            throw new Error('A side of the merge needs a title.');
          return { title: title.slice(0, 200), detail: detail?.slice(0, 500) };
        };
        const stages = await conflictStages(repo, path);
        // Both sides changed the file: compare them. Otherwise (one side deleted it) the file
        // itself shows what is left.
        if (
          stages.has(2) &&
          stages.has(3) &&
          (await platform.openMergeEditor({
            repo,
            path,
            current: label(current),
            incoming: label(incoming),
            hasBase: stages.has(1),
          }))
        )
          return { opened: 'mergeEditor' as const };
        await platform.openFile(repo, path);
        return { opened: 'file' as const };
      },
      'conflict.reopen': async ({ repoId, paths }) => {
        const result = await this.ops(repoId).reopenConflicts(checkFilePaths(paths));
        this.changed(repoId);
        return result;
      },
      'conflict.done': async ({ repoId }) => {
        await this.ops(repoId).forgetConflicts();
        this.changed(repoId);
      },
      'conflict.recordSubmodule': async ({ repoId, path, side }) => {
        const result = await this.ops(repoId).recordSubmoduleConflict(path, side);
        this.changed(repoId);
        return result;
      },
      'conflict.markResolved': async ({ repoId, paths, anyway }) => {
        if (checkFilePaths(paths).length === 0) return { left: [] };
        const repo = this.repo(repoId);
        const left = await this.ops(repoId).enqueue(async () => {
          const marked = anyway === true ? [] : await conflictsLeft(repo, paths);
          if (marked.length === 0)
            await repo.git(['add', ...filePaths(...paths)], { label: 'Mark resolved' });
          return marked;
        });
        if (left.length === 0) this.changed(repoId);
        return { left };
      },
      'index.stage': async ({ repoId, paths }) => {
        if (checkFilePaths(paths).length === 0) return;
        // -A: deleted files are staged as deletions, new files as additions.
        await this.indexChange(repoId, (repo) =>
          repo.git(['add', '-A', ...filePaths(...paths)], { label: 'Stage' }),
        );
      },
      'index.unstage': async ({ repoId, paths }) => {
        if (checkFilePaths(paths).length === 0) return;
        await this.indexChange(repoId, async (repo) => {
          const head = await repo.head();
          // A file staged and then edited again loses its staged version: keep a snapshot of it.
          const changes = await this.data(repoId).worktreeChanges();
          const edited = new Set(changes.unstaged.map((file) => file.path));
          if (changes.staged.some((file) => paths.includes(file.path) && edited.has(file.path)))
            await takeSnapshot(repo, 'unstage');
          // Without a first commit there is nothing to restore from: just drop them from the index.
          await repo.git(
            head.unborn
              ? ['rm', '--cached', '-r', '-q', ...filePaths(...paths)]
              : ['restore', '--staged', ...filePaths(...paths)],
            { label: 'Unstage' },
          );
        });
      },
      'ignore.add': async ({ repoId, path, what, scope }) => {
        const where = checkOneOf(scope, IGNORE_SCOPES, 'shared');
        const kind = checkOneOf(what, IGNORE_WHATS, 'file');
        const pattern = ignorePattern(checkFilePath(path), kind);
        if (pattern === undefined)
          throw new Error(
            kind === 'file'
              ? `No ignore rule can hold the name of ${path}.`
              : `${path} has no ${kind} to ignore.`,
          );
        const repo = this.repo(repoId);
        // After the operations queued before it: one of them may write the same file.
        const added = await this.ops(repoId).enqueue(() => addIgnorePatterns(repo, where, [pattern]));
        if (added.length > 0) registry.notifyChange(repoId, ['index', 'worktree']);
        return { pattern, file: ignoreFile(repo, where).name, added: added.length > 0 };
      },
      'diff.hunks': async ({ repoId, path, area }, { signal }) =>
        toFileHunks(
          await readFileDiff(
            this.repo(repoId),
            checkFilePath(path),
            checkArea(area, ['unstaged', 'staged', 'untracked']),
            { signal },
          ),
        ),
      // Patches are built here, from the backend's own diff: the webview names lines only.
      'index.stageLines': ({ repoId, path, area, fingerprint, selection }) => {
        const request = lineRequest(path, checkArea(area, ['unstaged', 'untracked']), fingerprint, selection);
        return this.indexChange(repoId, async (repo) =>
          applyToIndex(repo, await linePatchFor(repo, request, false), false, 'Stage lines'),
        );
      },
      'index.unstageLines': ({ repoId, path, area, fingerprint, selection }) => {
        const request = lineRequest(path, checkArea(area, ['staged']), fingerprint, selection);
        return this.indexChange(repoId, async (repo) => {
          const patch = await linePatchFor(repo, request, true);
          // Lines staged and then edited again lose their staged version: keep a snapshot (as Unstage does).
          if (await differsOnDisk(repo, request.path)) await takeSnapshot(repo, 'unstage');
          await applyToIndex(repo, patch, true, 'Unstage lines');
        });
      },
      'file.open': async ({ repoId, path, rev }) => {
        const repo = this.repo(repoId);
        if (rev === undefined) await assertWorkingTreeFile(repo, checkFilePath(path));
        await platform.openFile(repo, path, rev);
      },
      'stats.get': (params, { signal }) =>
        this.stats.for(this.repo(params?.repoId)).get(checkStatsQuery(params), signal),
      'stats.countLines': ({ repoId, scope, lines, refresh }, { signal }) =>
        this.stats
          .for(this.repo(repoId))
          .countLines(checkStatsScope(scope), signal, refresh === true, checkLineCounting(lines)),
      'stats.languages': ({ repoId }, { signal }) => this.stats.for(this.repo(repoId)).languages(signal),
      'draft.get': ({ repoId }) => {
        const kept = platform.storageGet(`draft:${repoId}`);
        return typeof kept === 'string' ? kept : '';
      },
      'draft.set': ({ repoId, message }) => {
        // Of an open repository only.
        this.repo(repoId);
        const draft = checkText(message, MAX_DRAFT);
        // The storage is not waited for: the view takes what it hears after the answer as newer than
        // its own message, so another view's must not be handled in between.
        void platform.storageSet(`draft:${repoId}`, draft || undefined).catch(() => undefined);
        for (const other of this.endpoints)
          if (other !== endpoint) other.emit('draft.changed', { repoId, message: draft });
      },
    };
  }

  dispose(): void {
    for (const endpoint of [...this.endpoints]) this.disconnect(endpoint);
    this.logEngine.dispose();
    for (const data of this.repoData.values()) data.dispose();
    this.repoData.clear();
    for (const tags of this.remoteTags.values()) tags.dispose();
    this.remoteTags.clear();
    for (const last of this.lastFetches.values()) last.dispose();
    this.lastFetches.clear();
    for (const running of this.typed.values()) for (const controller of running) controller.abort();
    this.typed.clear();
    for (const ops of this.repoOps.values()) ops.dispose();
    this.repoOps.clear();
    this.stats.dispose();
    this.ready.clear();
    this.onDidConnectEmitter.dispose();
    this.store.dispose();
  }
}
