/*
 * What merge commits changed themselves. A rebase that lays a history out in a straight line
 * replays the commits a merge brought together and leaves the merge itself out. Whatever was
 * changed while merging, beyond what git's merge gives, is in no other commit: it would be lost
 * without a word.
 *
 * So each merge is compared with the merge of its parents as git makes it (`git merge-tree`,
 * which touches neither the working tree nor any ref). The difference becomes a commit of its
 * own that can be picked like any other: its parent has the files of git's merge, and it has the
 * files of the real one. These commits are on no branch, and are the same (same hash) each time
 * they are made, so an arrangement can name them.
 */

import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isObjectId } from '../../shared/oid';
import type { MergeChange, UncheckedMerges } from '../../shared/rewrite';
import { INTERNAL_IDENTITY } from '../git/identity';
import type { Repository } from '../repo/repository';

/** The most merges looked into at once: beyond that, reading the commits would take too long. */
export const MAX_CHECKED_MERGES = 300;
/** The most files a change names; it says how many there are in all. */
export const MAX_NAMED_FILES = 100;
/** Lines are counted for a change of at most so many files. */
const MAX_COUNTED_FILES = 50;
/** How long a result is trusted: git may throw commits on no branch away after two weeks. */
const FRESH_FOR_MS = 60 * 60 * 1000;
/** Git commands run at the same time while commits are made. */
const PARALLEL = 6;

/** A merge commit to look into. */
export interface MergeCommit {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly tree: string;
  readonly subject: string;
  /** As the commit says (no mailmap), since the commit made for its changes is by them too. */
  readonly author: { readonly name: string; readonly email: string; readonly date: string };
}

/** The commit made for what a merge changed itself. */
export interface MergeChangeCommit extends MergeChange {
  readonly commit: string;
  /** A commit with the files of the merge as git makes it. */
  readonly parent: string;
  readonly message: string;
}

/** What a merge did beyond what git does: `change` (if anything), and conflicts it resolved. */
interface MergeLook {
  readonly change?: MergeChangeCommit;
  readonly resolved: boolean;
}

export type MergeLooks =
  | {
      /** By merge: only those that changed something themselves. */
      readonly changes: ReadonlyMap<string, MergeChangeCommit>;
      /** The merges whose conflicts somebody resolved: replayed, their commits may conflict again. */
      readonly resolved: readonly string[];
    }
  | { readonly unchecked: UncheckedMerges };

const known = new WeakMap<Repository, Map<string, { at: number; look: MergeLook }>>();

/**
 * Looks into `merges`. `unchecked` when it cannot be told what they changed: git is too old,
 * there are too many, or git failed on one of them (a commit missing from a partial clone, say).
 */
export async function lookIntoMerges(
  repo: Repository,
  merges: readonly MergeCommit[],
  limit = MAX_CHECKED_MERGES,
): Promise<MergeLooks> {
  if (!repo.runner.features.mergeTreeMergeBase) return { unchecked: 'git' };
  if (merges.length > limit) return { unchecked: 'size' };
  let cache = known.get(repo);
  if (!cache) known.set(repo, (cache = new Map()));
  const now = Date.now();
  const missing = merges.filter(({ sha }) => {
    const entry = cache.get(sha);
    return !entry || now - entry.at > FRESH_FOR_MS;
  });
  if (missing.length > 0) {
    try {
      if (cache.size > 5000) cache.clear();
      for (const [sha, look] of await compare(repo, missing)) cache.set(sha, { at: now, look });
    } catch {
      return { unchecked: 'failed' };
    }
  }
  const changes = new Map<string, MergeChangeCommit>();
  const resolved: string[] = [];
  for (const { sha } of merges) {
    const look = cache.get(sha)?.look;
    if (!look) return { unchecked: 'failed' };
    if (look.change) changes.set(sha, look.change);
    if (look.resolved) resolved.push(sha);
  }
  return { changes, resolved };
}

/** The merge of two commits as git makes it. */
interface GitMerge {
  readonly tree: string;
  /** Every path some conflict is about (its tree holds conflict markers, or one side). */
  readonly conflicts: ReadonlySet<string>;
}

