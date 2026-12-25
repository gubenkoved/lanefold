/*
 * The conflicts still marked in files, looked for before they are staged as resolved: `git add`
 * takes them as they are, and the markers go into the commit.
 */

import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConflictsLeft } from '../../shared/operations';
import type { Repository } from './repository';

/** How long git's conflict markers are, unless the `conflict-marker-size` attribute says otherwise. */
const MARKER_SIZE = 7;
/** Git takes a file with a NUL this near its start for binary, and marks nothing in it. */
const BINARY_HEAD = 8000;
/** A marker is at the start of its line: no more than this is kept of a line read in parts. */
const LINE_HEAD = 1000;

/**
 * Counts the conflicts marked in lines given one after another. A conflict is a whole set: a
 * start, a middle and an end of one length, in this order (a line of `=======` may well be a
 * heading's underline). Markers longer than `size` count too: git makes them longer where
 * conflicts are nested, and the ones inside another are part of it.
 */
export function conflictCounter(size = MARKER_SIZE): { add(line: string): void; readonly count: number } {
  /** The sets begun, by the length of their markers. */
  const open = new Map<number, { readonly at: number; middle: boolean }>();
  /** Where the conflicts counted so far start. */
  let found: number[] = [];
  let at = 0;
  return {
    add(line) {
      at++;
      const run = /^(?:<+|=+|>+)(?=\s|$)/.exec(line)?.[0];
      if (!run || run.length < size) return;
      const set = open.get(run.length);
      if (run[0] === '<') open.set(run.length, { at, middle: false });
      else if (run[0] === '=') {
        if (set) set.middle = true;
      } else if (set?.middle) {
        open.delete(run.length);
        found = [...found.filter((start) => start < set.at), set.at];
      }
    },
    get count() {
      return found.length;
    },
  };
}

/** What is known of the conflicts in a file: how many are marked, and whether it is binary. */
export interface Marked {
  readonly conflicts: number;
  readonly binary: boolean;
}

const NONE: Marked = { conflicts: 0, binary: false };
const BINARY: Marked = { conflicts: 0, binary: true };

/** The conflicts marked in a file (none in one that is binary, deleted or not a file). */
async function markedInFile(file: string, size: number): Promise<Marked> {
  if (!(await lstat(file).catch(() => undefined))?.isFile()) return NONE;
  return markedIn(createReadStream(file, { encoding: 'latin1' }) as AsyncIterable<string>, size);
}

/** The conflicts marked in a text given in parts, so that a large one is never in memory as a whole. */
export async function markedIn(
  chunks: AsyncIterable<string> | Iterable<string>,
  size: number,
): Promise<Marked> {
  const counter = conflictCounter(size);
  let rest = '';
  let first = true;
  for await (const chunk of chunks) {
    if (first && chunk.slice(0, BINARY_HEAD).includes('\0')) return BINARY;
    first = false;
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!.slice(0, LINE_HEAD);
    for (const line of lines) counter.add(line);
  }
  counter.add(rest);
  return { conflicts: counter.count, binary: false };
}

/** How long the conflict markers of each file are. */
export async function markerSizes(repo: Repository, files: readonly string[]): Promise<number[]> {
  // "<path> NUL <attribute> NUL <value> NUL", in the order asked for.
  const { stdout } = await repo.git(['check-attr', '-z', '--stdin', 'conflict-marker-size'], {
    readOnly: true,
    background: true,
    label: 'Conflict markers',
    stdin: files.map((path) => `${path}\0`).join(''),
  });
  const fields = stdout.split('\0');
  return files.map((_, index) => Number(fields[index * 3 + 2]) || MARKER_SIZE);
}

/** How many files are read at once. */
const AT_ONCE = 32;

/** The conflicts marked in each file, as it is on disk. */
export async function markedInFiles(repo: Repository, files: readonly string[]): Promise<Marked[]> {
  if (files.length === 0) return [];
  const sizes = await markerSizes(repo, files);
  const marked: Marked[] = [];
  for (let start = 0; start < files.length; start += AT_ONCE)
    marked.push(
      ...(await Promise.all(
        files
          .slice(start, start + AT_ONCE)
          .map((path, index) => markedInFile(join(repo.root, path), sizes[start + index]!)),
      )),
    );
  return marked;
}

/** The files among `files` that still have conflicts marked, with how many. */
export async function conflictsLeft(
  repo: Repository,
  files: readonly string[],
): Promise<readonly ConflictsLeft[]> {
  const marked = await markedInFiles(repo, files);
  return files
    .map((path, index) => ({ path, conflicts: marked[index]!.conflicts }))
    .filter(({ conflicts }) => conflicts > 0);
}
