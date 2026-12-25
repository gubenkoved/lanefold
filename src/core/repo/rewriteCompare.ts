/*
 * A branch before and after it was rewritten (a rebase, a history edit, an amend, a force push),
 * commit by commit: `git range-diff` pairs the commits, and Lanefold says of each pair what
 * differs. The hard part is which commits are each side's own: after a rebase onto a newer
 * target, the target's commits are under the branch, not part of it.
 */

import { createHash } from 'node:crypto';
import type {
  RefInfo,
  RefsSnapshot,
  RewriteBasis,
  PairedCommit,
  RewriteComparison,
  RewriteFile,
  RewritePair,
  RewritePairDetails,
  RewriteSide,
  RewriteStatus,
} from '../../shared/models';
import { revisions } from '../git/args';
import { count, resolveCommit } from '../git/queries';
import { parseRangeDiff, type RangeDiffMark, type RangeDiffPair } from '../parsers/rangeDiff';
import { readCommitChanges, type CommitChanges } from './commitChanges';
import { KnownFates, withFates, type KnownEdit, type KnownPair } from './commitFates';
import { emptyTree, type RepoData } from './repoData';
import type { Repository } from './repository';

/**
 * The commits of a side that are paired at most: git compares every commit of one side with
 * every one of the other that it has not matched exactly, so the work grows with their product.
 */
export const REWRITE_CAP = 200;

/** Commits whose changes are read by one git process, to tell changed pairs from reworded ones. */
const CHANGES_BATCH = 24;

/** The commit a rewrite replayed the branch onto, and the commit that rewrite made. */
export interface RewriteTarget {
  readonly sha: string;
  readonly tip: string;
}

interface Bases {
  readonly oldBase?: string;
  readonly newBase?: string;
  readonly basis: RewriteBasis;
  readonly basisName?: string;
}

/** Where `tip` and the others (taken together) last had a commit in common, if anywhere. */
async function mergeBase(
  repo: Repository,
  tip: string,
  others: readonly string[],
  signal?: AbortSignal,
): Promise<string | undefined> {
  const result = await repo.git(['merge-base', ...revisions(tip, ...others)], {
    readOnly: true,
    background: true,
    label: 'Merge base',
    okExitCodes: [0, 1, 128],
    signal,
  });
  return result.exitCode === 0 ? result.stdout.trim().split('\n')[0] || undefined : undefined;
}

/** The local branch a revision names (`HEAD`: the one checked out), if it names one. */
function localBranch(refs: RefsSnapshot, rev: string): RefInfo | undefined {
  const name = rev === 'HEAD' ? refs.head.branch : rev;
  return refs.refs.find((ref) => ref.kind === 'branch' && (ref.short === name || ref.name === name));
}

/** A branch or remote branch by its short name. */
function branchNamed(refs: RefsSnapshot, short: string | undefined): RefInfo | undefined {
  return short === undefined
    ? undefined
    : refs.refs.find((ref) => ref.kind !== 'tag' && ref.short === short && !ref.short.endsWith('/HEAD'));
}

/**
 * The commit each side's own commits come after, from what is known, the surest first:
 *
 * 1. What the rewrite replayed the branch onto (`target`), said of the commit it made: used
 *    while that commit is still one of the two sides.
 * 2. The branch's upstream, when the branch sits on it (it has every commit of the upstream)
 *    and the other side is not in it: a branch pulled with a rebase, or ahead of where it was
 *    pushed. An upstream that still has the branch as it was before is no base: it is a side.
 * 3. The main branch, here and on its remote, unless a side is part of it.
 * 4. Where the two sides part.
 */
export async function chooseBases(
  repo: Repository,
  refs: RefsSnapshot,
  sides: { readonly a: string; readonly b: string; readonly oldTip: string; readonly newTip: string },
  target?: RewriteTarget,
  signal?: AbortSignal,
): Promise<Bases> {
  const { a, b, oldTip, newTip } = sides;
  // The same commit: neither side has a commit of its own.
  if (oldTip === newTip) return { oldBase: oldTip, newBase: newTip, basis: 'ancestor' };
  const both = (others: readonly string[]) =>
    Promise.all([mergeBase(repo, oldTip, others, signal), mergeBase(repo, newTip, others, signal)]);

  if (target && (target.tip === newTip || target.tip === oldTip)) {
    const [oldBase, newBase] = await both([target.sha]);
    if (oldBase && newBase) return { oldBase, newBase, basis: 'target' };
  }

  const after = localBranch(refs, b);
  const branch = after ?? localBranch(refs, a);
  const upstream = branch && !branch.gone ? branchNamed(refs, branch.upstream) : undefined;
  if (branch && upstream && upstream.target !== oldTip && upstream.target !== newTip) {
    const [branchTip, otherTip] = after ? [newTip, oldTip] : [oldTip, newTip];
    const [onUpstream, otherBase] = await Promise.all([
      mergeBase(repo, branchTip, [upstream.target], signal),
      mergeBase(repo, otherTip, [upstream.target], signal),
    ]);
    if (onUpstream === upstream.target && otherBase && otherBase !== otherTip) {
      const [oldBase, newBase] = after ? [otherBase, onUpstream] : [onUpstream, otherBase];
      return { oldBase, newBase, basis: 'upstream', basisName: upstream.short };
    }
  }

  const trunk = branchNamed(refs, refs.trunk);
  if (trunk) {
    const remote = trunk.kind === 'branch' && !trunk.gone ? branchNamed(refs, trunk.upstream) : undefined;
    const [oldBase, newBase] = await both([trunk.target, ...(remote ? [remote.target] : [])]);
    if (oldBase && newBase && oldBase !== oldTip && newBase !== newTip)
      return { oldBase, newBase, basis: 'trunk', basisName: trunk.short };
  }

  const common = await mergeBase(repo, oldTip, [newTip], signal);
  return common ? { oldBase: common, newBase: common, basis: 'ancestor' } : { basis: 'none' };
}

