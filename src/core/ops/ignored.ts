import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { filePaths, revisions } from '../git/args';
import type { Repository } from '../repo/repository';

const options = { readOnly: true, background: true } as const;

export function isRegularFile(repo: Repository, path: string): boolean {
  return lstatSync(join(repo.root, path), { throwIfNoEntry: false })?.isFile() ?? false;
}

/** Paths in the destination but missing from the tracked working tree. Comparing to
 * HEAD alone misses staged deletions, even for a hard reset to HEAD itself. */
export async function incomingPaths(repo: Repository, target: string): Promise<string[]> {
  const { stdout } = await repo.git(
    [
      'diff',
      '--no-ext-diff',
      '--name-only',
      '--no-renames',
      '--diff-filter=D',
      '-z',
      ...revisions(target),
      '--',
    ],
    options,
  );
  return stdout.split('\0').filter(Boolean);
}

export function ignoredInWay(repo: Repository, incoming: readonly string[]): Promise<string[]> {
  return filesInWay(repo, incoming, 'ignored');
}

/**
 * A new path can replace an untracked or ignored file, a link or file above it, or a folder
 * containing ignored files. Stop at the first non-directory, never following links.
 * Git checks the ignore rules (including nested ignore files) and excludes tracked paths.
 */
export async function filesInWay(
  repo: Repository,
  incoming: readonly string[],
  kind: 'ignored' | 'untracked',
): Promise<string[]> {
  const candidates = new Set<string>();
  const folders = new Map<string, boolean>();
  for (const added of incoming) {
    if (!added) continue;
    let path = '';
    for (const part of added.split('/')) {
      path = path ? path + '/' + part : part;
      if (!folders.has(path)) {
        const entry = lstatSync(join(repo.root, path), { throwIfNoEntry: false });
        folders.set(path, !!entry?.isDirectory());
        if (entry && (!entry.isDirectory() || path === added)) candidates.add(path);
      }
      if (!folders.get(path)) break;
    }
  }
  const paths = [...candidates];
  const matches: string[] = [];
  // Ask for individual files, even inside ignored folders. Collapsing directories
  // can lose the path we need to show (or fail on a nested pathspec).
  const args = [
    'ls-files',
    '--others',
    ...(kind === 'ignored' ? ['--ignored'] : []),
    '--exclude-standard',
    '-z',
  ];
  // ls-files has no --pathspec-from-file. Bound the command line for large switches.
  for (let start = 0; start < paths.length;) {
    let end = start;
    let length = 0;
    while (end < paths.length && length < 8000) length += paths[end++]!.length + 1;
    const result = await repo.git([...args, ...filePaths(...paths.slice(start, end))], options);
    for (const path of result.stdout.split('\0')) if (path) matches.push(path);
    start = end;
  }
  return matches;
}
