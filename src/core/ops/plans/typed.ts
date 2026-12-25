/*
 * The plan of a git command typed in the Git Console: the one command, as typed, with Lanefold's
 * safety net around it and no terminal behind it.
 */

import type { Operation } from '../../../shared/operations';
import { formatCommand, redactCredentials } from '../../../shared/shell';
import type { PlanBuilder } from '../planner';

/**
 * What git prints where a typed command would open an editor (in plain ASCII: a shell echoes
 * it). The console has no terminal to open one in, and taking the text git offers unseen would
 * not be what was asked for.
 */
export const NO_EDITOR =
  'lanefold: The Git Console has no editor to open. Give the message on the command line (-m), or use the button Lanefold has for this.';
export const NO_SEQUENCE_EDITOR =
  'lanefold: The Git Console has no editor to arrange commits in. Arrange them in the history editor of Lanefold instead (Rebase Interactively).';

/**
 * Environment that makes git stop with those words instead of opening an editor. The texts are
 * in variables, so the shell git runs the "editor" with never parses them.
 */
export const NO_EDITOR_ENV: Readonly<Record<string, string>> = {
  GIT_EDITOR: 'echo "$LANEFOLD_NO_EDITOR" >&2; false',
  GIT_SEQUENCE_EDITOR: 'echo "$LANEFOLD_NO_SEQUENCE_EDITOR" >&2; false',
  LANEFOLD_NO_EDITOR: NO_EDITOR,
  LANEFOLD_NO_SEQUENCE_EDITOR: NO_SEQUENCE_EDITOR,
};

const MAX_TITLE = 72;

/** A typed command as its title: the journal, Undo and the console's messages name it so. */
export function typedTitle(args: readonly string[]): string {
  const command = redactCredentials(formatCommand(args));
  return command.length > MAX_TITLE ? `${command.slice(0, MAX_TITLE - 1)}…` : command;
}

export function planRunGit(op: Extract<Operation, { kind: 'runGit' }>, b: PlanBuilder): string {
  const args: unknown = op.args;
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string' && !arg.includes('\0'))) {
    b.block('This is not a git command Lanefold can run.', { final: true });
    return 'git';
  }
  const typed = args as string[];
  if (typed.length === 0) {
    b.block('Type a git command to run.', { missing: true });
    return 'git';
  }
  b.command(
    [...typed],
    'Run the command as it was typed. Undo does not reach what it changes elsewhere: a remote, another folder, git’s settings.',
  );
  // Whatever it does: the uncommitted changes are saved first, and what it did to them is
  // compared afterwards (a command that changed nothing leaves nothing to undo).
  b.snapshot = true;
  b.exactUndo = true;
  b.undo = { takes: 'part', text: 'Undo takes back what it changes in this repository' };
  b.env = { ...NO_EDITOR_ENV };
  return typedTitle(typed);
}
