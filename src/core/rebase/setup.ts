/*
 * What a rebase is set up from, besides what the user picks: where its commits start, the
 * commits it could start after instead, and the git settings that change what `git rebase` does
 * when no flag says otherwise.
 */

import type { RefInfo, RefsSnapshot } from '../../shared/models';
import { displayRev, isObjectId } from '../../shared/oid';
import type { RebaseStart, StartChoice } from '../../shared/rewrite';
import { revisions } from '../git/args';
import { count, isAncestor, resolveCommit } from '../git/queries';
import type { Repository } from '../repo/repository';
import { short } from '../util/wording';

/** Where the commits of a rebase start, worked out from what was asked for. */
export interface ResolvedStart {
  /** Where HEAD and the target part (`null`: they share no history). */
  readonly mergeBase: string | null;
  /**
   * The commit the replayed commits start after: where they part, or the last commit of HEAD
   * that the chosen start holds.
   */
  readonly base: string | null;
  /** The chosen start, when it is not where they part: as asked for, and the commit it names. */
  readonly start?: { readonly rev: string; readonly sha: string };
  /** Commits the target lacks that the start leaves out. */
  readonly leftOut: number;
}

/** Why a rebase cannot start where it was asked to, in words for the user. */
export class StartProblem extends Error {}

async function mergeBaseOf(repo: Repository, a: string, b: string): Promise<string | null> {
  const result = await repo.git(['merge-base', ...revisions(a, b)], {
    readOnly: true,
    background: true,
    label: 'Where the branches part',
    okExitCodes: [0, 1],
  });
  return result.stdout.trim() || null;
}

/**
 * Where a rebase of `head` onto `onto` (both commits) starts. Any revision can be started
 * after: the commits it lacks are replayed, as `git rebase --onto <target> <start>` does. It
 * must leave something to replay, and must not be older than the commits the target lacks
 * (nothing more would be left out). Throws a {@link StartProblem} otherwise.
 */
export async function resolveStart(
  repo: Repository,
  head: string,
  onto: string,
  start: RebaseStart | undefined,
  names: { readonly branch: string; readonly target: string },
): Promise<ResolvedStart> {
  const mergeBase = await mergeBaseOf(repo, head, onto);
  const all: ResolvedStart = { mergeBase, base: mergeBase, leftOut: 0 };
  if (!start || start.kind === 'all') return all;
  const label = displayRev(start.rev);
  const sha = await resolveCommit(repo, start.rev);
  if (!sha) throw new StartProblem(`${label} is not a commit.`);
  const base = await mergeBaseOf(repo, sha, head);
  if (!base)
    throw new StartProblem(
      `${label} shares no history with ${names.branch}: the rebase cannot start after it.`,
    );
  if (base === head)
    throw new StartProblem(
      `${label} holds every commit of ${names.branch}: starting after it leaves nothing to replay.`,
    );
  if (base === mergeBase) return all;
  if (mergeBase && !(await isAncestor(repo, mergeBase, base)))
    throw new StartProblem(
      `${label} is older than the commits ${names.target} lacks: there is nothing before it to leave out.`,
    );
  const leftOut = await count(repo, ['--no-merges', ...revisions(base, `^${onto}`)]);
  return { mergeBase, base, start: { rev: start.rev, sha }, leftOut };
}

/** How a start is named: as it was asked for when that is a name, else by a branch there. */
export function startName(refs: RefsSnapshot | undefined, sha: string, given?: string): string {
  if (given && !isObjectId(given)) return given;
  const at = (refs?.refs ?? []).filter(
    (ref) => ref.target === sha && !ref.isHead && ref.kind !== 'tag' && !ref.short.endsWith('/HEAD'),
  );
  const ref = at.find((candidate) => candidate.kind === 'branch') ?? at[0];
  return ref?.short ?? short(sha);
}

/** How far back branches to start after are looked for, and how many are offered. */
const MAX_BETWEEN = 2000;
const MAX_CHOICES = 8;

/**
 * The commits a rebase of `head` onto `onto` could start after, by name: the branches between
 * where they part and `head` (those it was built on), oldest first. Not the branch itself, nor
 * its own copy on a remote.
 */
export async function startChoices(
  repo: Repository,
  refs: RefsSnapshot,
  head: string,
  onto: string,
): Promise<StartChoice[]> {
  const { stdout } = await repo.git(
    ['rev-list', `--max-count=${MAX_BETWEEN}`, ...revisions(head, `^${onto}`)],
    { readOnly: true, background: true, label: 'Commits to rebase' },
  );
  const between = new Set(stdout.split('\n').filter(Boolean));
  between.delete(head);
  const own = refs.refs.find((ref) => ref.kind === 'branch' && ref.isHead);
  const byCommit = new Map<string, RefInfo>();
  for (const ref of refs.refs) {
    if (ref.kind === 'tag' || ref.isHead || ref.short.endsWith('/HEAD') || !between.has(ref.target)) continue;
    if (ref.kind === 'remote' && own) {
      if (ref.short === own.upstream || ref.short === `${ref.remote ?? ''}/${own.short}`) continue;
    }
    const known = byCommit.get(ref.target);
    // A local branch names a commit better than a remote one.
    if (!known || (known.kind === 'remote' && ref.kind === 'branch')) byCommit.set(ref.target, ref);
  }
  const choices = await Promise.all(
    [...byCommit.values()].slice(0, MAX_CHOICES).map(async (ref): Promise<StartChoice> => ({
      sha: ref.target,
      rev: ref.short,
      kind: ref.kind === 'remote' ? 'remote' : 'branch',
      replayed: await count(repo, ['--no-merges', ...revisions(head, `^${ref.target}`)]),
    })),
  );
  return choices.filter((choice) => choice.replayed > 0).sort((a, b) => b.replayed - a.replayed);
}

/** The `rebase.*` settings that change what a rebase does to the history. */
export interface RebaseConfig {
  /** `rebase.rebaseMerges`: merge commits are made again instead of laid out in a straight line. */
  readonly rebaseMerges: boolean;
  /** `rebase.updateRefs`: branches pointing into the replayed commits move along. */
  readonly updateRefs: boolean;
}

const OFF = new Set(['false', 'no', 'off', '0']);

/** {@link RebaseConfig} from `git config -z --get-regexp` output; the last value of a key wins. */
export function parseRebaseConfig(output: string): RebaseConfig {
  const values = new Map<string, string>();
  for (const record of output.split('\0')) {
    if (!record) continue;
    const newline = record.indexOf('\n');
    // A key without a value is a boolean that is on.
    values.set(
      (newline < 0 ? record : record.slice(0, newline)).toLowerCase(),
      newline < 0
        ? 'true'
        : record
            .slice(newline + 1)
            .trim()
            .toLowerCase(),
    );
  }
  // `rebase.rebaseMerges` also takes a mode ("rebase-cousins"), which keeps the merges too.
  const on = (key: string) => values.has(key) && !OFF.has(values.get(key)!);
  return { rebaseMerges: on('rebase.rebasemerges'), updateRefs: on('rebase.updaterefs') };
}

export async function rebaseConfig(repo: Repository): Promise<RebaseConfig> {
  const result = await repo.git(['config', '-z', '--get-regexp', '^rebase\\.(rebasemerges|updaterefs)$'], {
    readOnly: true,
    background: true,
    label: 'Rebase settings',
    // 1: none of them is set.
    okExitCodes: [0, 1],
  });
  return parseRebaseConfig(result.stdout);
}
