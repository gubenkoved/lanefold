import type { RefInfo } from '../../shared/models';
import { revisions } from '../git/args';
import { branchChoices, rebaseTargets, recentBranches, type BranchChoice } from './branchChoices';
import type { Repository } from './repository';

/*
 * What the pickers of the Command Palette's commands list besides branches (see branchChoices):
 * tags to merge or check out, and commits to cherry-pick or check out.
 */

/** A tag to offer in a picker. */
export interface TagChoice {
  /** Short name: "v1.0". */
  readonly name: string;
  /** The commit it names. */
  readonly sha: string;
  /** When it was made (an annotated tag) or its commit was (seconds); undefined when unknown. */
  readonly time?: number;
}

/** The tags among `refs`, the newest first (those without a date last, by name). */
export function tagChoices(refs: readonly RefInfo[]): TagChoice[] {
  return refs
    .filter((ref) => ref.kind === 'tag')
    .map((ref) => ({ name: ref.short, sha: ref.target, time: ref.date }))
    .sort((a, b) => (b.time ?? 0) - (a.time ?? 0) || a.name.localeCompare(b.name));
}

/** What can be merged into the checked-out branch, in the order a picker lists it. */
export interface MergeSources {
  /** The branch checked out, when there is one. */
  readonly current?: string;
  /** Local branches checked out lately, the latest first. */
  readonly recent: readonly BranchChoice[];
  /** The other local branches, most recently committed first. */
  readonly branches: readonly BranchChoice[];
  readonly remotes: readonly BranchChoice[];
  /** The newest first. */
  readonly tags: readonly TagChoice[];
}

/**
 * Orders `choices` (see branchChoices) and `tags` as what to merge, or to cherry-pick from: the
 * checked-out branch is left out, the branches named in `recent` (see recentBranches) come first.
 */
export function mergeSources(
  choices: readonly BranchChoice[],
  recent: readonly string[],
  tags: readonly TagChoice[] = [],
): MergeSources {
  const { current, recent: recentChoices, branches, remotes } = rebaseTargets(choices, recent);
  return { current, recent: recentChoices, branches, remotes, tags };
}

/** What can be merged into the checked-out branch of `repo`, with `tags` when they are offered too. */
export async function readMergeSources(
  repo: Repository,
  tags: readonly TagChoice[] = [],
): Promise<MergeSources> {
  const [choices, recent] = await Promise.all([branchChoices(repo), recentBranches(repo)]);
  return mergeSources(choices, recent, tags);
}

/** A commit to offer in a picker. */
export interface CommitChoice {
  readonly sha: string;
  readonly subject: string;
  readonly author: string;
  /** Committer date (seconds). */
  readonly time: number;
}

const COMMIT_FORMAT = '%H%x00%an%x00%ct%x00%s';

/** Parses `git log -z --format=%H%x00%an%x00%ct%x00%s` (a subject holds no NUL). */
export function parseCommitChoices(stdout: string): CommitChoice[] {
  const fields = stdout.split('\0');
  const commits: CommitChoice[] = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const sha = fields[i]!.trim();
    if (!sha) break;
    commits.push({ sha, author: fields[i + 1]!, time: Number(fields[i + 2]) || 0, subject: fields[i + 3]! });
  }
  return commits;
}

/** How many commits a picker lists: the recent ones (an older one is typed by its hash). */
export const COMMIT_CHOICES = 50;

/**
 * The latest commits of `source` that the checked-out commit lacks, the newest first: what there
 * is to cherry-pick from it. `more`: it has older ones that are not listed. Before the first
 * commit nothing is lacking yet, and all of them are listed.
 */
export async function commitsToPick(
  repo: Repository,
  source: string,
  options: { readonly limit?: number; readonly signal?: AbortSignal } = {},
): Promise<{ readonly commits: readonly CommitChoice[]; readonly more: boolean }> {
  const limit = options.limit ?? COMMIT_CHOICES;
  const { sha: head } = await repo.head();
  const { stdout } = await repo.git(
    [
      'log',
      '-z',
      `--format=${COMMIT_FORMAT}`,
      '-n',
      String(limit + 1),
      ...revisions(source, ...(head ? [`^${head}`] : [])),
      '--',
    ],
    { readOnly: true, background: true, label: 'Commits to pick', signal: options.signal },
  );
  const commits = parseCommitChoices(stdout);
  return { commits: commits.slice(0, limit), more: commits.length > limit };
}

/** The latest commits of the checked-out branch, the newest first (none before the first commit). */
export async function recentCommits(
  repo: Repository,
  options: { readonly limit?: number; readonly signal?: AbortSignal } = {},
): Promise<CommitChoice[]> {
  const { sha: head } = await repo.head();
  if (!head) return [];
  const { stdout } = await repo.git(
    [
      'log',
      '-z',
      `--format=${COMMIT_FORMAT}`,
      '-n',
      String(options.limit ?? COMMIT_CHOICES),
      ...revisions(head),
      '--',
    ],
    { readOnly: true, background: true, label: 'Recent commits', signal: options.signal },
  );
  return parseCommitChoices(stdout);
}
