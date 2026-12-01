/*
 * What a rebase is set up from, besides what the user picks: the git settings that change what
 * `git rebase` does when no flag says otherwise.
 */

import type { Repository } from '../repo/repository';

/** The `rebase.*` settings that change what a rebase does to the history. */
export interface RebaseConfig {
  /** `rebase.rebaseMerges`: merge commits are made again instead of laid out in a straight line. */
  readonly rebaseMerges: boolean;
  /** `rebase.updateRefs`: branches pointing into the replayed commits move along. */
  readonly updateRefs: boolean;
}

const OFF = new Set(['false', 'no', 'off', '0']);

/** {@link RebaseConfig} from `git config -z --get-regexp` output; the last value of a key wins. */
export function parseRebaseConfig(output: string): RebaseConfig {
  const values = new Map<string, string>();
  for (const record of output.split('\0')) {
    if (!record) continue;
    const newline = record.indexOf('\n');
    // A key without a value is a boolean that is on.
    values.set(
      (newline < 0 ? record : record.slice(0, newline)).toLowerCase(),
      newline < 0
        ? 'true'
        : record
            .slice(newline + 1)
            .trim()
            .toLowerCase(),
    );
  }
  // `rebase.rebaseMerges` also takes a mode ("rebase-cousins"), which keeps the merges too.
  const on = (key: string) => values.has(key) && !OFF.has(values.get(key)!);
  return { rebaseMerges: on('rebase.rebasemerges'), updateRefs: on('rebase.updaterefs') };
}

export async function rebaseConfig(repo: Repository): Promise<RebaseConfig> {
  const result = await repo.git(['config', '-z', '--get-regexp', '^rebase\\.(rebasemerges|updaterefs)$'], {
    readOnly: true,
    background: true,
    label: 'Rebase settings',
    // 1: none of them is set.
    okExitCodes: [0, 1],
  });
  return parseRebaseConfig(result.stdout);
}