/** A path that differs between two trees. */
interface TreeDifference {
  readonly path: string;
  /** The first tree's mode and object (zeros when it lacks the path). */
  readonly mode: string;
  readonly object: string;
}

async function compare(repo: Repository, merges: readonly MergeCommit[]): Promise<Map<string, MergeLook>> {
  const looks = new Map<string, MergeLook>();
  const pairs = merges.filter((merge) => merge.parents.length === 2);
  const made = await gitMerges(
    repo,
    pairs.map(({ parents }) => [parents[0]!, parents[1]!]),
  );
  const compared = pairs.map((merge, index) => ({ merge, git: made[index]! }));
  for (const merge of merges) {
    if (merge.parents.length <= 2) continue;
    const git = await gitOctopus(repo, merge.parents);
    if (git) compared.push({ merge, git });
    // git makes no merge of more than two commits that conflict: nothing to compare with.
    else looks.set(merge.sha, { resolved: true });
  }

  const differing = compared.filter(({ merge, git }) => merge.tree !== git.tree);
  const differences = await treeDifferences(
    repo,
    differing.map(({ merge, git }) => [git.tree, merge.tree]),
  );
  for (const { merge, git } of compared) looks.set(merge.sha, { resolved: git.conflicts.size > 0 });
  await inParallel(differing, async ({ merge, git }, index) => {
    // What a conflict is about was decided by hand while merging, and is decided again while
    // the commits are replayed. The rest is the merge's own.
    const own = differences[index]!.filter(({ path }) => !git.conflicts.has(path));
    if (own.length === 0) return;
    const tree = git.conflicts.size === 0 ? git.tree : await treeWith(repo, merge.tree, own);
    if (tree === merge.tree) return;
    looks.set(merge.sha, {
      resolved: git.conflicts.size > 0,
      change: await changeCommit(repo, merge, tree, own),
    });
  });
  return looks;
}

/** Merges each pair of commits, in one run of git. */
async function gitMerges(
  repo: Repository,
  pairs: readonly (readonly [string, string])[],
): Promise<GitMerge[]> {
  if (pairs.length === 0) return [];
  const { stdout } = await repo.git(
    ['merge-tree', '--write-tree', '--stdin', '-z', '--name-only', '--allow-unrelated-histories'],
    {
      stdin: pairs.map((pair) => `${pair.join(' ')}\n`).join(''),
      readOnly: true,
      background: true,
      label: 'What merges changed themselves',
    },
  );
  return parseMerges(stdout, pairs.length);
}

/**
 * Reads `merge-tree --stdin -z --name-only`: for each merge its status (0: conflicts), its tree,
 * the paths in conflict and an empty field, then, with conflicts, git's messages (the number of
 * paths, those paths, what kind of message, its text) and an empty field.
 */
export function parseMerges(stdout: string, count: number): GitMerge[] {
  const fields = stdout.split('\0');
  const merges: GitMerge[] = [];
  let at = 0;
  const next = (): string => {
    const field = fields[at++];
    if (field === undefined) throw new Error('git merge-tree ended early.');
    return field;
  };
  for (let i = 0; i < count; i++) {
    const status = next();
    const tree = next();
    if ((status !== '0' && status !== '1') || !isObjectId(tree))
      throw new Error('git merge-tree said something unexpected.');
    const conflicts = new Set<string>();
    for (let path = next(); path !== ''; path = next()) conflicts.add(path);
    if (status === '0') {
      for (let number = next(); number !== ''; number = next()) {
        const paths = Array.from({ length: Number(number) }, next);
        const kind = next();
        next();
        // Both names of a renamed file, say, though only one of them is unmerged.
        if (kind.startsWith('CONFLICT')) for (const path of paths) conflicts.add(path);
      }
      if (conflicts.size === 0) throw new Error('git merge-tree named no conflict.');
    } else if (conflicts.size > 0) throw new Error('git merge-tree said something unexpected.');
    merges.push({ tree, conflicts });
  }
  if (at !== fields.length - 1 || fields[at] !== '')
    throw new Error('git merge-tree said more than expected.');
  return merges;
}

