import { StringDecoder } from 'node:string_decoder';
import { unquotePath } from '../../shared/blame';
import type { SearchQuery } from '../../shared/models';
import {
  quoteDescription,
  quoteLine,
  searchMatcher,
  type ChangedLine,
  type CommitMatch,
  type SearchMatcher,
} from '../../shared/searchMatch';
import { pathspecs } from '../git/args';
import type { Repository } from '../repo/repository';

/** What is read of a commit to say where a search matched it. */
export interface SearchedCommit {
  readonly sha: string;
  readonly parents: readonly string[];
  readonly message: string;
}

/** Files whose matching line is told, per commit. */
const LINES_PER_COMMIT = 50;
/** How much of the commits' changes is read for them, at most: a generated file can be huge. */
const READ_LIMIT = 64 * 1024 * 1024;
/** How much of one line is looked at (a minified file is one line). */
const LINE_LIMIT = 64 * 1024;

/**
 * Where commits a search found match it, as far as their rows in the log do not show it: the words
 * of the description, the files, the changed lines. Files are compared with the first parent, as
 * in a commit's details. Reading changed lines takes git far longer than the rest, so it is asked
 * for the commits on screen; `signal` stops it.
 */
export async function readSearchMatches(
  repo: Repository,
  commits: readonly SearchedCommit[],
  query: SearchQuery,
  signal?: AbortSignal,
): Promise<CommitMatch[]> {
  if (commits.length === 0) return [];
  const matcher = searchMatcher(query);
  const [files, changed] = await Promise.all([
    matcher.paths.length ? readFiles(repo, commits, matcher.paths, signal) : undefined,
    matcher.changes.length ? readChangedLines(repo, commits, query, matcher, signal) : undefined,
  ]);
  return commits.map(({ sha, message }) => ({
    sha,
    description: matcher.inMessages ? quoteDescription(message, matcher) : undefined,
    files: files?.get(sha),
    changed: changed?.get(sha),
  }));
}

/** A line per commit for `git diff-tree --stdin`: a merge's names the parent to compare with. */
function input(commits: readonly SearchedCommit[]): string {
  return commits
    .map(({ sha, parents }) => (parents.length > 1 ? `${sha} ${parents[0]}\n` : `${sha}\n`))
    .join('');
}

const COMMIT_LINE = /^([0-9a-f]{40}|[0-9a-f]{64})(?: \(from [0-9a-f]+\))?$/;

async function readFiles(
  repo: Repository,
  commits: readonly SearchedCommit[],
  paths: readonly string[],
  signal: AbortSignal | undefined,
): Promise<ReadonlyMap<string, NonNullable<CommitMatch['files']>>> {
  const { stdout } = await repo.git(
    ['diff-tree', '--stdin', '-r', '--root', '-M', '-z', '--raw', '--no-ext-diff', ...pathspecs(...paths)],
    { stdin: input(commits), readOnly: true, background: true, label: 'Files a search names', signal },
  );
  return parseFiles(stdout);
}

/**
 * Parses `git diff-tree --stdin -z --raw`: a commit's name, then its records
 * (":srcmode dstmode srcsha dstsha STATUS\0path\0[newpath\0]").
 */
export function parseFiles(output: string): Map<string, { first: string; count: number }> {
  const found = new Map<string, { first: string; count: number }>();
  const tokens = output.split('\0');
  let sha: string | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!.replace(/^\n+/, '');
    if (!token.startsWith(':')) {
      sha = COMMIT_LINE.exec(token.trim())?.[1] ?? sha;
      continue;
    }
    // A rename or copy names the old path first.
    i += /^[RC]/.test(token.slice(token.lastIndexOf(' ') + 1)) ? 2 : 1;
    const path = tokens[i];
    if (!sha || path === undefined) continue;
    const files = found.get(sha);
    if (files) files.count++;
    else found.set(sha, { first: path, count: 1 });
  }
  return found;
}

/**
 * The first line that matches of each file the commits changed. One pickaxe term can be
 * passed to git directly. With several, scan one bounded patch stream for all the terms.
 * A file term from a different Boolean branch must not restrict the changed lines.
 */
