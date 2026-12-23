import { StringDecoder } from 'node:string_decoder';
import type { ViewConfig } from '../../shared/models';
import { filePaths, revisions } from '../git/args';
import { GitError } from '../git/errors';
import type { Repository } from '../repo/repository';
import type { ViewStarts } from './revList';

/*
 * A file's history across renames. A path-limited log stops at the commit that gave the file its
 * name, and `git log --follow` cannot stand in for it: it follows one file through one line of
 * commits and does not keep the graph connected. So `--follow` is only asked which names the
 * file had, and the log is then limited to all of them (see `revListArgs`).
 */

/** Starts each commit's line in the output: no status or path does. */
const COMMIT_MARK = '\x01';
/** Earlier names followed at most: a file is renamed a few times, not dozens. */
const MAX_NAMES = 32;
/** Histories whose names are remembered, per repository. */
const REMEMBERED = 100;

/**
 * `git log --follow` for the names a file had: what each commit did to the file, under the name
 * it had there (`--name-status`), from the newest commit back. `merges` shows merge commits too,
 * against each of their parents (`-m`): a plain log shows nothing for them.
 */
export function followArgs(revs: readonly string[], path: string, merges = false): string[] {
  return [
    'log',
    '--follow',
    ...(merges ? ['-m'] : []),
    '--name-status',
    '-z',
    `--format=${COMMIT_MARK}%H`,
    ...revs,
    ...filePaths(path),
  ];
}

/**
 * Reads the output of {@link followArgs} as it arrives: NUL-separated commits (marked), statuses
 * and paths, two paths after a rename or copy. It keeps the name git follows, which changes at
 * each rename, and stops (`stopped`) where there is nothing more to learn.
 */
export class FollowParser {
  /** The earlier names found, the latest first (never the path asked for). */
  readonly names: string[] = [];
  /** The file's name in the commits being read. */
  current: string;
  /**
   * Why reading can stop: the path is a folder (its files are listed, not it); the file started
   * as a copy of another, which stays what it is (git would go on with that one's history); or
   * the file had more names than are followed.
   */
  stopped: 'folder' | 'copy' | 'limit' | undefined;
  /** The oldest commit read so far added the file: its history starts there. */
  created = false;
  /** Some commit changed the file, under any of its names. */
  seen = false;
  /** The oldest commit read so far that changed the file. */
  lastCommit: string | undefined;

  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  private commit: string | undefined;
  private status = '';
  private paths: string[] = [];
  private wanted = 0;

  constructor(private readonly path: string) {
    this.current = path;
  }

  push(chunk: Buffer): void {
    this.pending += this.decoder.write(chunk);
    let start = 0;
    for (let end; !this.stopped && (end = this.pending.indexOf('\0', start)) >= 0; start = end + 1)
      this.token(this.pending.slice(start, end));
    this.pending = this.pending.slice(start);
  }

  private token(text: string): void {
    if (this.wanted > 0) {
      this.paths.push(text);
      if (--this.wanted === 0) this.entry();
    } else if (text.startsWith(COMMIT_MARK)) {
      this.commit = text.slice(COMMIT_MARK.length).trim();
    } else {
      // A commit's first status comes after a line break.
      this.status = text.trim();
      this.paths = [];
      this.wanted = this.status === '' ? 0 : /^[RC]/.test(this.status) ? 2 : 1;
    }
  }

  private entry(): void {
    const kind = this.status[0];
    if (kind === 'R' || kind === 'C') {
      const [from, to] = this.paths as [string, string];
      if (to !== this.current) return;
      if (kind === 'C') this.stopped = 'copy';
      else this.renamedFrom(from);
      return;
    }
    const path = this.paths[0]!;
    if (path === this.current) {
      this.seen = true;
      this.created = kind === 'A';
      this.lastCommit = this.commit;
    } else if (path.startsWith(`${this.current}/`)) this.stopped = 'folder';
  }

  private renamedFrom(name: string): void {
    this.seen = true;
    this.created = false;
    this.lastCommit = this.commit;
    this.current = name;
    if (name !== this.path && !this.names.includes(name)) this.names.push(name);
    if (this.names.length >= MAX_NAMES) this.stopped = 'limit';
  }
}

