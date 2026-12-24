/**
 * What branches change since they left the one they are compared with, for the Files and Lines
 * columns: read from git only while one of the two shows, for the branches on screen, the files
 * before the lines (see graph/commitStats.ts, which loads a graph's in the same way).
 */

import type { CommitStats } from '../../../shared/models';
import type { HostRpc } from '../../bridge/host';
import { CommitStatsLoader, type StatsLimits, type StatsWant } from '../../graph/commitStats';

/**
 * Git reads each branch by itself, and one with many changes for seconds: a few are asked for at a
 * time, and the lines of each apart, so that none of them waits for another's.
 */
const LIMITS: StatsLimits = { files: 8, lines: 1, parallel: 3 };

/** Why there are no counts: no commit in common with the other branch, or git failed. */
export type Uncounted = 'apart' | 'failed';

export class BranchChanges {
  private found = new Map<string, CommitStats>();
  /** What was found before the branch they are compared with moved on: shown until it is read again. */
  private before: ReadonlyMap<string, CommitStats> = new Map();
  private readonly missing = new Map<string, Uncounted>();
  private base: string | undefined;
  private loader: CommitStatsLoader | undefined;
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(
    private readonly rpc: HostRpc,
    private readonly repoId: string,
  ) {}

  /** What a branch changes, by its latest commit; undefined while it is not known. */
  of(tip: string): CommitStats | undefined {
    return this.found.get(tip) ?? this.before.get(tip);
  }

  uncounted(tip: string): Uncounted | undefined {
    return this.missing.get(tip);
  }

  /**
   * The branches wanted now, since they left `base` (a commit): `tips` nearest first, the lines
   * being read for the first `near` only.
   */
  want(base: string, tips: readonly string[], near: number, tier: StatsWant): void {
    if (base !== this.base) {
      this.stop();
      this.before = new Map([...this.before, ...this.found]);
      this.found = new Map();
      this.missing.clear();
      this.base = base;
    }
    if (tier === 'none' && !this.loader) return;
    this.loader ??= new CommitStatsLoader(
      this.found,
      (list, lines, signal) => this.read(base, list, lines, signal),
      this.changed,
      LIMITS,
    );
    this.loader.want(tips, near, tier);
  }

  private async read(
    base: string,
    tips: readonly string[],
    lines: boolean,
    signal: AbortSignal,
  ): Promise<readonly CommitStats[]> {
    const params = { repoId: this.repoId, base, tips, lines };
    const without = (why: Uncounted, some: readonly string[]) => {
      if (signal.aborted || base !== this.base) return;
      for (const tip of some) this.missing.set(tip, why);
      this.changed();
    };
    try {
      const found = await this.rpc.call('branches.changes', params, { signal });
      const counted = new Set(found.map(({ sha }) => sha));
      for (const tip of counted) this.missing.delete(tip);
      const others = tips.filter((tip) => !counted.has(tip));
      if (others.length > 0) without('apart', others);
      return found;
    } catch (error) {
      without('failed', tips);
      throw error;
    }
  }

  private readonly changed = (): void => {
    this.version++;
    for (const listener of this.listeners) listener();
  };

  /** Stops what is being read; what was found stays. */
  stop(): void {
    this.loader?.dispose();
    this.loader = undefined;
  }

  // For useSyncExternalStore.
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): number => this.version;
}
