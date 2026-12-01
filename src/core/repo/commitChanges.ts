/*
 * What commits changed, file by file, each file's change as a patch made to be compared with
 * another commit's: two commits that make the same change to a file have the same patch for it,
 * wherever in the file the change landed and whatever was under it.
 */

import type { ChangedFile } from '../../shared/models';
import { isObjectId } from '../../shared/oid';
import { parseRawNumstat } from '../parsers/diff';
import type { Repository } from './repository';

/** A file a commit changed, and how. */
export interface FileChange {
  readonly file: ChangedFile;
  /**
   * The change as a patch, without what differs from one base to the next (see
   * {@link comparablePatch}). One character per byte, so no two different contents read alike:
   * {@link patchBytes} gives git's bytes back.
   */
  readonly patch: string;
}

export interface CommitChanges {
  readonly sha: string;
  /** "Name <email>". */
  readonly author: string;
  /** The whole message, without the line breaks after it. */
  readonly message: string;
  /** Against the first parent (a root commit: against nothing); none for a merge commit. */
  readonly files: readonly FileChange[];
}

/** Each commit starts with its hash between NULs, then its author and its message. */
const FORMAT = '%x00%x00%H%x00%an <%ae>%x00%B%x00';
const RECORD = /\0\0([0-9a-f]{40}|[0-9a-f]{64})\0/g;

/**
 * `git diff-tree --stdin` arguments: per commit the header above, the files (`--raw --numstat
 * -z`, as every file list of Lanefold is read), and the patch.
 */
const ARGS = [
  'diff-tree',
  '--stdin',
  // An empty commit has a message too.
  '--always',
  '-r',
  '--root',
  '-M',
  '--no-ext-diff',
  '--no-textconv',
  '--no-color',
  '--no-abbrev',
  '--full-index',
  '--submodule=short',
  '--src-prefix=a/',
  '--dst-prefix=b/',
  '--raw',
  '--numstat',
  '-z',
  '-p',
  `--format=${FORMAT}`,
];

/** Text that was read one character per byte, as the UTF-8 it is. */
const utf8 = (text: string) => Buffer.from(text, 'latin1').toString('utf8');

/** The bytes of a patch read by {@link readCommitChanges}. */
export function patchBytes(patch: string): Buffer {
  return Buffer.from(patch, 'latin1');
}

const HUNK = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;

/**
 * One file's patch, as git prints it, without what a rebase changes although the change is the
 * same: where the hunks are in the file (their line numbers), the contents' hashes (the `index`
 * line) and how alike a renamed file is to the old one. A binary file keeps its `index` line:
 * the hashes are all a patch says of its contents. Lines of the file never start a line of a
 * patch, so nothing of the contents is touched.
 */
export function comparablePatch(patch: string): string {
  const lines = patch.split('\n');
  const binary = lines.some((line) => line.startsWith('Binary files ') || line === 'GIT binary patch');
  const kept: string[] = [];
  for (const line of lines) {
    if (line.startsWith('index ') && !binary) continue;
    if (line.startsWith('similarity index ') || line.startsWith('dissimilarity index ')) continue;
    kept.push(line.startsWith('@@ -') ? line.replace(HUNK, '@@') : line);
  }
  return kept.join('\n');
}

/** A patch of several files, one piece per `diff --git` line. */
function splitFiles(patch: string): string[] {
  const starts: number[] = [];
  for (const match of patch.matchAll(/^diff --git /gm)) starts.push(match.index);
  return starts.map((start, index) => patch.slice(start, starts[index + 1]));
}

/**
 * Parses the output of {@link readCommitChanges}'s git command, read one character per byte.
 * The files and the pieces of the patch come in the same order; a file that became a link (or a
 * link a file, or either a submodule) has two pieces, its removal and its creation.
 */
export function parseCommitChanges(stdout: string): CommitChanges[] {
  const marks = [...stdout.matchAll(RECORD)];
  return marks.map((mark, index) => {
    const sha = mark[1]!;
    const body = stdout.slice(mark.index + mark[0].length, marks[index + 1]?.index);
    const authorEnd = body.indexOf('\0');
    const messageEnd = body.indexOf('\0', authorEnd + 1);
    if (authorEnd < 0 || messageEnd < 0) throw new Error(`Lanefold could not read the changes of ${sha}.`);
    // What ends the header differs with `-z`: the files start at the first record.
    const rest = body.slice(messageEnd + 1).replace(/^[\0\n]+/, '');
    const cut = rest.indexOf('\0\0');
    const listed = parseRawNumstat(utf8(cut < 0 ? rest : rest.slice(0, cut + 1)));
    const pieces = cut < 0 ? [] : splitFiles(rest.slice(cut + 2));
    let next = 0;
    const files = listed.map((file): FileChange => {
      const count = file.status === 'T' ? 2 : 1;
      const patch = pieces.slice(next, next + count).join('');
      next += count;
      return { file, patch: comparablePatch(patch) };
    });
    if (next !== pieces.length) throw new Error(`Lanefold could not tell the files ${sha} changed apart.`);
    return {
      sha,
      author: utf8(body.slice(0, authorEnd)),
      message: utf8(body.slice(authorEnd + 1, messageEnd)).replace(/\n+$/, ''),
      files,
    };
  });
}

/**
 * What each of `shas` (full hashes) changed, in that order, read by one git process: it prints
 * every commit's whole patch, so many large commits are better asked for a few at a time.
 */
export async function readCommitChanges(
  repo: Repository,
  shas: readonly string[],
  options: { readonly signal?: AbortSignal; readonly label?: string } = {},
): Promise<CommitChanges[]> {
  if (shas.length === 0) return [];
  for (const sha of shas) if (!isObjectId(sha)) throw new Error(`Not a commit hash: ${String(sha)}.`);
  const { stdout } = await repo.gitBuffer(ARGS, {
    stdin: `${shas.join('\n')}\n`,
    readOnly: true,
    background: true,
    label: options.label ?? 'Changes of commits',
    signal: options.signal,
  });
  return parseCommitChanges(stdout.toString('latin1'));
}

/** What `sha` changed in the file at `path` (its path after the commit, or before for a deleted file), if anything. */
export async function readFileChange(
  repo: Repository,
  sha: string,
  path: string,
  options: { readonly signal?: AbortSignal } = {},
): Promise<FileChange | undefined> {
  const [commit] = await readCommitChanges(repo, [sha], { ...options, label: 'A commit’s change to a file' });
  return commit?.files.find((change) => change.file.path === path);
}
