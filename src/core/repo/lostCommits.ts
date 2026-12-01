/*
 * Commits nothing points at any more: no branch, tag or stash, and no reflog either. A dropped
 * stash is one, and so is the tip of a branch deleted so long ago that HEAD's reflog forgot it.
 * Only `git fsck` finds them, by reading the whole object store.
 */

import type { LostCommit, LostCommits } from '../../shared/models';
import { isObjectId } from '../../shared/oid';
import { outputLines } from '../git/errors';
import type { Repository } from './repository';
import { parseStashSubject } from './stash';

/** The lost commits listed at most (the newest): a repository can hold thousands of them. */
export const LOST_LIMIT = 500;

/** A commit as `git log` prints it with {@link COMMIT_FORMAT}. */
export interface CommitRecord {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly author: string;
  /** When it was committed (seconds since the epoch). */
  readonly time: number;
  readonly subject: string;
}

/** A commit's hash, parents, author, commit time and subject, NUL-separated (with `-z`). */
const COMMIT_FORMAT = '%H%x00%P%x00%an%x00%ct%x00%s';

/**
 * Parses `git fsck`: the commits it calls dangling, which nothing points at (no ref, no reflog,
 * no other object). The tip of a line of lost commits is dangling; the commits under it are not.
 */
export function parseDanglingCommits(stdout: string): string[] {
  const commits: string[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const sha = /^dangling commit ([0-9a-f]+)$/.exec(line.trim())?.[1];
    if (sha && isObjectId(sha)) commits.push(sha);
  }
  return commits;
}

/** Parses `git log -z --format=%H%x00%P%x00%an%x00%ct%x00%s`. */
export function parseCommitRecords(stdout: string): CommitRecord[] {
  const fields = stdout.split('\0');
  const records: CommitRecord[] = [];
  for (let i = 0; i + 4 < fields.length; i += 5) {
    const sha = fields[i]!.trim();
    if (!sha) break;
    records.push({
      sha,
      parents: fields[i + 1]!.split(' ').filter(Boolean),
      author: fields[i + 2]!,
      time: Number(fields[i + 3]) || 0,
      subject: fields[i + 4]!,
    });
  }
  return records;
}

/**
 * Whether a commit is a stash, by what git makes of one: a commit of the working tree whose
 * second parent is the commit of the index (git names it "index on <branch>: …"), itself made
 * on the first parent; a third parent holds untracked files. A merge of a branch of one commit
 * has the same parents: the index commit's name tells them apart.
 */
export function isStashCommit(
  commit: Pick<CommitRecord, 'parents'>,
  second: Pick<CommitRecord, 'parents' | 'subject'> | undefined,
): boolean {
  const [base] = commit.parents;
  return (
    (commit.parents.length === 2 || commit.parents.length === 3) &&
    !!second &&
    second.parents.length === 1 &&
    second.parents[0] === base &&
    // git's own stashes, and the ones Lanefold makes of changes git is about to discard.
    /^index (?:on|before) /.test(second.subject)
  );
}

/** Reads commits by hash (in the order given; a hash that is no commit fails the read). */
async function readCommits(
  repo: Repository,
  shas: readonly string[],
  signal?: AbortSignal,
): Promise<CommitRecord[]> {
  if (shas.length === 0) return [];
  const { stdout } = await repo.git(
    ['log', '--no-walk=unsorted', '-z', `--format=${COMMIT_FORMAT}`, '--stdin'],
    { readOnly: true, background: true, label: 'Lost commits', stdin: `${shas.join('\n')}\n`, signal },
  );
  return parseCommitRecords(stdout);
}

/** Of these commits, the ones that are stashes (see {@link isStashCommit}). */
async function stashesAmong(
  repo: Repository,
  commits: readonly CommitRecord[],
  signal?: AbortSignal,
): Promise<Set<string>> {
  const candidates = commits.filter((commit) => commit.parents.length === 2 || commit.parents.length === 3);
  const seconds = await readCommits(
    repo,
    [...new Set(candidates.map((commit) => commit.parents[1]!))],
    signal,
  );
  const bySha = new Map(seconds.map((commit) => [commit.sha, commit]));
  return new Set(
    candidates
      .filter((commit) => isStashCommit(commit, bySha.get(commit.parents[1]!)))
      .map((commit) => commit.sha),
  );
}

/** A commit as the stash it is (undefined: it is none): what {@link LostCommit.stash} says of it. */
export async function readStashCommit(
  repo: Repository,
  sha: string,
): Promise<(CommitRecord & { readonly stash: NonNullable<LostCommit['stash']> }) | undefined> {
  const [commit] = await readCommits(repo, [sha]).catch(() => []);
  if (!commit || !(await stashesAmong(repo, [commit])).has(commit.sha)) return undefined;
  return { ...commit, stash: parseStashSubject(commit.subject) };
}

/**
 * The lost commits, newest first. `git fsck` reads every object for it (their connections only,
 * not the files' contents): on a large repository that takes a while, so it is asked for
 * explicitly and stops when `signal` aborts. Reflogs count as holding their commits, so what the
 * reflog view shows already (commits left by a reset, an amend or a rebase) is not found again.
 */
export async function readLostCommits(repo: Repository, signal?: AbortSignal): Promise<LostCommits> {
  const fsck = await repo.git(['fsck', '--connectivity-only', '--no-progress', '--dangling'], {
    readOnly: true,
    label: 'Find lost commits',
    signal,
    // It also reports what is broken, with an exit code that says which kind: the lost commits
    // it found are still worth showing.
    okExitCodes: FSCK_EXIT_CODES,
  });
  const dangling = parseDanglingCommits(fsck.stdout);
  if (dangling.length === 0 && fsck.exitCode !== 0)
    throw new Error(
      outputLines(fsck.stderr)
        .find((line) => line.trim())
        ?.trim() ?? 'git fsck failed.',
    );
  const commits = (await readCommits(repo, dangling, signal)).sort((a, b) => b.time - a.time);
  const listed = commits.slice(0, LOST_LIMIT);
  const stashes = await stashesAmong(repo, listed, signal);
  return {
    commits: listed.map(({ sha, subject, author, time }) => ({
      sha,
      subject,
      author,
      time,
      ...(stashes.has(sha) ? { stash: parseStashSubject(subject) } : {}),
    })),
    total: commits.length,
  };
}

/** `git fsck` exits with a sum of flags for what it found wrong (0: nothing). */
const FSCK_EXIT_CODES = Array.from({ length: 128 }, (_, code) => code);
