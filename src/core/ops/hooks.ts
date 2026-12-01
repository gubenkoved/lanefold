/*
 * Commit hooks that refuse a commit. git says nothing of its own when one does: it stops with
 * whatever the hook printed, or with nothing at all. So that a hook did it is worked out here,
 * and said with what it printed.
 */

import { accessSync, constants, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { outputLines, type GitError } from '../git/errors';
import type { Repository } from '../repo/repository';

/** The hooks that can stop `git commit`, in the order git runs them. */
const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg'] as const;
/** `--no-verify` skips the others; this one runs regardless. */
const NEVER_SKIPPED = 'prepare-commit-msg';

/** How much of what a hook printed is kept for the person to read (the Git Console has it all). */
const MAX_LINES = 40;
const MAX_LINE_LENGTH = 400;

export interface HookRefusal {
  /** The hooks that ran and may have refused: git does not tell which one did. */
  readonly hooks: readonly string[];
  /** What was printed, tidied (see {@link hookOutput}); '' when nothing was. */
  readonly output: string;
  /** Committing with hooks skipped would get past it. */
  readonly skippable: boolean;
}

/** Whether git would run the file as a hook: it is there and, where that means something, executable. */
function runs(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== 'win32') accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** The repository's hooks folder: `core.hooksPath` when set, else `hooks` in the git dir. */
async function hooksFolder(repo: Repository): Promise<string> {
  const { stdout } = await repo.git(['rev-parse', '--git-path', 'hooks'], {
    readOnly: true,
    background: true,
    label: 'Hooks folder',
  });
  return resolve(repo.root, stdout.replace(/\r?\n$/, ''));
}

/**
 * What a hook printed, as text to show: colour codes and progress removed, blank lines at the
 * ends dropped, and a long output cut to its first lines (saying how many more there were).
 */
export function hookOutput(printed: string): string {
  const lines = outputLines(
    // eslint-disable-next-line no-control-regex
    printed.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, ''),
  ).map((line) => line.replace(/\s+$/, ''));
  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const shown = lines
    .slice(0, MAX_LINES)
    .map((line) => (line.length > MAX_LINE_LENGTH ? `${line.slice(0, MAX_LINE_LENGTH)}…` : line));
  const more = lines.length - shown.length;
  if (more > 0) shown.push(`… and ${more} more line${more === 1 ? '' : 's'} (the Git Console has them all)`);
  return shown.join('\n');
}

/**
 * Whether a failed `git commit` was refused by a hook, and by which it may have been. git ends
 * with code 1 then, having printed nothing itself: when it stops with 1 for a reason of its own
 * (nothing to commit), it prints the status on stdout, or says that it aborts.
 */
export async function hookRefusal(repo: Repository, error: GitError): Promise<HookRefusal | undefined> {
  if (error.args[0] !== 'commit' || error.exitCode !== 1) return undefined;
  if (error.stdout.trim() !== '' || /^Aborting commit/m.test(error.stderr)) return undefined;
  const skipped = error.args.includes('--no-verify');
  const folder = await hooksFolder(repo);
  const hooks = COMMIT_HOOKS.filter(
    (name) => !(skipped && name !== NEVER_SKIPPED) && runs(join(folder, name)),
  );
  if (hooks.length === 0) return undefined;
  return {
    hooks,
    output: hookOutput(error.stderr),
    skippable: !skipped && hooks.some((name) => name !== NEVER_SKIPPED),
  };
}

/**
 * A refusal in plain words: which hook (or which ones it may have been), and, where the
 * operation has the option (`canSkip`: a commit from the commit box), how to commit regardless.
 */
export function describeHookRefusal(refusal: HookRefusal, canSkip: boolean): string {
  const { hooks } = refusal;
  const who =
    hooks.length === 1
      ? `The ${hooks[0]} hook`
      : `A hook (${hooks.slice(0, -1).join(', ')} or ${hooks[hooks.length - 1]})`;
  const said = refusal.output ? '' : ' It printed nothing.';
  if (!canSkip) return `${who} refused the commit.${said}`;
  return refusal.skippable
    ? `${who} refused the commit.${said} To commit anyway, tick “Skip hooks” under More options.`
    : `${who} refused the commit.${said} “Skip hooks” does not skip that one: it prepares the message.`;
}
