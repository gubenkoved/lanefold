/*
 * How branches stand against another one: the commits each has of its own, and those it lacks.
 * Git counts for all of them in one walk (from 2.41), in seconds where there are thousands of
 * branches, so what it counted is remembered: a commit's distance to another never changes.
 */

import type { BranchStanding, BranchStandings } from '../../shared/branches';
import { isObjectId } from '../../shared/oid';
import { revisions } from '../git/args';
import type { Repository } from './repository';

/** The branches others are compared with that are remembered: the main one, and one chosen since. */
const BASES_KEPT = 3;
/** Up to this many branches git is told which ones to count for; more, and it counts for all. */
const NAMED_MAX = 300;
/** Processes counting at a time, where each counts for one branch. */
const PARALLEL = 4;

const BRANCHES = ['refs/heads', 'refs/remotes'];

export class BranchStandingsReader {
  /** By the commit compared with: the counts by a branch's commit. */
  private readonly known = new Map<string, Map<string, BranchStanding>>();

  constructor(private readonly repo: Repository) {}

  /** How every local and remote branch stands against `rev`. */
  async read(rev: string, signal?: AbortSignal): Promise<BranchStandings> {
    const base = await this.commit(rev, signal);
    const counts = this.countsFor(base);
    const options = { readOnly: true, background: true, signal } as const;
    if (!this.repo.runner.features.forEachRefAheadBehind) {
      const { stdout } = await this.repo.git(
        ['for-each-ref', `--merged=${base}`, '--format=%(objectname)', ...BRANCHES],
        { ...options, label: 'Merged branches' },
      );
      return {
        base,
        counts: Object.fromEntries(counts),
        merged: [...new Set(stdout.split('\n').filter(isObjectId))],
      };
    }
    const listed = await this.repo.git(['for-each-ref', '--format=%(objectname) %(refname)', ...BRANCHES], {
      ...options,
      label: 'Read branches',
    });
    // One branch of each commit stands for the others at it.
    const tips = new Map<string, string>();
    for (const line of listed.stdout.split('\n')) {
      const space = line.indexOf(' ');
      if (space > 0) tips.set(line.slice(0, space), line.slice(space + 1));
    }
    const missing = [...tips].filter(([tip]) => !counts.has(tip)).map(([, name]) => name);
    if (missing.length > 0) {
      const named = missing.length <= NAMED_MAX;
      const { stdout } = await this.repo.git(
        [
          'for-each-ref',
          `--format=%(objectname) %(ahead-behind:${base})`,
          ...(named ? ['--stdin'] : BRANCHES),
        ],
        {
          ...options,
          ...(named ? { stdin: missing.map((name) => `${name}\n`).join('') } : {}),
          label: 'Compare branches',
        },
      );
      for (const line of stdout.split('\n')) {
        const [tip, own, behind] = line.split(' ');
        if (tip && behind) counts.set(tip, [Number(own), Number(behind)]);
      }
    }
    // Branches move and go: only what is at a branch now is kept.
    for (const tip of counts.keys()) if (!tips.has(tip)) counts.delete(tip);
    return { base, counts: Object.fromEntries(counts) };
  }

  /** The same for a few commits, one at a time: for git that cannot count for all at once. */
  async count(
    rev: string,
    tips: readonly string[],
    signal?: AbortSignal,
  ): Promise<Record<string, BranchStanding>> {
    const base = await this.commit(rev, signal);
    const counts = this.countsFor(base);
    const missing = [...new Set(tips)].filter((tip) => !counts.has(tip));
    const next = async (): Promise<void> => {
      for (let tip = missing.pop(); tip !== undefined; tip = missing.pop()) {
        const { stdout } = await this.repo.git(
          ['rev-list', '--left-right', '--count', ...revisions(`${tip}...${base}`)],
          { readOnly: true, background: true, label: 'Compare branches', signal },
        );
        const [own, behind] = stdout.trim().split(/\s+/).map(Number);
        counts.set(tip, [own ?? 0, behind ?? 0]);
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, next));
    return Object.fromEntries(
      tips.flatMap((tip) => {
        const standing = counts.get(tip);
        return standing ? [[tip, standing] as const] : [];
      }),
    );
  }

  private async commit(rev: string, signal?: AbortSignal): Promise<string> {
    const { stdout, exitCode } = await this.repo.git(
      ['rev-parse', '--verify', '--quiet', ...revisions(`${rev}^{commit}`)],
      { readOnly: true, background: true, label: 'Read a revision', okExitCodes: [0, 1, 128], signal },
    );
    const sha = stdout.trim().split('\n').at(-1) ?? '';
    if (exitCode !== 0 || !isObjectId(sha))
      throw Object.assign(new Error(`There is no commit named ${rev}.`), { code: 'badRevision' });
    return sha;
  }

  private countsFor(base: string): Map<string, BranchStanding> {
    const counts = this.known.get(base) ?? new Map<string, BranchStanding>();
    this.known.delete(base);
    this.known.set(base, counts);
    while (this.known.size > BASES_KEPT) this.known.delete(this.known.keys().next().value as string);
    return counts;
  }
}
