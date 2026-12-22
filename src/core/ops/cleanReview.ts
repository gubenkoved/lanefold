import { isUtf8 } from 'node:buffer';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { CleanPreview } from '../../shared/operations';

/** Keep the complete list on the plan, even when only the first entries are shown. */
export interface CleanItem {
  readonly path: string;
  /** Relative file names and empty subfolders. Only present for a collapsed Git directory. */
  readonly children?: readonly string[];
}

/**
 * Git can report just "Would remove build/" even when a new file appeared under it.
 * Inspect only those folders Git would remove wholesale. Read names, never file contents,
 * and treat symlinks as leaves, including links to directories outside the repository.
 */
async function contents(root: string, folder: string): Promise<string[]> {
  let base = root;
  for (const component of folder.slice(0, -1).split('/')) {
    if (!component || component === '..' || component === '.') throw new Error('Invalid clean path');
    base = join(base, component);
    if (!(await lstat(base)).isDirectory()) throw new Error('Clean folder changed');
  }
  const paths: string[] = [];
  const pending = [''];
  while (pending.length) {
    const prefix = pending.pop()!;
    const directory = join(base, prefix);
    // A subfolder may have become a link since we listed its parent.
    if (prefix && !(await lstat(directory)).isDirectory()) throw new Error('Clean folder changed');
    const items = await readdir(directory, { withFileTypes: true, encoding: 'buffer' });
    if (prefix && !items.length) paths.push(prefix);
    for (const item of items) {
      if (!isUtf8(item.name)) throw new Error('Unreadable file name');
      const path = prefix + item.name.toString();
      if (item.isDirectory()) pending.push(path + '/');
      else paths.push(path);
    }
  }
  return paths.sort();
}

export async function inspectClean(root: string, entries: readonly string[]): Promise<CleanItem[]> {
  const items: CleanItem[] = [];
  for (const path of entries) {
    // An undecodable Git path could otherwise refer to a different directory on disk.
    if (path.includes('\uFFFD')) throw new Error('Ambiguous clean path');
    items.push(path.endsWith('/') ? { path, children: await contents(root, path) } : { path });
  }
  return items;
}

/** Bring additions into view even when Git listed their folder beyond the preview limit. */
export function cleanPreview(
  items: readonly CleanItem[],
  limit: number,
  previous?: readonly CleanItem[],
): CleanPreview {
  let shown = items.slice(0, limit);
  const added: string[] = [];
  if (previous) {
    const old = new Set<string>();
    for (const { path, children } of previous) {
      old.add(path);
      for (const name of children ?? []) old.add(path + name);
    }
    const changed: CleanItem[] = [];
    const unchanged: CleanItem[] = [];
    for (const item of items) {
      const { path, children } = item;
      const before = added.length;
      if (children?.length) {
        for (const name of children) if (!old.has(path + name)) added.push(path + name);
      } else if (!old.has(path)) added.push(path);
      (added.length > before ? changed : unchanged).push(item);
    }
    shown = [...changed, ...unchanged].slice(0, limit);
  }
  const folders = shown.flatMap(({ path, children }) => (children ? [{ path, children }] : []));
  return {
    entries: shown.map((item) => item.path),
    total: items.length,
    folders: folders.length ? folders : undefined,
    added: previous ? added : undefined,
  };
}