/** More than two commits, one after the other as git's octopus does. Undefined when they conflict. */
async function gitOctopus(repo: Repository, parents: readonly string[]): Promise<GitMerge | undefined> {
  let ours = parents[0]!;
  let merged: GitMerge | undefined;
  for (const theirs of parents.slice(1)) {
    [merged] = await gitMerges(repo, [[ours, theirs]]);
    if (!merged || merged.conflicts.size > 0) return undefined;
    ours = await internalCommit(repo, merged.tree, [ours, theirs], 'lanefold merge\n', '0 +0000');
  }
  return merged;
}

/** How each pair of trees differs, in one run of git. */
async function treeDifferences(
  repo: Repository,
  pairs: readonly (readonly [string, string])[],
): Promise<TreeDifference[][]> {
  if (pairs.length === 0) return [];
  const { stdout } = await repo.git(
    [
      'diff-tree',
      '--stdin',
      '-r',
      '-z',
      '--raw',
      '--no-renames',
      '--no-ext-diff',
      '--ignore-submodules=none',
    ],
    {
      stdin: pairs.map((pair) => `${pair.join(' ')}\n`).join(''),
      readOnly: true,
      background: true,
      label: 'What merges changed themselves',
    },
  );
  const all: TreeDifference[][] = [];
  let at = 0;
  const until = (end: string): string => {
    const stop = stdout.indexOf(end, at);
    if (stop < 0) throw new Error('git diff-tree ended early.');
    const field = stdout.slice(at, stop);
    at = stop + 1;
    return field;
  };
  while (at < stdout.length) {
    if (stdout[at] === ':') {
      // ":<mode> <mode> <object> <object> <status>", then the path.
      const [mode, , object] = until('\0').slice(1).split(' ');
      const path = until('\0');
      if (!mode || !isObjectId(object) || all.length === 0)
        throw new Error('Unexpected git diff-tree output.');
      all.at(-1)!.push({ path, mode, object });
    } else if (until('\n') === pairs[all.length]?.join(' ')) all.push([]);
    else throw new Error('Unexpected git diff-tree output.');
  }
  if (all.length !== pairs.length) throw new Error('git diff-tree ended early.');
  return all;
}

/** `tree` with some paths as `entries` have them, written through an index of its own. */
async function treeWith(repo: Repository, tree: string, entries: readonly TreeDifference[]): Promise<string> {
  // A name that is not valid UTF-8 did not survive being read.
  if (entries.some(({ path }) => path.includes('\uFFFD'))) throw new Error('A file name cannot be read.');
  const index = join(tmpdir(), `lanefold-${randomUUID()}.index`);
  const run = (args: string[], stdin?: string) =>
    repo.git(['-c', 'core.splitIndex=false', ...args], {
      env: { GIT_INDEX_FILE: index },
      stdin,
      background: true,
      label: 'What merges changed themselves',
    });
  // Paths it lacks go first: a folder may take the place of a file of the same name.
  const gone = (entry: TreeDifference) => /^0+$/.test(entry.mode);
  const lines = [...entries.filter(gone), ...entries.filter((entry) => !gone(entry))].map(
    (entry) => `${gone(entry) ? '0' : entry.mode} ${entry.object}\t${entry.path}\0`,
  );
  try {
    await run(['read-tree', '--no-sparse-checkout', tree]);
    await run(['update-index', '--replace', '-z', '--index-info'], lines.join(''));
    return (await run(['write-tree', '--missing-ok'])).stdout.trim();
  } finally {
    await rm(index, { force: true });
  }
}

