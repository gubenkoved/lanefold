import { describe, expect, it } from 'vitest';
import {
  consoleHistoryKey,
  NO_WALK,
  parseConsoleHistory,
  rememberCommand,
  walkHistory,
  type HistoryWalk,
} from '../../src/shared/consoleHistory';

describe('the commands typed in a repository’s console', () => {
  it('are kept per repository', () => {
    expect(consoleHistoryKey('/work/aurora')).not.toBe(consoleHistoryKey('/work/nimbus'));
  });

  it('are remembered oldest first, each one once', () => {
    let history: readonly string[] = [];
    for (const command of ['status', 'log -3', '  status  ', 'stash list'])
      history = rememberCommand(history, command);
    // Typed again, a command moves to the end.
    expect(history).toEqual(['log -3', 'status', 'stash list']);
    expect(rememberCommand(history, '   ')).toBe(history);
  });

  it('never keep a password or token written into a URL', () => {
    const history = ['status'];
    expect(rememberCommand(history, 'remote add up https://ann:s3cret@example.com/x.git')).toBe(history);
    expect(rememberCommand(history, 'fetch https://token@example.com/x.git')).toBe(history);
    // A user name for ssh is no secret.
    expect(rememberCommand(history, 'fetch ssh://git@example.com/x.git')).toHaveLength(2);
  });

  it('keep the latest hundred, and no line too long to have been typed', () => {
    let history: readonly string[] = [];
    for (let n = 1; n <= 130; n++) history = rememberCommand(history, `tag v${n}`);
    expect(history).toHaveLength(100);
    expect(history[0]).toBe('tag v31');
    expect(history.at(-1)).toBe('tag v130');
    expect(rememberCommand(history, `commit -m ${'x'.repeat(3000)}`)).toBe(history);
  });

  it('are read back from storage, leaving out what is not a command', () => {
    expect(parseConsoleHistory(['status', 3, '', null, 'log -3', '  '])).toEqual(['status', 'log -3']);
    expect(parseConsoleHistory(undefined)).toEqual([]);
    expect(parseConsoleHistory({ 0: 'status' })).toEqual([]);
    expect(parseConsoleHistory(Array.from({ length: 150 }, (_, n) => `tag v${n}`))).toHaveLength(100);
  });
});

describe('walking the typed commands with ↑ and ↓', () => {
  const history = ['status', 'log -3', 'stash list'];
  /** Presses the keys in turn from the line as typed, and returns what the input shows after each. */
  function press(keys: string, typed = ''): string[] {
    let walk: HistoryWalk = NO_WALK;
    let text = typed;
    const shown: string[] = [];
    for (const key of keys) {
      const step = walkHistory(history, walk, text, key === '↑' ? 'older' : 'newer');
      if (step) ({ walk, text } = step);
      shown.push(text);
    }
    return shown;
  }

  it('goes from the newest to the oldest, and stops there', () => {
    expect(press('↑↑↑↑')).toEqual(['stash list', 'log -3', 'status', 'status']);
  });

  it('comes back down to the line that was being typed', () => {
    expect(press('↑↑↓↓↓', 'comm')).toEqual(['stash list', 'log -3', 'stash list', 'comm', 'comm']);
  });

  it('does nothing without a history, or below the line being typed', () => {
    expect(walkHistory([], NO_WALK, 'x', 'older')).toBeUndefined();
    expect(walkHistory(history, NO_WALK, 'x', 'newer')).toBeUndefined();
  });
});
