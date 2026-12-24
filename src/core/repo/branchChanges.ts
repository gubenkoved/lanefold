/*
 * How much branches change: the files and lines that differ between a branch's latest commit and
 * the commit where it left the branch it is compared with (what `git diff base...branch` shows).
 * Each branch takes git a read of its own, so it is asked for a few at a time, and remembered by
 * the two commits: when the base moves on, a branch that left it earlier is not counted again.
 */

import type { CommitStats } from '../../shared/models';
import { isObjectId } from '../../shared/oid';
import { revisions } from '../git/args';
import { COMMIT_STATS_FLAGS, COMMIT_STATS_LINES_FLAG, parseCommitStats } from '../parsers/commitStats';
import type { Repository } from './repository';

/** Processes looking for where a branch left, at a time. */
const PARALLEL = 4;
/** Branches remembered; the oldest go first. */
const KEPT = 20_000;

export class BranchChangesReader {
  /** Where a branch left, by the commit compared with and the branch's own. */
  private readonly forks = new Map<string, string>();
  /** What changed, by the commit a branch left at and its own. */
  private readonly known = new Map<string, CommitStats>();

  constructor(private readonly repo: Repository) {}

  /**
   * How much each of `tips` changes since it left `base` (both commits), with `lines` their lines
   * too, which takes git many times longer. One that has no commit in common with `base` is left out.
   */
  async read(
    base: string,
    tips: readonly string[],
    lines: boolean,
    signal?: AbortSignal,
  ): Promise<CommitStats[]> {
    const forks = await this.forksOf(base, tips, signal);
    const found = (tip: string) => {
      const stats = this.known.get(`${forks.get(tip)} ${tip}`);
      return stats && (!lines || stats.lines) ? stats : undefined;
    };
    const missing = [...forks].filter(([tip]) => !found(tip));
    if (missing.length > 0) {
      const { stdout } = await this.repo.git(
        ['diff-tree', ...COMMIT_STATS_FLAGS, ...(lines ? [COMMIT_STATS_LINES_FLAG] : [])],
        {
          // "commit parent": compared with that commit as if it were its parent.
          stdin: missing.map(([tip, fork]) => `${tip} ${fork}\n`).join(''),
          readOnly: true,
          background: true,
          label: lines ? 'Lines changed by branches' : 'Files changed by branches',
          signal,
        },
      );
      for (const stats of parseCommitStats(stdout, lines))
        remember(this.known, `${forks.get(stats.sha)} ${stats.sha}`, stats);
    }
    return tips.flatMap((tip) => found(tip) ?? []);
  }

  /** The commit where each branch left `base`, for those that have one. */
  private async forksOf(
    base: string,
    tips: readonly string[],
    signal?: AbortSignal,
  ): Promise<ReadonlyMap<string, string>> {
    const forks = new Map<string, string>();
    const left = [...new Set(tips)];
    const next = async (): Promise<void> => {
      for (let tip = left.pop(); tip !== undefined; tip = left.pop()) {
        const key = `${base} ${tip}`;
        let fork = this.forks.get(key);
        if (fork === undefined) {
          const { stdout, exitCode } = await this.repo.git(['merge-base', ...revisions(base, tip)], {
            readOnly: true,
            background: true,
            label: 'Where a branch left',
            // 1: they have no commit in common.
            okExitCodes: [0, 1],
            signal,
          });
          fork = stdout.trim();
          // Not remembered for one that has none: a shallow clone may get the rest of its history.
          if (exitCode !== 0 || !isObjectId(fork)) continue;
          remember(this.forks, key, fork);
        }
        forks.set(tip, fork);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, next));
    return forks;
  }

  dispose(): void {
    this.forks.clear();
    this.known.clear();
  }
}

function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > KEPT) cache.delete(cache.keys().next().value as string);
}
