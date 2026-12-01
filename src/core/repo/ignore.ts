/*
 * The repository's ignore files: where they are, and adding rules to them.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { appendIgnorePatterns, type IgnoreScope } from '../../shared/ignore';
import type { Repository } from './repository';

/** The ignore file at the repository's root: its rules are committed, and so are everyone's. */
export const GITIGNORE = '.gitignore';

/** An ignore file: where it is on disk, and what it is called in messages. */
export interface IgnoreFile {
  readonly path: string;
  readonly name: string;
}

/**
 * The ignore file of a scope: `.gitignore` at the root of the working tree, or `info/exclude`
 * in the git dir (the shared one: in a linked worktree or a submodule, that is not `.git`).
 */
export function ignoreFile(repo: Repository, scope: IgnoreScope): IgnoreFile {
  return scope === 'local'
    ? { path: repo.gitPath('info/exclude'), name: '.git/info/exclude' }
    : { path: join(repo.root, GITIGNORE), name: GITIGNORE };
}

/**
 * The file's bytes as text, one character per byte: whatever its encoding, what is not touched
 * is written back as it was.
 */
async function readBytes(path: string): Promise<string> {
  try {
    return (await readFile(path)).toString('latin1');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

/** A pattern as the bytes git reads (UTF-8), one character per byte. */
const asBytes = (pattern: string) => Buffer.from(pattern, 'utf8').toString('latin1');

/** Those of `patterns` an ignore file does not have yet (see {@link addIgnorePatterns}). */
export async function missingIgnorePatterns(
  repo: Repository,
  scope: IgnoreScope,
  patterns: readonly string[],
): Promise<string[]> {
  const text = await readBytes(ignoreFile(repo, scope).path);
  const { added } = appendIgnorePatterns(text, patterns.map(asBytes));
  return patterns.filter((pattern) => added.includes(asBytes(pattern)));
}

/**
 * Adds rules to an ignore file, creating it if need be; returns those it added (the file had
 * the others already, and is not written when it had them all).
 */
export async function addIgnorePatterns(
  repo: Repository,
  scope: IgnoreScope,
  patterns: readonly string[],
): Promise<string[]> {
  const { path } = ignoreFile(repo, scope);
  const { text, added } = appendIgnorePatterns(await readBytes(path), patterns.map(asBytes));
  if (added.length === 0) return [];
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, Buffer.from(text, 'latin1'));
  return patterns.filter((pattern) => added.includes(asBytes(pattern)));
}
