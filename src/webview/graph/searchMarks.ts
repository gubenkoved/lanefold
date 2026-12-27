import type { CommitMeta, SearchQuery } from '../../shared/models';
import {
  searchMatcher,
  type CommitMatch,
  type MarkedText,
  type SearchMatcher,
  type Span,
} from '../../shared/searchMatch';
import type { HostRpc } from '../bridge/host';
import { CommitLoader } from './commitLoader';

/** Commits per request, and where git reads what they changed, which takes it far longer. */
const BATCH = 100;
const CHANGED_BATCH = 20;
const SETTLE_MS = 70;
/** Commits whose matches are remembered. */
const CACHE_LIMIT = 10_000;

/** The commits a search found, and where in each. */
export interface FoundCommits {
  readonly shas: ReadonlySet<string>;
  readonly marks: SearchMarks;
}

/**
 * Where a search matched the commits it found: the matcher marks what the log has of them, and the
 * rest (words further down the description, files, changed lines) is read from git for the rows on
 * screen, and remembered: commits do not change.
 */
export class SearchMarks {
  readonly matcher: SearchMatcher;
  private readonly known = new Map<string, CommitMatch>();
  private readonly loader: CommitLoader;
  private readonly listeners = new Set<() => void>();
  /** What the rows and the details want, as last asked. */
  private rows: readonly string[] = [];
  private detail: { readonly repoId: string; readonly sha: string } | undefined;
  private wanted = '';
  /** The repository a row's commit is read from. */
  private repoOf: (sha: string) => string | undefined = () => undefined;

  constructor(
    private readonly query: SearchQuery & { readonly hash?: string },
    private readonly rpc: HostRpc,
  ) {
    this.matcher = searchMatcher(query);
    this.loader = new CommitLoader(
      (sha) => this.known.has(sha),
      (shas, signal) => this.read(shas, signal),
      { batch: this.matcher.changes.length ? CHANGED_BATCH : BATCH, settleMs: SETTLE_MS },
    );
  }

  /** What git was asked about a commit, once it is known. */
  of(sha: string): CommitMatch | undefined {
    return this.known.get(sha);
  }

  /** Whether a row has to ask git where its commit matches: what it shows does not tell it all. */
  asks(meta: CommitMeta): boolean {
    if (this.matcher.changes.length || this.matcher.paths.length) return true;
    return this.matcher.needsDescription(meta.subject);
  }

  /** Has it read for the rows on screen, nearest first, each from its repository. */
  want(shas: readonly string[], repoOf: (sha: string) => string | undefined): void {
    this.rows = shas;
    this.repoOf = repoOf;
    this.ask();
  }

  /** The same for the commit the details show (undefined: none), where they need git for it. */
  wantDetail(commit: { readonly repoId: string; readonly sha: string } | undefined): void {
    this.detail = this.matcher.changes.length ? commit : undefined;
    this.ask();
  }

  /** Stops reading, until something is wanted again. */
  stop(): void {
    this.rows = [];
    this.detail = undefined;
    this.ask();
  }

  private ask(): void {
    const shas = this.detail === undefined ? this.rows : [this.detail.sha, ...this.rows];
    // Asked anew for the same commits, those that failed would be read again and again.
    const wanted = shas.join();
    if (wanted === this.wanted) return;
    this.wanted = wanted;
    this.loader.want(shas);
  }

  /** Calls `listener` when more is known; returns how to stop. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private async read(shas: readonly string[], signal: AbortSignal): Promise<void> {
    const byRepo = new Map<string, string[]>();
    for (const sha of shas) {
      const repoId = sha === this.detail?.sha ? this.detail.repoId : this.repoOf(sha);
      if (repoId === undefined) continue;
      const list = byRepo.get(repoId);
      if (list) list.push(sha);
      else byRepo.set(repoId, [sha]);
    }
    const { query } = this;
    await Promise.all(
      [...byRepo].map(async ([repoId, list]) => {
        // A repository that fails leaves its commits without: the others' still show.
        const found = await this.rpc
          .call('log.matches', { repoId, shas: list, query }, { signal })
          .catch(() => []);
        if (found.length === 0) return;
        for (const match of found) this.known.set(match.sha, match);
        while (this.known.size > CACHE_LIMIT) this.known.delete(this.known.keys().next().value as string);
        for (const listener of [...this.listeners]) listener();
      }),
    );
  }
}

/** Something a row quotes after its subject: a match in what the row itself does not show. */
export interface RowQuote extends MarkedText {
  readonly icon: string;
  /** Where the words are from, in words. */
  readonly place: string;
  /** Words after the quote ("and 2 more"). */
  readonly rest?: string;
  /** Code, in the editor's type. */
  readonly code?: boolean;
}

/** What a row shows of a commit besides its subject, which it needs not quote. */
export interface RowShows {
  /** The author's name (not the avatar alone). */
  readonly author: boolean;
  readonly sha: boolean;
}

const quote = (icon: string, place: string, text: string, marks: readonly Span[]): RowQuote => ({
  icon,
  place,
  text,
  marks,
});

/** The matches a commit's row does not show by itself, what was asked for most closely first. */
export function rowQuotes(marks: SearchMarks, meta: CommitMeta, shows: RowShows): RowQuote[] {
  const { matcher } = marks;
  const match = marks.of(meta.sha);
  const quotes: RowQuote[] = [];
  const line = match?.changed?.[0];
  if (line)
    quotes.push({
      ...line.line,
      icon: 'diff-single',
      place: `${line.added ? 'Added' : 'Removed'} line in ${line.path}`,
      code: true,
    });
  const files = match?.files;
  if (files)
    quotes.push({
      ...quote('file', files.count === 1 ? 'File' : 'Files', files.first, matcher.path(files.first)),
      rest: files.count > 1 ? `and ${(files.count - 1).toLocaleString()} more` : undefined,
    });
  if (match?.description && matcher.needsDescription(meta.subject))
    quotes.push({ ...match.description, icon: 'note', place: 'Description' });
  const author = matcher.author(meta.author, meta.authorEmail);
  if (author.name.length > 0) {
    if (!shows.author) quotes.push(quote('person', 'Author', meta.author, author.name));
  } else if (author.email.length > 0)
    quotes.push(quote('mail', 'Author’s email', meta.authorEmail, author.email));
  const hash = shows.sha ? [] : matcher.hash(meta.sha);
  if (hash.length > 0)
    quotes.push(quote('git-commit', 'Hash', meta.sha.slice(0, Math.max(8, hash[0]![1])), hash));
  return quotes;
}