/** A side's own commits, counted, and the range of them git pairs (its newest, when it has too many). */
async function readSide(
  repo: Repository,
  tip: string,
  base: string | undefined,
  cap: number,
): Promise<{ side: RewriteSide; range: string }> {
  const own = revisions(tip, ...(base ? [`^${base}`] : []));
  const [commits, merges] = await Promise.all([
    count(repo, ['--no-merges', ...own]),
    count(repo, ['--merges', ...own]),
  ]);
  // A range needs a commit to start after: all of a history comes after the empty tree.
  let from = base ?? emptyTree(repo.objectFormat);
  let capped = false;
  if (commits > cap) {
    const { stdout } = await repo.git(
      ['rev-list', '--no-merges', '--max-count=1', `--skip=${cap - 1}`, ...own],
      { readOnly: true, background: true, label: 'Commits to compare' },
    );
    const oldest = stdout.trim();
    const parent = oldest ? await resolveCommit(repo, `${oldest}^`) : undefined;
    if (parent) {
      from = parent;
      capped = true;
    }
  }
  return { side: { tip, base, commits, merges, capped }, range: `${from}..${tip}` };
}

/** What a commit is compared by: its message, its author, and a hash of its changes. */
export interface Fingerprint {
  readonly message: string;
  readonly author: string;
  readonly changes: string;
}

function fingerprint(commit: CommitChanges): Fingerprint {
  const hash = createHash('sha256');
  for (const { file, patch } of commit.files) {
    hash.update(`${file.path}\0${patch.length}\0`, 'utf8');
    hash.update(patch, 'latin1');
  }
  return { message: commit.message, author: commit.author, changes: hash.digest('hex') };
}

/**
 * What a rewrite made of a pair, from git's mark. A pair git found different is told apart by
 * the two commits themselves: the changes differ, or only the message, or only the author. When
 * none does (git reads the changes its own way: with the diff settings of the user, say), there
 * is nothing Lanefold could show as different, and the pair is unchanged.
 */
export function rewriteStatus(
  mark: RangeDiffMark,
  before: Fingerprint | undefined,
  after: Fingerprint | undefined,
): RewriteStatus {
  if (mark === '=') return 'unchanged';
  if (mark === '<') return 'before';
  if (mark === '>') return 'added';
  if (!before || !after || before.changes !== after.changes) return 'changed';
  if (before.message !== after.message) return 'message';
  return before.author !== after.author ? 'author' : 'unchanged';
}

/**
 * The commits of the two sides, paired by git, the newest first (git lists the oldest first;
 * every other list of commits here starts with the newest). A side without commits is not asked
 * about: git takes no range without commits, and there is nothing to pair with: each commit of
 * the other side is alone.
 */
async function pairCommits(
  repo: Repository,
  before: { readonly side: RewriteSide; readonly range: string },
  after: { readonly side: RewriteSide; readonly range: string },
  signal?: AbortSignal,
): Promise<RangeDiffPair[]> {
  if (before.side.commits > 0 && after.side.commits > 0) {
    const { stdout } = await repo.git(
      // Notes are not part of a commit: a rebase leaves them behind unless told to copy them.
      ['range-diff', '--no-color', '--no-patch', '--no-notes', '--no-abbrev', before.range, after.range],
      { readOnly: true, label: 'Compare with before the rewrite', signal },
    );
    return parseRangeDiff(stdout).reverse();
  }
  const added = before.side.commits === 0;
  const { stdout } = await repo.git(
    ['rev-list', '--no-merges', '--date-order', ...revisions((added ? after : before).range)],
    { readOnly: true, label: 'Compare with before the rewrite', signal },
  );
  return stdout
    .split('\n')
    .filter(Boolean)
    .map((sha): RangeDiffPair =>
      added ? { new: sha, mark: '>', subject: '' } : { old: sha, mark: '<', subject: '' },
    );
}

function aborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { code: 'cancelled' });
}

export interface CompareRewriteOptions {
  /** What the rewrite replayed the branch onto, when that is known (see {@link chooseBases}). */
  readonly target?: RewriteTarget;
  readonly signal?: AbortSignal;
  /** How many commits of a side are paired at most ({@link REWRITE_CAP}). */
  readonly cap?: number;
  /** The edits of history Lanefold made here, the latest first. */
  readonly edits?: readonly KnownEdit[];
}

