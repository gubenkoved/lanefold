/**
 * What commits changed (files, lines), for the graph's Files and Lines columns: read from git
 * only while one of those columns shows, for the commits on screen and a few around them, and
 * remembered per repository (commits are immutable).
 *
 * Counting files compares trees and is quick; counting lines reads the files' contents and takes
 * many times longer. So the two are asked for apart: files first, in large batches, then lines
 * (if their column shows) in small ones sized by the files just counted, so that one huge commit
 * is read by itself and does not hold the rows around it back.
 */

import type { CommitStats } from '../../shared/models';

/** Which counts the graph shows: none, files, or files and lines. */
export type StatsWant = 'none' | 'files' | 'lines';

/** Reads commits' counts (with their lines or not); commits it leaves out are not asked for again. */
export type FetchStats = (
  shas: readonly string[],
  lines: boolean,
  signal: AbortSignal,
) => Promise<readonly CommitStats[]>;

const CACHE_LIMIT = 100_000;
const caches = new Map<string, Map<string, CommitStats>>();

/** Counts read so far, per cache key (a repository). */
export function statsCache(key: string): Map<string, CommitStats> {
  let cache = caches.get(key);
  if (!cache) caches.set(key, (cache = new Map()));
  return cache;
}

/** Keeps what was read with lines when the same commit arrives without them. */
function remember(cache: Map<string, CommitStats>, stats: CommitStats): void {
  if (!stats.lines && cache.get(stats.sha)?.lines) return;
  cache.set(stats.sha, stats);
}

/** Drops the oldest tenth once the cache is full (insertion order approximates age). */
function trim(cache: Map<string, CommitStats>): void {
  if (cache.size <= CACHE_LIMIT) return;
  let excess = cache.size - CACHE_LIMIT * 0.9;
  for (const key of cache.keys()) {
    if (excess-- <= 0) break;
    cache.delete(key);
  }
}

/** Commits per request for files. */
export const FILES_BATCH = 120;
/** Commits per request for lines, at most. */
export const LINES_BATCH = 40;
/** A request for lines takes commits until they changed this many files (one commit at least). */
export const LINES_BATCH_FILES = 1500;
/** The graph must show the same rows for this long before git is asked (scrolling asks nothing). */
export const SETTLE_MS = 70;

/** How much is asked for at a time. */
export interface StatsLimits {
  /** Commits per request for files, and for lines at most. */
  readonly files: number;
  readonly lines: number;
  /** Requests of each kind at a time. */
  readonly parallel: number;
}

const GRAPH_LIMITS: StatsLimits = { files: FILES_BATCH, lines: LINES_BATCH, parallel: 1 };

interface Request {
  readonly shas: readonly string[];
  readonly controller: AbortController;
}

/** The commits being read (those of a request that was stopped are not). */
const askedIn = (requests: ReadonlySet<Request>) =>
  new Set([...requests].flatMap(({ shas, controller }) => (controller.signal.aborted ? [] : shas)));

/** Loads the counts of the commits a graph shows; see the file's comment. */
export class CommitStatsLoader {
  /** The commits wanted, nearest first; lines are read for the first `near` of them. */
  private wanted: readonly string[] = [];
  private near = 0;
  private tier: StatsWant = 'none';
  /** The requests in flight for files, and those for lines. */
  private readonly files = new Set<Request>();
  private readonly lines = new Set<Request>();
  /** Commits a read left out or failed on: not asked for again until the graph shows other rows. */
  private readonly failed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    private readonly cache: Map<string, CommitStats>,
    private readonly fetch: FetchStats,
    /** New counts arrived. */
    private readonly onChange: () => void,
    private readonly limits: StatsLimits = GRAPH_LIMITS,
  ) {}

  /**
   * The commits the graph shows now and wants `tier` of: `shas` nearest first (those on screen,
   * then those around), lines being read for the first `near` only.
   */
  want(shas: readonly string[], near: number, tier: StatsWant): void {
    if (this.disposed) return;
    this.wanted = tier === 'none' ? [] : shas;
    this.near = near;
    this.tier = tier;
    this.failed.clear();
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (tier === 'none') {
      // The columns went: nothing more is read for them.
      this.pump();
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pump();
    }, SETTLE_MS);
  }

  /** Stops what no longer serves a wanted commit, and starts the next request of each kind. */
  private pump(): void {
    if (this.disposed) return;
    const wanted = new Set(this.wanted);
    const serves = (request: Request) => request.shas.some((sha) => wanted.has(sha));
    for (const request of this.files) if (!serves(request)) request.controller.abort();
    for (const request of this.lines)
      if (this.tier !== 'lines' || !serves(request)) request.controller.abort();
    if (this.tier === 'none') return;
    while (this.files.size < this.limits.parallel) {
      const asked = askedIn(this.files);
      const batch: string[] = [];
      for (const sha of this.wanted) {
        if (this.cache.has(sha) || this.failed.has(sha) || asked.has(sha)) continue;
        batch.push(sha);
        if (batch.length >= this.limits.files) break;
      }
      if (batch.length === 0) break;
      this.start(batch, false);
    }
    while (this.tier === 'lines' && this.lines.size < this.limits.parallel) {
      const asked = askedIn(this.lines);
      const batch: string[] = [];
      let weight = 0;
      for (let i = 0; i < Math.min(this.near, this.wanted.length); i++) {
        const sha = this.wanted[i]!;
        const stats = this.cache.get(sha);
        // Its files are counted first: they say how much there is to read.
        if (!stats || stats.lines || this.failed.has(sha) || asked.has(sha)) continue;
        const files = stats.added + stats.modified + stats.removed;
        if (batch.length > 0 && weight + files > LINES_BATCH_FILES) break;
        batch.push(sha);
        weight += files;
        if (batch.length >= this.limits.lines) break;
      }
      if (batch.length === 0) break;
      this.start(batch, true);
    }
  }

  private start(shas: readonly string[], lines: boolean): void {
    const request: Request = { shas, controller: new AbortController() };
    const running = lines ? this.lines : this.files;
    running.add(request);
    const done = (found: readonly CommitStats[] | undefined) => {
      running.delete(request);
      if (this.disposed) return;
      if (found) {
        for (const stats of found) remember(this.cache, stats);
        trim(this.cache);
      }
      // Stopped: its commits are asked for again when they are wanted. Otherwise what did not
      // come is not asked for again.
      if (!request.controller.signal.aborted) {
        for (const sha of shas) {
          const stats = this.cache.get(sha);
          if (!stats || (lines && !stats.lines)) this.failed.add(sha);
        }
      }
      if (found && found.length > 0) this.onChange();
      this.pump();
    };
    this.fetch(shas, lines, request.controller.signal).then(done, () => done(undefined));
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    for (const request of [...this.files, ...this.lines]) request.controller.abort();
  }
}