/** The commit for what `merge` changed itself: from `tree`, git's merge, to the merge as it is. */
async function changeCommit(
  repo: Repository,
  merge: MergeCommit,
  tree: string,
  own: readonly TreeDifference[],
): Promise<MergeChangeCommit> {
  const { author } = merge;
  const date = /^\d+ [+-]\d{4}$/.test(author.date) ? author.date : '0 +0000';
  const message = mergeChangeSubject(merge.subject);
  const parent = await internalCommit(repo, tree, [], `lanefold merge ${merge.sha}\n`, date);
  const commit = await internalCommit(repo, merge.tree, [parent], `${message}\n`, date, {
    // git takes no name made of nothing but punctuation.
    GIT_AUTHOR_NAME: /[^\s.,:;<>"\\']/.test(author.name) ? author.name : 'unknown',
    GIT_AUTHOR_EMAIL: author.email,
  });
  const lines = own.length <= MAX_COUNTED_FILES ? await countLines(repo, tree, merge.tree) : undefined;
  return {
    merge: merge.sha,
    commit,
    parent,
    message,
    files: own.slice(0, MAX_NAMED_FILES).map(({ path }) => path),
    fileCount: own.length,
    ...(lines ? { lines } : {}),
  };
}

/** Lines added and removed between two trees, unless a file that differs is no text. */
async function countLines(repo: Repository, from: string, to: string): Promise<MergeChange['lines']> {
  const { stdout } = await repo.git(
    ['diff-tree', '-r', '-z', '--numstat', '--no-renames', '--no-ext-diff', '--no-textconv', from, to],
    { readOnly: true, background: true, label: 'What merges changed themselves' },
  );
  let added = 0;
  let removed = 0;
  // "<added> <removed> <path>", with tabs in between; "-" for both of a binary file.
  for (const record of stdout.split('\0').filter(Boolean)) {
    const [plus, minus] = record.split('\t', 2);
    if (plus === '-') return undefined;
    added += Number(plus);
    removed += Number(minus);
  }
  return { added, removed };
}

/** Makes a commit on no branch. Everything in it is given, so that its hash is always the same. */
async function internalCommit(
  repo: Repository,
  tree: string,
  parents: readonly string[],
  message: string,
  date: string,
  author: Readonly<Record<string, string>> = {},
): Promise<string> {
  const { stdout } = await repo.git(
    [
      '-c',
      'i18n.commitEncoding=UTF-8',
      'commit-tree',
      '--no-gpg-sign',
      ...parents.flatMap((parent) => ['-p', parent]),
      '-F',
      '-',
      tree,
    ],
    {
      env: { ...INTERNAL_IDENTITY, GIT_AUTHOR_DATE: `@${date}`, GIT_COMMITTER_DATE: `@${date}`, ...author },
      stdin: message,
      background: true,
      label: 'What merges changed themselves',
    },
  );
  return stdout.trim();
}

const QUOTED_SOURCES = /^Merge (?:remote-tracking )?(?:branch|tag|commit)(?:es|s)? (.+)$/;

/**
 * The message for a commit of what a merge changed itself, from the merge's subject: “Changes
 * from merging feature/search”, or the whole subject in quotes when it names nothing.
 */
export function mergeChangeSubject(subject: string): string {
  const from = mergedName(subject);
  return from ? `Changes from merging ${from}` : `Changes made in merge "${subject}"`;
}

function mergedName(subject: string): string | undefined {
  // git's own: "Merge branch 'a' into b", "Merge branches 'a' and 'b'", "Merge tag 'v1' of <url>".
  const quoted = QUOTED_SOURCES.exec(subject)?.[1];
  if (quoted) {
    const names = [...quoted.replace(/'(?: of .*)? into .*$/, "'").matchAll(/'([^']+)'/g)].map((match) =>
      isObjectId(match[1]) ? match[1].slice(0, 8) : match[1]!,
    );
    if (names.length > 0)
      return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
  }
  // GitHub's and Bitbucket's.
  const pull = /^Merge pull request #(\d+) from \S+/.exec(subject);
  if (pull) return `pull request #${pull[1]}`;
  const merged = /^Merged in (\S+)/.exec(subject);
  if (merged) return merged[1];
  // "Merge feature/search", "Merge feature/search into main".
  return /^Merge ([^\s'"]+)(?: into \S+)?$/.exec(subject)?.[1];
}

/** Runs `work` for every item, a few at a time. */
async function inParallel<T>(items: readonly T[], work: (item: T, index: number) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(PARALLEL, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        await work(items[index]!, index);
      }
    }),
  );
}
