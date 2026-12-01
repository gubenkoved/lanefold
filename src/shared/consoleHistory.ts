/**
 * The git commands a person typed in a repository's Git Console, oldest first: what ↑ and ↓ walk
 * through there. They are offered again, never run unasked.
 */

import { redactCredentials } from './shell';

/** Where a repository's typed commands are stored (the host keeps them per workspace). */
export const consoleHistoryKey = (repoId: string): string => `console:${repoId}`;

const MAX_COMMANDS = 100;
/** Longer than anyone types: a line that long was pasted, and is not worth keeping. */
const MAX_LENGTH = 2000;

/** A stored value as a history: whatever is not as expected is left out. */
export function parseConsoleHistory(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((command): command is string => typeof command === 'string' && command.trim() !== '')
    .slice(-MAX_COMMANDS);
}

/**
 * The history after a command ran. One typed again moves to the end rather than being listed
 * twice. A command with a password or token in a URL is not kept: a history is no place for one.
 */
export function rememberCommand(history: readonly string[], typed: string): readonly string[] {
  const command = typed.trim();
  if (command === '' || command.length > MAX_LENGTH || redactCredentials(command) !== command) return history;
  return [...history.filter((earlier) => earlier !== command), command].slice(-MAX_COMMANDS);
}

/** Where ↑ and ↓ are in a history: `index` counts from the newest (0), -1 is the line being typed. */
export interface HistoryWalk {
  readonly index: number;
  /** What was being typed when the walk started: ↓ past the newest brings it back. */
  readonly draft: string;
}

export const NO_WALK: HistoryWalk = { index: -1, draft: '' };

/**
 * One step up (older) or down (newer) through the history from where `walk` is, with `text` in
 * the input now. Returns where that leads and what the input shows there; undefined at either end.
 */
export function walkHistory(
  history: readonly string[],
  walk: HistoryWalk,
  text: string,
  direction: 'older' | 'newer',
): { readonly walk: HistoryWalk; readonly text: string } | undefined {
  const index = walk.index + (direction === 'older' ? 1 : -1);
  if (index >= history.length || index < -1) return undefined;
  const draft = walk.index === -1 ? text : walk.draft;
  return {
    walk: { index, draft },
    text: index === -1 ? draft : history[history.length - 1 - index]!,
  };
}
