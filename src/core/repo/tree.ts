/** A commit's tree, read as it is browsed: one folder at a time, and searched in one pass. */

import type { TreeEntry, TreeMatches } from '../../shared/models';
import { revisions } from '../git/args';
import { GitError } from '../git/errors';
import { parseTree, parseTreeEntry } from '../parsers/tree';
import type { Repository } from './repository';

/** Files a search lists at most: beyond that, a longer name finds what is looked for. */
export const TREE_MATCH_LIMIT = 500;

/**
 * The entries of one folder: `tree` is a commit (its top folder) or a folder's own tree, as an
 * entry of the folder above names it. Never more than that folder is read, however large the
 * repository.
 */
export async function listTree(repo: Repository, tree: string, signal?: AbortSignal): Promise<TreeEntry[]> {
  const { stdout } = await repo.git(['ls-tree', '-z', ...revisions(tree)], {
    readOnly: true,
    background: true,
    label: 'List a folder',
    signal,
  });
  return parseTree(stdout);
}

/**
 * The files of a commit whose name holds `query`, anywhere in its tree, whatever the case of the
 * letters; with a “/” in it, the query is looked for in the whole path instead. One recursive
 * listing is read as it comes, and stopped once `limit` files are found and one more is
 * (`truncated` says so). Aborting `signal` stops it (and throws).
 */
export async function findInTree(
  repo: Repository,
  commit: string,
  query: string,
  limit = TREE_MATCH_LIMIT,
  signal?: AbortSignal,
): Promise<TreeMatches> {
  const needle = query.trim().toLowerCase();
  if (needle === '') return { entries: [], truncated: false };
  const inPath = needle.includes('/');
  const entries: TreeEntry[] = [];
  let truncated = false;
  const enough = new AbortController();
  const decoder = new TextDecoder('utf-8');
  /** The start of a record whose end has not come yet. */
  let pending: Buffer | undefined;
  const take = (record: Buffer): void => {
    const entry = parseTreeEntry(decoder.decode(record));
    if (!entry) return;
    const text = inPath ? entry.path : entry.path.slice(entry.path.lastIndexOf('/') + 1);
    if (!text.toLowerCase().includes(needle)) return;
    if (entries.length < limit) entries.push(entry);
    else {
      truncated = true;
      enough.abort();
    }
  };
  try {
    await repo.gitStream(
      ['ls-tree', '-r', '-z', ...revisions(commit)],
      (chunk) => {
        if (truncated) return;
        const data = pending ? Buffer.concat([pending, chunk]) : chunk;
        let start = 0;
        for (let end = data.indexOf(0); end >= 0 && !truncated; end = data.indexOf(0, start)) {
          take(data.subarray(start, end));
          start = end + 1;
        }
        pending = start < data.length ? Buffer.from(data.subarray(start)) : undefined;
      },
      {
        readOnly: true,
        background: true,
        label: 'Find files',
        signal: signal ? AbortSignal.any([signal, enough.signal]) : enough.signal,
      },
    );
  } catch (error) {
    // Stopped here, with as many files as are listed: that is no failure.
    if (!(truncated && !signal?.aborted && error instanceof GitError && error.kind === 'cancelled'))
      throw error;
  }
  return { entries, truncated };
}