/**
 * Where no commit after is new and both sides start at the same commit, there is none that the
 * others could have been folded into: they are gone.
 */
function onlyLeftBehind(pairs: readonly KnownPair[], before: RewriteSide, after: RewriteSide): boolean {
  return before.base === after.base && pairs.every((pair) => !pair.new || pair.new === pair.old);
}

/**
 * Compares `a` (the branch before) with `b` (after), as a rewrite. See {@link chooseBases} for
 * which commits are each side's own; merge commits are left out, as git leaves them out.
 */
export async function compareRewrite(
  data: RepoData,
  a: string,
  b: string,
  { target, signal, cap = REWRITE_CAP, edits = [] }: CompareRewriteOptions = {},
): Promise<RewriteComparison> {
  const { repo } = data;
  const [oldTip, newTip, refs] = await Promise.all([
    resolveCommit(repo, a),
    resolveCommit(repo, b),
    data.refs({ shared: true }),
  ]);
  for (const [rev, sha] of [
    [a, oldTip],
    [b, newTip],
  ] as const)
    if (!sha)
      throw Object.assign(new Error(`${rev} is not a commit of this repository.`), { code: 'badRevision' });
  const bases = await chooseBases(repo, refs, { a, b, oldTip: oldTip!, newTip: newTip! }, target, signal);
  const [before, after] = await Promise.all([
    readSide(repo, oldTip!, bases.oldBase, cap),
    readSide(repo, newTip!, bases.newBase, cap),
  ]);
  const result = {
    a,
    b,
    old: before.side,
    new: after.side,
    basis: bases.basis,
    basisName: bases.basisName,
    cap,
  };
  if (before.side.commits === 0 && after.side.commits === 0) return { ...result, pairs: [] };
  aborted(signal);

  const found = await pairCommits(repo, before, after, signal);
  const now = new Set(found.flatMap((pair) => (pair.new ? [pair.new] : [])));
  const listed = withFates(found, new KnownFates(edits, now, newTip!));
  const leftBehind = onlyLeftBehind(listed, before.side, after.side);

  const differing = listed.filter((pair) => pair.mark === '!');
  const fingerprints = new Map<string, Fingerprint>();
  const toRead = [...new Set(differing.flatMap((pair) => [pair.old!, pair.new!]))];
  for (let start = 0; start < toRead.length; start += CHANGES_BATCH) {
    aborted(signal);
    const batch = toRead.slice(start, start + CHANGES_BATCH);
    for (const commit of await readCommitChanges(repo, batch, {
      signal,
      label: 'Changes of rewritten commits',
    }))
      fingerprints.set(commit.sha, fingerprint(commit));
  }

  const shas = [
    ...new Set(listed.flatMap((pair) => [pair.old, pair.new]).filter((sha) => sha !== undefined)),
  ];
  const subjects = new Map((await data.commitMetas(shas)).map((meta) => [meta.sha, meta.subject]));
  const commit = (sha: string | undefined, fallback: string): PairedCommit | undefined =>
    sha === undefined ? undefined : { sha, subject: subjects.get(sha) ?? fallback };
  const pairs = listed.map((pair): RewritePair => {
    const found = rewriteStatus(
      pair.mark,
      pair.old ? fingerprints.get(pair.old) : undefined,
      pair.new ? fingerprints.get(pair.new) : undefined,
    );
    const known = pair.into ? 'folded' : (pair.gone ?? (leftBehind ? 'dropped' : undefined));
    // The subject git printed is the commit's after, or the one before where there is none after.
    return {
      status: found === 'before' ? (known ?? found) : found,
      old: commit(pair.old, pair.new ? '' : pair.subject),
      new: commit(pair.new, pair.subject),
      ...(pair.into ? { into: commit(pair.into, '') } : {}),
    };
  });
  return { ...result, pairs };
}

/** What differs between a commit before a rewrite and the commit it became. */
export async function rewritePairDetails(
  repo: Repository,
  oldSha: string,
  newSha: string,
  signal?: AbortSignal,
): Promise<RewritePairDetails> {
  const [before, after] = await readCommitChanges(repo, [oldSha, newSha], {
    signal,
    label: 'What a rewrite changed in a commit',
  });
  if (!before || !after) throw new Error('Lanefold could not read the two commits.');
  const was = new Map(before.files.map((change) => [change.file.path, change]));
  const files: RewriteFile[] = [];
  for (const change of after.files) {
    const old = was.get(change.file.path);
    was.delete(change.file.path);
    if (!old) files.push({ new: change.file });
    else if (old.patch !== change.patch) files.push({ old: old.file, new: change.file });
  }
  for (const change of was.values()) files.push({ old: change.file });
  const path = (file: RewriteFile) => (file.new ?? file.old)!.path;
  files.sort((x, y) => (path(x) < path(y) ? -1 : path(x) > path(y) ? 1 : 0));
  return {
    message: before.message === after.message ? undefined : { old: before.message, new: after.message },
    author: before.author === after.author ? undefined : { old: before.author, new: after.author },
    files,
  };
}
