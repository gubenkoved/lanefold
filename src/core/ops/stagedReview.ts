import type { StagingChange } from '../../shared/operations';
import type { Repository } from '../repo/repository';

/** One raw record per path, including modes and full object IDs. Unstaged edits, timestamps
 * and index refreshes are deliberately absent. Without a HEAD, diff uses the empty tree. */
export async function stagedDiff(repo: Repository, head?: string): Promise<Buffer> {
  const { stdout } = await repo.gitBuffer(
    [
      'diff',
      '--cached',
      '--raw',
      '-z',
      '--no-abbrev',
      '--no-renames',
      '--no-ext-diff',
      '--ignore-submodules=none',
      ...(head ? [head] : []),
      '--',
    ],
    { readOnly: true, background: true, label: 'Review staged changes' },
  );
  return stdout;
}

// --raw -z emits alternating metadata and paths. Keep path bytes distinct until display.
function entries(diff: Buffer) {
  const fields = diff.toString('latin1').split('\0');
  const result = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += 2) result.set(fields[i + 1]!, fields[i]!);
  return result;
}

export function stagingChanges(before: Buffer, after: Buffer): StagingChange[] {
  const old = entries(before);
  const next = entries(after);
  const changes: StagingChange[] = [];
  for (const path of new Set([...old.keys(), ...next.keys()])) {
    if (old.get(path) === next.get(path)) continue;
    changes.push({
      path: Buffer.from(path, 'latin1').toString(),
      kind: !next.has(path) ? 'unstaged' : old.has(path) ? 'updated' : 'added',
    });
  }
  return changes;
}
