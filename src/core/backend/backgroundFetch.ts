/*
 * Fetching in the background: the remotes of each open repository, once its last fetch is older
 * than the interval asked for. Quietly: nobody is asked for anything, nothing is said when it
 * fails, and it makes way for whatever else goes on in the repository.
 */

import { stat } from 'node:fs/promises';
import { NO_PROMPT_CONFIG, NO_PROMPT_ENV, remoteNames } from '../git/queries';
import { readTips } from '../repo/lastFetch';
import type { Repository } from '../repo/repository';
import type { Disposable } from '../util/emitter';

/**
 * Fetches every remote of a repository without asking anyone for anything (see
 * {@link NO_PROMPT_ENV}; `core.askPass` is set to nothing too, for where an environment variable
 * cannot be empty). Each fetch shows in the Git Console as a background command.
 *
 * Remote branches only, no tags (`--no-tags`): branches and tags of the repository's own are
 * what plans are checked against and what Undo restores, so a tag arriving unasked would make a
 * plan stale and an Undo refuse. Tags come with the next fetch that is asked for.
 *
 * One remote after another, not `--all`: the git process that `signal` stops is then the one
 * that would move the remote branches, not a parent that leaves it running. Throws what the
 * first remote that failed said, once the others were fetched.
 */
export async function fetchQuietly(repo: Repository, signal?: AbortSignal): Promise<void> {
  let failure: unknown;
  for (const remote of await remoteNames(repo)) {
    if (signal?.aborted) break;
    // A name set by hand that git would read as an option: not fetched.
    if (remote.startsWith('-')) continue;
    try {
      await repo.git([...NO_PROMPT_CONFIG, 'fetch', '--no-tags', remote], {
        env: NO_PROMPT_ENV,
        signal,
        background: true,
        label: 'Background fetch',
      });
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}

/** How often a repository is looked at, per interval: it is fetched at most a tenth late. */
const CHECKS_PER_INTERVAL = 10;
const MAX_CHECK_MS = 30_000;
const MIN_CHECK_MS = 100;

export interface BackgroundFetchOptions {
  /** The open repositories. */
  readonly repositories: () => readonly Repository[];
  /**
   * Whether nothing goes on in a repository that a fetch would get in the way of: no operation
   * in progress, none being reviewed.
   */
  readonly quiet: (repo: Repository) => boolean | Promise<boolean>;
  /**
   * A repository was fetched (all its remotes, or some: the others failed), and not stopped.
   * `before`: where its branches and tags were (undefined: they could not be read).
   */
  readonly fetched?: (repo: Repository, before: ReadonlyMap<string, string> | undefined) => void;
  /** The time, in milliseconds (tests move it). */
  readonly now?: () => number;
}

/**
 * Keeps the open repositories fetched: every so often it looks at each, and fetches those whose
 * last fetch (by Lanefold or anything else: git leaves its time on FETCH_HEAD) is older than the
 * interval. One at a time, so fetches never pile up; a repository where something goes on is
 * looked at again shortly, and one whose fetch failed an interval later.
 */
export class BackgroundFetch implements Disposable {
  private intervalMs = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private round: Promise<void> | undefined;
  /** When each repository was last tried, by its shared git dir (worktrees share their remotes). */
  private readonly tried = new Map<string, number>();
  /** The fetch that is running, for an operation to stop. */
  private running: { key: string; controller: AbortController; done: Promise<unknown> } | undefined;
  /** The repositories operations are running in, with how many: none is fetched meanwhile. */
  private readonly busy = new Map<string, number>();
  /** The repositories whose fetch was stopped for an operation: due again once that is over. */
  private readonly stopped = new Set<string>();
  private disposed = false;

  constructor(private readonly options: BackgroundFetchOptions) {}

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  /** Fetches what was last fetched more than `intervalMs` ago, from now on; 0 (or less) stops. */
  start(intervalMs: number): void {
    const interval = intervalMs > 0 ? intervalMs : 0;
    if (interval === this.intervalMs) return;
    this.intervalMs = interval;
    clearInterval(this.timer);
    this.timer = undefined;
    if (interval === 0 || this.disposed) return;
    const period = Math.min(MAX_CHECK_MS, Math.max(MIN_CHECK_MS, interval / CHECKS_PER_INTERVAL));
    // A round that fails (a repository closed under it, say) is over: the next one starts anew.
    this.timer = setInterval(() => void this.check().catch(() => undefined), period);
    // Nothing waits for it: the process may end while it is set.
    this.timer.unref?.();
  }

  /**
   * Looks at every repository now and fetches those that are due, one after another. While a
   * round is going on, another is not started: this is the one that returns.
   */
  check(): Promise<void> {
    this.round ??= this.fetchDue().finally(() => {
      this.round = undefined;
    });
    return this.round;
  }

  /** FETCH_HEAD may change several times before all remotes have finished. */
  isFetching(repo: Repository): boolean {
    return this.running?.key === repo.commonDir;
  }

  private async fetchDue(): Promise<void> {
    const repos = this.options.repositories();
    const seen = new Set<string>();
    for (const repo of repos) {
      if (this.disposed || this.intervalMs === 0) return;
      const key = repo.commonDir;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!(await this.due(repo))) continue;
      const before = await readTips(repo).catch(() => undefined);
      // Something goes on there, or in another working tree of it: looked at again shortly.
      const quiet = await Promise.all(
        repos.filter((other) => other.commonDir === key).map((other) => this.options.quiet(other)),
      ).catch(() => [false]);
      // (An operation may have started while that was looked into.)
      if (!quiet.every(Boolean) || this.busy.has(key) || this.disposed) continue;
      this.tried.set(key, this.now());
      this.stopped.delete(key);
      const controller = new AbortController();
      // Failing is not worth a word: without the network, or the credentials, it is tried again
      // an interval later. The Git Console shows why.
      const done = fetchQuietly(repo, controller.signal).catch(() => undefined);
      this.running = { key, controller, done };
      await done;
      this.running = undefined;
      // Stopped for an operation: due again once that is over, whatever git left of its try.
      if (controller.signal.aborted && !this.disposed) this.stopped.add(key);
      else if (!this.disposed) this.options.fetched?.(repo, before);
    }
  }

  /** Whether the last fetch of a repository, and the last try, are an interval ago or more. */
  private async due(repo: Repository): Promise<boolean> {
    if (this.stopped.has(repo.commonDir)) return true;
    const fetched = await stat(repo.gitPath('FETCH_HEAD')).then(
      (file) => file.mtimeMs,
      () => 0,
    );
    return this.now() - Math.max(fetched, this.tried.get(repo.commonDir) ?? 0) >= this.intervalMs;
  }

  /**
   * Makes way for an operation in a repository: its background fetch, if one is running, is
   * stopped (this resolves once it is gone), and none starts there until the function this
   * resolves to is called.
   */
  async makeWay(repo: Repository): Promise<() => void> {
    const key = repo.commonDir;
    this.busy.set(key, (this.busy.get(key) ?? 0) + 1);
    const running = this.running;
    if (running?.key === key) {
      running.controller.abort();
      await running.done;
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const others = (this.busy.get(key) ?? 1) - 1;
      if (others > 0) this.busy.set(key, others);
      else this.busy.delete(key);
    };
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    this.running?.controller.abort();
  }
}