/** Runs one `git log --follow` into `parser`, stopping git as soon as the parser has enough. */
async function follow(
  repo: Repository,
  { args, stdin }: ViewStarts,
  parser: FollowParser,
  merges: boolean,
  signal: AbortSignal | undefined,
): Promise<void> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await repo.gitStream(
      followArgs(args, parser.current, merges),
      (chunk) => {
        parser.push(chunk);
        if (parser.stopped) cancel();
      },
      {
        readOnly: true,
        background: true,
        label: 'Earlier names of a file',
        signal: controller.signal,
        stdin,
      },
    );
  } catch (error) {
    // Stopped here on purpose: what was read is all there is to know.
    const stoppedHere = parser.stopped && !signal?.aborted;
    if (!(stoppedHere && error instanceof GitError && error.kind === 'cancelled')) throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

/**
 * The names the file at `path` had before, the latest first, in the commits `starts` reach (none
 * for a folder). One pass of `git log --follow` finds the renames ordinary commits made. Where
 * that ends without the commit that added the file, a merge renamed it (resolving a conflict,
 * say): `mayExist` allows a second pass, from there back, that looks at merges too. The file's
 * line is followed and no other: a file that took one of its old names later is not.
 */
export async function readEarlierNames(
  repo: Repository,
  starts: ViewStarts,
  path: string,
  options: { readonly mayExist?: boolean; readonly signal?: AbortSignal } = {},
): Promise<string[]> {
  const parser = new FollowParser(path);
  await follow(repo, starts, parser, false, options.signal);
  if (!parser.stopped && !parser.created && (parser.seen || options.mayExist)) {
    const from = parser.lastCommit ? { args: revisions(parser.lastCommit) } : starts;
    await follow(repo, from, parser, true, options.signal);
  }
  return parser.stopped === 'folder' ? [] : parser.names;
}

/** Whether `path` is a file or a folder in the commit `rev` ('unknown': it is not there). */
export async function pathKind(
  repo: Repository,
  rev: string,
  path: string,
): Promise<'file' | 'folder' | 'unknown'> {
  try {
    const { stdout } = await repo.git(['ls-tree', '-z', ...revisions(rev), ...filePaths(path)], {
      readOnly: true,
      background: true,
      label: 'File or folder',
    });
    const type = /^\d+ (\w+) /.exec(stdout)?.[1];
    return type === 'tree' ? 'folder' : type ? 'file' : 'unknown';
  } catch {
    // No such commit (a branch without commits yet, a pattern for a scope): git will tell.
    return 'unknown';
  }
}

/** A commit a view's history starts from, to look a path up in (HEAD where it shows several). */
export function viewTip(view: ViewConfig): string {
  const named = view.scope.type === 'refs' ? view.scope.refs.find((ref) => !/[*?]/.test(ref)) : undefined;
  return named ?? 'HEAD';
}

/**
 * The earlier names of the files whose history a repository's views follow, remembered: a view
 * that reloads opens with them at once, and git looks for them again only once the repository
 * changed.
 */
export class EarlierNames {
  private readonly known = new Map<string, { readonly names: readonly string[]; readonly epoch: number }>();
  private epoch = 0;

  constructor(private readonly repo: Repository) {}

  /** The repository changed: what is remembered holds until git has looked again. */
  changed(): void {
    this.epoch++;
  }

  private key({ args, stdin = '' }: ViewStarts, path: string): string {
    return [path, ...args, stdin].join('\0');
  }

  /**
   * What is remembered for the file of a view whose history starts at `starts`, and whether
   * nothing changed since git read it.
   */
  recall(starts: ViewStarts | undefined, path: string): { names: readonly string[]; fresh: boolean } {
    // Nothing to show: nothing to look for either.
    if (!starts) return { names: [], fresh: true };
    const known = this.known.get(this.key(starts, path));
    return { names: known?.names ?? [], fresh: known?.epoch === this.epoch };
  }

  /** Has git find them (see {@link readEarlierNames}), and remembers them. */
  async read(
    starts: ViewStarts | undefined,
    path: string,
    options: { readonly mayExist?: boolean; readonly signal?: AbortSignal } = {},
  ): Promise<readonly string[]> {
    if (!starts) return [];
    const epoch = this.epoch;
    const names = await readEarlierNames(this.repo, starts, path, options);
    const key = this.key(starts, path);
    // Read again, a history is the newest remembered.
    this.known.delete(key);
    this.known.set(key, { names, epoch });
    if (this.known.size > REMEMBERED) this.known.delete(this.known.keys().next().value as string);
    return names;
  }
}