async function readChangedLines(
  repo: Repository,
  commits: readonly SearchedCommit[],
  query: SearchQuery,
  matcher: SearchMatcher,
  signal: AbortSignal | undefined,
): Promise<ReadonlyMap<string, readonly ChangedLine[]>> {
  const parser = new ChangedLinesParser(matcher);
  const leaves = (query.highlights ?? [query]).filter((leaf) => leaf.changed);
  const paths = leaves.every((leaf) => leaf.paths?.length)
    ? [...new Set(leaves.flatMap((leaf) => leaf.paths!))]
    : [];
  const enough = new AbortController();
  let left = READ_LIMIT;
  try {
    await repo.gitStream(
      [
        'diff-tree',
        '--stdin',
        '-r',
        '--root',
        '-M',
        '-p',
        '--unified=0',
        '--src-prefix=a/',
        '--dst-prefix=b/',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        '--regexp-ignore-case',
        ...(matcher.changes.length === 1 ? [`${query.regex ? '-G' : '-S'}${matcher.changes[0]}`] : []),
        ...pathspecs(...paths),
      ],
      (chunk) => {
        if (left <= 0) return;
        parser.push(chunk);
        left -= chunk.length;
        if (left <= 0) enough.abort();
      },
      {
        stdin: input(commits),
        readOnly: true,
        background: true,
        label: 'Changed lines a search finds',
        signal: signal ? AbortSignal.any([signal, enough.signal]) : enough.signal,
      },
    );
  } catch (error) {
    // Stopped here, having read enough: what was found stands.
    if (!enough.signal.aborted || signal?.aborted) throw error;
  }
  parser.end();
  return parser.found;
}

/** Reads `git diff-tree --stdin -p --unified=0` as it comes, keeping the lines that match only. */
export class ChangedLinesParser {
  readonly found = new Map<string, ChangedLine[]>();
  private readonly decoder = new StringDecoder('utf8');
  /** The line being read, as far as it is kept. */
  private line = '';
  private sha: string | undefined;
  private before: string | undefined;
  private path: string | undefined;
  /** The file's line was found: the rest of it is passed over. */
  private done = false;
  /** Lines the hunk still has, removed and added: what is in them is never a heading. */
  private removed = 0;
  private added = 0;

  constructor(private readonly matcher: SearchMatcher) {}

  push(chunk: Buffer): void {
    const text = this.decoder.write(chunk);
    let from = 0;
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n', from)) {
      this.keep(text, from, end);
      this.read(this.line);
      this.line = '';
      from = end + 1;
    }
    this.keep(text, from, text.length);
  }

  end(): void {
    if (this.line) this.read(this.line);
    this.line = '';
  }

  private keep(text: string, from: number, to: number): void {
    const room = LINE_LIMIT - this.line.length;
    if (room > 0 && to > from) this.line += text.slice(from, Math.min(to, from + room));
  }

  private read(line: string): void {
    const sign = line[0];
    if (sign === '-' && this.removed > 0) {
      this.removed--;
      this.look(line, false);
    } else if (sign === '+' && this.added > 0) {
      this.added--;
      this.look(line, true);
    } else if (this.removed > 0 || this.added > 0) {
      // “\ No newline at end of file”, between the two sides.
    } else if (line.startsWith('@@ ')) {
      const counts = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      this.removed = Number(counts?.[1] ?? 1);
      this.added = Number(counts?.[2] ?? 1);
    } else if (line.startsWith('diff --git ')) {
      this.before = this.path = undefined;
      this.done = false;
    } else if (line.startsWith('--- ')) this.before = pathOf(line);
    // A removed file has no path after the change.
    else if (line.startsWith('+++ ')) this.path = pathOf(line) ?? this.before;
    else this.sha = COMMIT_LINE.exec(line)?.[1] ?? this.sha;
  }

  private look(line: string, added: boolean): void {
    if (this.done || !this.sha || this.path === undefined) return;
    const content = line.slice(1).replace(/\r$/, '');
    const marks = this.matcher.changed(content);
    if (marks.length === 0) return;
    this.done = true;
    let lines = this.found.get(this.sha);
    if (!lines) this.found.set(this.sha, (lines = []));
    if (lines.length < LINES_PER_COMMIT)
      lines.push({ path: this.path, added, line: quoteLine(content, marks) });
  }
}

/** The path in a “--- a/…” or “+++ b/…” line (git ends one with spaces by a tab), or none. */
function pathOf(line: string): string | undefined {
  const name = line.slice(4).replace(/\t$/, '');
  return name === '/dev/null' ? undefined : unquotePath(name).slice(2);
}
