/*
 * How git is set to pull: the settings a plain `git pull` reads to choose between a rebase, a
 * merge and moving forward only.
 */

import type { PullMode } from '../../shared/operations';
import type { Repository } from './repository';

/** A pull's mode as git's settings have it, and the setting that says so. */
export interface ConfiguredPull {
  readonly mode: PullMode;
  /** The setting that decides (“pull.rebase”, “branch.main.rebase”, “pull.ff”). */
  readonly setting: string;
}

export interface PullSettings {
  /** What a pull that names no mode does; undefined when git has no setting for it. */
  readonly configured?: ConfiguredPull;
  /** `pull.ff` is `only`: git merges nothing a fast-forward cannot bring in, unless told to. */
  readonly ffOnly: boolean;
}

/** An empty value is a boolean that is off, as git reads it. */
const OFF = new Set(['false', 'no', 'off', '0', '']);
const ON = new Set(['true', 'yes', 'on', '1']);
/** The kinds of rebase `pull.rebase` can ask for: each of them is a rebase here. */
const REBASES = new Set(['merges', 'm', 'interactive', 'i', 'preserve', 'p']);

/**
 * {@link PullSettings} of `branch` from `git config -z --get-regexp` output (the last value of
 * a key wins), as git itself resolves them: `pull.ff=only` first (since git 2.34 it wins over a
 * rebase that is only configured), then the branch's own `branch.<name>.rebase`, then
 * `pull.rebase`. A value git would not understand decides nothing.
 */
export function parsePullSettings(output: string, branch: string): PullSettings {
  const values = new Map<string, string>();
  for (const record of output.split('\0')) {
    if (!record) continue;
    const newline = record.indexOf('\n');
    // A key without a value is a boolean that is on. (git prints the section and the variable
    // in lower case, and a branch's name as it is.)
    values.set(
      newline < 0 ? record : record.slice(0, newline),
      newline < 0 ? 'true' : record.slice(newline + 1).trim(),
    );
  }
  const ffOnly = values.get('pull.ff') === 'only';
  if (ffOnly) return { configured: { mode: 'ff-only', setting: 'pull.ff' }, ffOnly };
  for (const setting of [`branch.${branch}.rebase`, 'pull.rebase']) {
    const value = values.get(setting);
    if (value === undefined) continue;
    if (OFF.has(value.toLowerCase())) return { configured: { mode: 'merge', setting }, ffOnly };
    if (ON.has(value.toLowerCase()) || REBASES.has(value))
      return { configured: { mode: 'rebase', setting }, ffOnly };
  }
  return { ffOnly };
}

/** How git is set to pull into `branch` (see {@link parsePullSettings}). */
export async function readPullSettings(repo: Repository, branch: string): Promise<PullSettings> {
  // Every branch's setting is asked for and this branch's picked out: a name is no pattern.
  const result = await repo.git(
    ['config', '-z', '--get-regexp', '^(pull\\.(rebase|ff)|branch\\..*\\.rebase)$'],
    {
      readOnly: true,
      background: true,
      label: 'Pull settings',
      // 1: none of them is set.
      okExitCodes: [0, 1],
    },
  );
  return parsePullSettings(result.stdout, branch);
}
