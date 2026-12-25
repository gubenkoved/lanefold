import type { StashEntry } from '../../shared/models';
import type { Repository } from './repository';

const STASH_FORMAT = '%H%x00%P%x00%ct%x00%gs';

/** Splits a stash's reflog subject ("On main: message", "WIP on main: 1a2b3c4 subject"). */
export function parseStashSubject(subject: string): {
  message: string;
  generated: boolean;
  branch?: string;
} {
  const match = /^(WIP on|On) (.*?): ([\s\S]*)$/.exec(subject);
  if (!match) return { message: subject, generated: false };
  const branch = match[2] === '(no branch)' ? undefined : match[2];
  return { message: match[3]!, generated: match[1] === 'WIP on', branch };
}

/** Parses `git stash list -z --format=%H%x00%P%x00%ct%x00%gs`, newest first. */
export function parseStashList(stdout: string): StashEntry[] {
  const fields = stdout.split('\0');
  const entries: StashEntry[] = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const sha = fields[i]!.trim();
    if (!sha) break;
    const parents = fields[i + 1]!.split(' ').filter(Boolean);
    const subject = fields[i + 3]!;
    entries.push({
      index: entries.length,
      sha,
      subject,
      ...parseStashSubject(subject),
      base: parents[0] ?? '',
      untracked: parents.length > 2,
      time: Number(fields[i + 2]) || 0,
    });
  }
  return entries;
}

export async function readStashList(repo: Repository): Promise<StashEntry[]> {
  const result = await repo.git(['stash', 'list', '-z', `--format=${STASH_FORMAT}`], {
    readOnly: true,
    background: true,
    label: 'Stash list',
    okExitCodes: [0, 128],
  });
  if (result.exitCode === 0) return parseStashList(result.stdout);
  // The last stash went away while git was listing (a pop or drop running alongside).
  if (/refs\/stash/.test(result.stderr) && !(await stashTop(repo))) return [];
  throw new Error(result.stderr.trim() || 'git stash list failed');
}

/** The newest stash (refs/stash), if any. */
export async function stashTop(repo: Repository): Promise<string | undefined> {
  const result = await repo.git(['rev-parse', '-q', '--verify', 'refs/stash'], {
    readOnly: true,
    background: true,
    label: 'Newest stash',
    okExitCodes: [0, 1, 128],
  });
  return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
}

/**
 * The files a stash touches: those it changes, in the working tree or in what was staged, and
 * the untracked files it holds. Bringing it back writes these. A renamed file counts as its two
 * paths, unless asked to be `counted` as the one file that git's status makes of it.
 */
export async function readStashPaths(
  repo: Repository,
  stash: Pick<StashEntry, 'sha' | 'base' | 'untracked'>,
  counted = false,
): Promise<{ readonly changed: string[]; readonly untracked: string[] }> {
  const options = { readOnly: true, background: true, label: 'Files of a stash' } as const;
  const names = (stdout: string) => stdout.split('\0').filter(Boolean);
  const diff = (to: string) =>
    repo.git(['diff', '--name-only', '-z', ...(counted ? [] : ['--no-renames']), stash.base, to], options);
  const [worktree, index, untracked] = await Promise.all([
    diff(stash.sha),
    diff(`${stash.sha}^2`),
    stash.untracked ? readStashUntracked(repo, stash.sha) : [],
  ]);
  return { changed: [...new Set([...names(worktree.stdout), ...names(index.stdout)])], untracked };
}

/** The untracked files a stash holds (its third parent's files): none, for most stashes. */
export async function readStashUntracked(repo: Repository, sha: string): Promise<string[]> {
  const result = await repo.git(['ls-tree', '-r', '-z', '--name-only', `${sha}^3`], {
    readOnly: true,
    background: true,
    label: 'Files of a stash',
    okExitCodes: [0, 128],
  });
  return result.exitCode === 0 ? result.stdout.split('\0').filter(Boolean) : [];
}

/**
 * Puts a stash back on the list, above the `below` oldest stashes there (on top when that is
 * not known). git only ever adds on top: the stashes that belong above it leave the list first
 * and go back on it after, in their order (whatever fails on the way, they go back).
 */
export async function restoreStash(
  repo: Repository,
  stash: { readonly sha: string; readonly subject: string; readonly below?: number },
  label: string,
): Promise<void> {
  const list = await readStashList(repo);
  const above = stash.below === undefined ? [] : list.slice(0, Math.max(0, list.length - stash.below));
  const store = (entry: { readonly sha: string; readonly subject: string }) =>
    repo.git(['stash', 'store', '-m', entry.subject, entry.sha], { label });
  const taken: StashEntry[] = [];
  let failure: unknown;
  try {
    for (const entry of above) {
      // Only while the list is still as it was read: a stash made meanwhile stays on top.
      if ((await stashAt(repo, 0)) !== entry.sha) break;
      await repo.git(['stash', 'drop', '-q', 'stash@{0}'], { label });
      taken.push(entry);
    }
    await store(stash);
  } catch (error) {
    failure = error;
  }
  for (const entry of taken.reverse()) {
    try {
      await store(entry);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
}

/** The commit `stash@{index}` names right now, if there is one. */
export async function stashAt(repo: Repository, index: number): Promise<string | undefined> {
  const result = await repo.git(['rev-parse', '-q', '--verify', `refs/stash@{${index}}`], {
    readOnly: true,
    background: true,
    label: 'Stash entry',
    okExitCodes: [0, 1, 128],
  });
  return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
}
