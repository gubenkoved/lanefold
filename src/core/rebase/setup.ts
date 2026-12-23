/*
 * What a rebase is set up from, besides what the user picks: where its commits start, the
 * commits it could start after instead, and the git settings that change what `git rebase` does
 * when no flag says otherwise.
 */

import { distinctRefName, type RefInfo, type RefsSnapshot } from '../../shared/models';
import { displayRev, isObjectId } from '../../shared/oid';
import type { RebaseStart, StartChoice } from '../../shared/rewrite';
import { revisions } from '../git/args';
import { count, isAncestor, resolveCommit } from '../git/queries';
import type { Repository } from '../repo/repository';
import { plural, short } from '../util/wording';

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

/** Where two commits part: their merge base (`null`: they share no history). */
export async function mergeBaseOf(repo: Repository, a: string, b: string): Promise<string | null> {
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
  /** Where `head` and `onto` part, when the caller knows already. */
  known?: string | null,
): Promise<ResolvedStart> {
  const mergeBase = known === undefined ? await mergeBaseOf(repo, head, onto) : known;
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

/** How far back commits to start after are looked for, and how many are offered. */
const MAX_BETWEEN = 2000;
const MAX_CHOICES = 8;
/** How many of the nearest branches are checked for changes the target already has. */
const MAX_CHECKED = 5;
/** How many reflog entries are read for where branches used to be. */
const MAX_REFLOG = 3000;

/** The commits a rebase could start after, and the one to start after when nobody says. */
export interface RebaseStarts {
  /** Oldest first: the one that replays the most comes first. */
  readonly starts: readonly StartChoice[];
  /**
   * The start Lanefold picks: one whose older commits are known not to be the branch's own
   * (its `why` says how). Git's own choice, everything the target lacks, when there is none.
   */
  readonly suggested?: StartChoice;
}

/** Whether merging `tip` into `onto` would change nothing: what `tip` adds since `base` is there. */
const landed = new Map<string, boolean>();

async function changesLanded(repo: Repository, base: string, onto: string, tip: string): Promise<boolean> {
  if (!repo.runner.features.mergeTreeMergeBase) return false;
  const key = `${repo.root}\0${base}\0${onto}\0${tip}`;
  const known = landed.get(key);
  if (known !== undefined) return known;
  const options = { readOnly: true, background: true, label: 'Changes already there' } as const;
  const [merged, tree] = await Promise.all([
    repo.git(
      ['merge-tree', '--write-tree', '--no-messages', `--merge-base=${base}`, ...revisions(onto, tip)],
      { ...options, okExitCodes: [0, 1, 128] },
    ),
    repo.git(['rev-parse', '-q', '--verify', ...revisions(`${onto}^{tree}`)], {
      ...options,
      okExitCodes: [0, 1, 128],
    }),
  ]);
  const same =
    merged.exitCode === 0 &&
    tree.exitCode === 0 &&
    merged.stdout.split('\n', 1)[0]!.trim() === tree.stdout.trim();
  if (landed.size > 500) landed.clear();
  landed.set(key, same);
  return same;
}

/** Where `ref` was when HEAD left it, from its reflog (`git merge-base --fork-point`). */
async function forkPoint(repo: Repository, ref: string, head: string): Promise<string | undefined> {
  const result = await repo.git(['merge-base', '--fork-point', ...revisions(ref, head)], {
    readOnly: true,
    background: true,
    label: 'Fork point',
    okExitCodes: [0, 1, 128],
  });
  return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
}

/**
 * Where branches were before they moved, newest position first: every reflog entry of every
 * branch, by its short name ("feature", "origin/feature"). A branch amended or rebased since
 * another was built on it left that other one on its old commits.
 */
async function pastPositions(repo: Repository): Promise<Map<string, string[]>> {
  const result = await repo.git(
    ['log', '-g', '--branches', '--remotes', `--max-count=${MAX_REFLOG}`, '--format=%H %gD'],
    { readOnly: true, background: true, label: 'Where branches were', okExitCodes: [0, 128] },
  );
  const positions = new Map<string, string[]>();
  if (result.exitCode !== 0) return positions;
  for (const line of result.stdout.split('\n')) {
    const space = line.indexOf(' ');
    // "feature@{2}" (git names it as it listed it: short, or in full), or with a date in the braces.
    const brace = line.indexOf('@{', space);
    if (space < 0 || brace < 0) continue;
    const ref = line.slice(space + 1, brace).replace(/^refs\/(?:heads|remotes)\//, '');
    const list = positions.get(ref);
    if (list) list.push(line.slice(0, space));
    else positions.set(ref, [line.slice(0, space)]);
  }
  return positions;
}

/**
 * The commits a rebase of `head` onto `onto` could start after instead of where they part:
 * - the branches between there and `head` (those it was built on), with what says their commits
 *   are not the branch's own: their changes are in the target already (merging them into it
 *   would change nothing, as after a squash merge), or their upstream is gone;
 * - the target's fork point, when the target was rewritten since the branch left it;
 * - where another branch was before it was rewritten.
 * Not the branch itself, nor its own copy on a remote.
 */
export async function rebaseStarts(
  repo: Repository,
  refs: RefsSnapshot,
  head: string,
  onto: { readonly rev: string; readonly sha: string },
  mergeBase: string | null,
): Promise<RebaseStarts> {
  const options = { readOnly: true, background: true, label: 'Commits to rebase' } as const;
  const { stdout } = await repo.git(
    ['rev-list', `--max-count=${MAX_BETWEEN}`, ...revisions(head, `^${onto.sha}`)],
    options,
  );
  const between = new Set(stdout.split('\n').filter(Boolean));
  between.delete(head);
  if (between.size === 0) return { starts: [] };
  const own = refs.refs.find((ref) => ref.kind === 'branch' && ref.isHead);
  const target = displayRev(onto.rev);
  const branch = own?.short ?? 'HEAD';
  const mine = (ref: RefInfo) =>
    ref.isHead ||
    (ref.kind === 'remote' &&
      !!own &&
      (ref.short === own.upstream || ref.short === `${ref.remote ?? ''}/${own.short}`));
  const replayedAfter = (sha: string) => count(repo, ['--no-merges', ...revisions(head, `^${sha}`)]);
  const leftOutAt = (sha: string) => count(repo, ['--no-merges', ...revisions(sha, `^${onto.sha}`)]);

  // The branches it was built on.
  const tips = new Map<string, RefInfo>();
  for (const ref of refs.refs) {
    if (ref.kind === 'tag' || ref.short.endsWith('/HEAD') || mine(ref) || !between.has(ref.target)) continue;
    const known = tips.get(ref.target);
    // A local branch names a commit better than a remote one.
    if (!known || (known.kind === 'remote' && ref.kind === 'branch')) tips.set(ref.target, ref);
  }
  const named = (
    await Promise.all(
      [...tips.values()]
        .slice(0, MAX_CHOICES)
        .map(async (ref): Promise<StartChoice & { readonly verified?: boolean }> => ({
          sha: ref.target,
          rev: distinctRefName(ref, refs.refs),
          kind: ref.kind === 'remote' ? 'remote' : 'branch',
          replayed: await replayedAfter(ref.target),
        })),
    )
  )
    .filter((choice) => choice.replayed > 0)
    .sort((a, b) => a.replayed - b.replayed);
  // Nearest first: which of them the target already has the changes of.
  const choices: (StartChoice & { readonly verified?: boolean })[] = await Promise.all(
    named.map(async (choice, index) => {
      if (mergeBase && index < MAX_CHECKED && (await changesLanded(repo, mergeBase, onto.sha, choice.sha)))
        return { ...choice, why: `${choice.rev}’s changes are in ${target} already.`, verified: true };
      const ref = tips.get(choice.sha);
      return ref?.gone && !ref.unfetched
        ? { ...choice, why: `${choice.rev} was deleted on its remote.` }
        : choice;
    }),
  );
  const taken = new Set(choices.map((choice) => choice.sha));

  // Where the target was when the branch left it: commits it had then are not the branch's own.
  const isRef = !isObjectId(onto.rev);
  const fork = isRef ? await forkPoint(repo, onto.rev, head) : undefined;
  if (fork && between.has(fork) && !taken.has(fork)) {
    const [replayed, leftOut] = await Promise.all([replayedAfter(fork), leftOutAt(fork)]);
    if (replayed > 0) {
      taken.add(fork);
      choices.push({
        sha: fork,
        rev: fork,
        kind: 'fork-point',
        replayed,
        why: `${target} was rewritten since ${branch} left it: ${plural(leftOut, 'commit')} it had then ${leftOut === 1 ? 'is' : 'are'} not ${branch}’s own.`,
        // Git's own rule: it starts there by itself when the target is the branch's upstream.
        verified:
          !!own?.upstream &&
          own.upstream === target &&
          (onto.rev === target || onto.rev === `refs/remotes/${target}`),
      });
    }
  }

  // Where another branch was before it was rewritten: its latest position among these commits.
  const positions = await pastPositions(repo);
  for (const ref of refs.refs) {
    if (choices.length >= MAX_CHOICES) break;
    if (ref.kind === 'tag' || mine(ref) || ref.target === onto.sha) continue;
    const was = positions.get(ref.short)?.find((sha) => between.has(sha));
    if (!was || was === ref.target || taken.has(was)) continue;
    const replayed = await replayedAfter(was);
    if (replayed === 0) continue;
    taken.add(was);
    choices.push({
      sha: was,
      rev: was,
      kind: 'was',
      ref: ref.short,
      replayed,
      why: `${ref.short} was there before it was rewritten.`,
    });
  }

  // Of the starts that are sure, the one that leaves the most out.
  const sure = choices.filter((choice) => choice.verified).sort((a, b) => a.replayed - b.replayed)[0];
  const plain = ({ verified: _verified, ...choice }: StartChoice & { readonly verified?: boolean }) => choice;
  return {
    starts: choices.map(plain).sort((a, b) => b.replayed - a.replayed),
    suggested: sure && plain(sure),
  };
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
