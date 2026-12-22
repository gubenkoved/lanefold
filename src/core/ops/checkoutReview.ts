import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isUtf8 } from 'node:buffer';
import type { CheckoutChoice, CheckoutFile, CheckoutReview, JournalEntry } from '../../shared/operations';
import { filePaths } from '../git/args';
import type { Repository } from '../repo/repository';
import { readStashList } from '../repo/stash';
import { isRegularFile } from './ignored';
import { conflictedPaths } from './opState';
import { readWorkState, sameWorkState } from './snapshot';

const read = { readOnly: true, background: true, label: 'Compare saved files' } as const;
interface Blob {
  mode: string;
  oid: string;
  size: number;
}

/** Both the mode and object must match. Never offer to write through links or replace directories. */
export async function regularBlobs(repo: Repository, tree: string, paths: readonly string[]) {
  const { stdout } = await repo.git(['ls-tree', '-r', '-l', '-z', tree, ...filePaths(...paths)], read);
  const blobs = new Map<string, Blob>();
  for (const row of stdout.split('\0')) {
    const match = /^(100644|100755) blob ([a-f0-9]+) +(\d+)\t([\s\S]+)$/.exec(row);
    if (match) blobs.set(match[4]!, { mode: match[1]!, oid: match[2]!, size: Number(match[3]) });
  }
  return blobs;
}

function identical(a: Blob, b: Blob) {
  return a.mode === b.mode && a.oid === b.oid;
}

/** Check the newly made stash against the actual files we snapshotted, before switching. */
export async function savedDifferences(
  repo: Repository,
  stash: string,
  snapshot: string,
  paths: readonly string[],
  target: string,
) {
  const [saved, original, destination] = await Promise.all([
    regularBlobs(repo, stash + '^3', paths),
    regularBlobs(repo, snapshot, paths),
    regularBlobs(repo, target, paths),
  ]);
  return paths.filter((path) => {
    const a = saved.get(path),
      b = original.get(path),
      c = destination.get(path);
    if (!a || !b || !c || !identical(a, b))
      throw new Error('The saved copies could not be verified. Check Stashes before switching.');
    return !identical(a, c);
  });
}

async function text(repo: Repository, blob: Blob) {
  const { stdout } = await repo.gitBuffer(['cat-file', 'blob', blob.oid], read);
  return stdout.includes(0) || !isUtf8(stdout) ? undefined : stdout.toString();
}

export async function compareCheckout(repo: Repository, entry: JournalEntry): Promise<CheckoutReview> {
  const paths = entry.checkoutReview!;
  const stash = entry.stash!.created!;
  const target = entry.after.head!;
  if (!(await readStashList(repo)).some((item) => item.sha === stash))
    throw new Error('The saved stash is no longer available.');
  if ((await conflictedPaths(repo)).length)
    throw new Error('Resolve tracked conflicts first, then compare the saved files from Stashes.');
  const state = await readWorkState(repo);
  const [saved, destination, current, index] = await Promise.all([
    regularBlobs(repo, stash + '^3', paths),
    regularBlobs(repo, target, paths),
    regularBlobs(repo, state.worktree, paths),
    repo.git(['diff', '--cached', '--quiet', target, ...filePaths(...paths)], {
      ...read,
      okExitCodes: [0, 1],
    }),
  ]);
  let budget = 2 * 1024 * 1024;
  const files: CheckoutFile[] = [];
  for (const path of paths) {
    const a = destination.get(path),
      b = saved.get(path),
      c = current.get(path);
    if (!a || !b || !c || index.exitCode || !isRegularFile(repo, path))
      throw new Error(
        `${path} changed after checkout. Your copy remains in Stashes. No files were replaced.`,
      );
    const size = c.size + b.size;
    const preview = size <= Math.min(budget, 256 * 1024);
    if (preview) budget -= size;
    const [left, right] = preview ? await Promise.all([text(repo, c), text(repo, b)]) : [];
    files.push({
      path,
      edited: !identical(a, c),
      destination: left,
      local: right,
      destinationBytes: c.size,
      localBytes: b.size,
    });
  }
  return {
    entryId: entry.id,
    from: entry.before.branch ?? entry.before.head!.slice(0, 8),
    to: entry.after.branch ?? target.slice(0, 8),
    files,
    state,
    separateUndo: !sameWorkState(state, entry.afterFiles),
  };
}

/** Build the expected result in a private index. One worktree-only restore applies
 * all decisions. Undo never adopts unrelated changes observed after that write. */
export async function prepareChoices(
  repo: Repository,
  entry: JournalEntry,
  review: CheckoutReview,
  choices: readonly CheckoutChoice[],
) {
  const paths: string[] = [];
  const updates: string[] = [];
  const saved = await regularBlobs(repo, entry.stash!.created! + '^3', entry.checkoutReview!);
  const destination = await regularBlobs(repo, review.state.worktree, entry.checkoutReview!);
  if (!Array.isArray(choices) || choices.length !== review.files.length)
    throw new Error('Choose a version for every file.');
  for (const [i, file] of review.files.entries()) {
    const choice = choices[i];
    if (!choice || choice.path !== file.path)
      throw new Error('The file list changed. Compare the saved files again.');
    if (choice.take === 'destination') continue;
    const blob = saved.get(file.path)!;
    let { mode, oid } = blob;
    if (
      choice.take === 'combined' &&
      file.destination !== undefined &&
      file.local !== undefined &&
      typeof choice.text === 'string' &&
      !choice.text.includes('\0')
    ) {
      mode = destination.get(file.path)!.mode;
      oid = (await repo.git(['hash-object', '-w', '--stdin'], { stdin: choice.text })).stdout.trim();
    } else if (choice.take !== 'local') throw new Error('Choose a whole file for binary or large files.');
    paths.push(file.path);
    updates.push(`${mode} ${oid}\t${file.path}\0`);
  }
  if (!paths.length) return { paths, afterFiles: review.state };
  const index = join(tmpdir(), `lanefold-${randomUUID()}.index`);
  const env = { GIT_INDEX_FILE: index };
  try {
    await repo.git(['read-tree', review.state.worktree], { env });
    await repo.git(['update-index', '-z', '--index-info'], { env, stdin: updates.join('') });
    const result = await repo.git(['write-tree'], { env });
    return { paths, afterFiles: { index: review.state.index, worktree: result.stdout.trim() } };
  } finally {
    await rm(index, { force: true });
  }
}
