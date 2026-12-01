/** Parsing of `git ls-tree -z` output: the entries of a folder, or (with `-r`) every file under it. */

import type { TreeEntry, TreeEntryKind } from '../../shared/models';

/** What an entry is, from its mode: git knows folders, links to commits, symbolic links and files. */
function kindOf(mode: string): TreeEntryKind {
  if (mode === '040000' || mode === '40000') return 'folder';
  if (mode === '160000') return 'submodule';
  if (mode === '120000') return 'symlink';
  return 'file';
}

/**
 * One record, "<mode> <type> <object>\t<path>" (its end, a NUL, already cut off): the path is
 * everything after the first tab, as it is (git does not quote names with `-z`).
 */
export function parseTreeEntry(record: string): TreeEntry | undefined {
  const tab = record.indexOf('\t');
  if (tab < 0) return undefined;
  const [mode, , oid] = record.slice(0, tab).split(' ');
  const path = record.slice(tab + 1);
  if (!mode || !oid || path === '') return undefined;
  const kind = kindOf(mode);
  return { path, kind, oid, ...(kind === 'file' && mode === '100755' ? { executable: true } : {}) };
}

/** The entries `git ls-tree -z` lists, in git's order. */
export function parseTree(output: string): TreeEntry[] {
  const entries: TreeEntry[] = [];
  for (const record of output.split('\0')) {
    const entry = record && parseTreeEntry(record);
    if (entry) entries.push(entry);
  }
  return entries;
}
