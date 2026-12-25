/*
 * Checks for the values a webview sends with a request. They arrive as JSON from another
 * process: a value of the wrong type fails here, with a plain message, instead of reaching git.
 */

import { LOOK_SETTINGS, LOOK_VALUES, type LookSetting } from '../../shared/models';
import { isObjectId } from '../../shared/oid';
import { assertRevision, validateRefName } from '../git/args';
import { isFilePath } from '../repo/lineStaging';

/** A count from 1 to `max` (fractions round down); `fallback` when none was given. */
export function checkCount(value: unknown, max: number, fallback = max): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || Number.isNaN(value)) throw new Error(`Not a count: ${String(value)}.`);
  return Math.min(max, Math.max(1, Math.floor(value)));
}

/** A revision (an object name, a ref name, `a...b`), never one git would read as an option. */
export function checkRev(value: unknown): string {
  if (typeof value !== 'string') throw new Error(`Not a revision: ${String(value)}.`);
  return assertRevision(value);
}

/** A branch or tag name as git accepts one: never a revision expression, nor an option. */
export function checkRefName(value: unknown): string {
  if (typeof value !== 'string' || validateRefName(value) !== undefined)
    throw new Error(`Not a branch or tag name: ${String(value)}.`);
  return value;
}

/** Text someone typed (what to look for), `max` characters of it at most. */
export function checkText(value: unknown, max: number): string {
  if (typeof value !== 'string') throw new Error(`Not text: ${String(value)}.`);
  return value.slice(0, max);
}

/** A full object ID (a commit's hash, as git prints it). */
export function checkObjectId(value: unknown): string {
  if (!isObjectId(value)) throw new Error(`Not an object ID: ${String(value)}.`);
  return value;
}

/** Full object IDs, `max` of them at most (they go to git on its standard input, a line each). */
export function checkObjectIds(value: unknown, max: number): readonly string[] {
  if (!Array.isArray(value) || !value.every(isObjectId)) throw new Error('Not a list of object IDs.');
  if (value.length > max) throw new Error(`Too many object IDs: ${value.length} (${max} at most).`);
  return value;
}

/** What a rewrite replayed a branch onto, and the commit it made: two full object IDs, or nothing. */
export function checkRewriteTarget(value: unknown): { sha: string; tip: string } | undefined {
  if (value === undefined || value === null) return undefined;
  const { sha, tip } = value as { sha?: unknown; tip?: unknown };
  return { sha: checkObjectId(sha), tip: checkObjectId(tip) };
}

/**
 * The ref whose reflog is asked for: HEAD when none was given, else a local or remote branch by
 * its full name (never anything git would read as an option, or as another kind of ref).
 */
export function checkReflogRef(value: unknown): string {
  if (value === undefined || value === null || value === 'HEAD') return 'HEAD';
  const name = typeof value === 'string' ? /^refs\/(?:heads|remotes)\/(.+)$/s.exec(value)?.[1] : undefined;
  if (name === undefined || validateRefName(name) !== undefined)
    throw new Error(`Not a branch: ${String(value)}.`);
  return value as string;
}

/** One of `allowed`; `fallback` when none was given. */
export function checkOneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  if (value === undefined || value === null) return fallback;
  if (!allowed.includes(value as T)) throw new Error(`Not one of ${allowed.join(', ')}: ${String(value)}.`);
  return value as T;
}

/** A setting the webview may write, and a value it can have. */
export function checkLook(setting: unknown, value: unknown): readonly [LookSetting, string] {
  const name = LOOK_SETTINGS.find((candidate) => candidate === setting);
  if (!name) throw new Error(`Not a setting Lanefold changes: ${String(setting)}.`);
  const values: readonly string[] = LOOK_VALUES[name];
  if (typeof value !== 'string' || !values.includes(value))
    throw new Error(`Not one of ${values.join(', ')}: ${String(value)}.`);
  return [name, value];
}

/** File paths as git lists them (see {@link isFilePath}). */
export function checkFilePaths(value: unknown): readonly string[] {
  if (!Array.isArray(value) || !value.every(isFilePath)) throw new Error('Not a list of file paths.');
  return value;
}

/** A web page's address: http or https only (never a file, a command or a script). */
export function checkWebUrl(value: unknown): string {
  let url: URL | undefined;
  try {
    url = typeof value === 'string' ? new URL(value) : undefined;
  } catch {
    url = undefined;
  }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:'))
    throw new Error(`Not a web address: ${String(value)}.`);
  return value as string;
}
