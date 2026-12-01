import { describe, expect, it } from 'vitest';
import {
  NO_REBASE_MEMORY,
  parseRebaseMemory,
  rememberRebase,
  withRemembered,
} from '../../src/shared/rebaseMemory';

describe('what is remembered of rebases', () => {
  it('reads a stored memory, leaving out what is not as expected', () => {
    expect(parseRebaseMemory(undefined)).toEqual(NO_REBASE_MEMORY);
    expect(parseRebaseMemory('nonsense')).toEqual(NO_REBASE_MEMORY);
    expect(
      parseRebaseMemory({
        targets: { topic: 'origin/main', broken: 7, empty: '' },
        options: { updateRefs: true, merges: 'sideways', dates: 'now', signoff: 'yes', prefer: 'branch' },
        execHistory: ['npm test', 3, '', 'make check'],
      }),
    ).toEqual({
      targets: { topic: 'origin/main' },
      options: { updateRefs: true, dates: 'now' },
      execHistory: ['npm test', 'make check'],
    });
  });

  it('remembers where a branch was rebased onto, the options chosen and the command run', () => {
    const first = rememberRebase(NO_REBASE_MEMORY, {
      onto: 'main',
      branch: 'topic',
      exec: ' npm test ',
      options: { updateRefs: true, signoff: true },
    });
    expect(first).toEqual({
      targets: { topic: 'main' },
      options: { updateRefs: true, signoff: true },
      execHistory: ['npm test'],
    });
    // The next one: another target, another command, and the sign-off left alone.
    const second = rememberRebase(first, {
      onto: 'origin/main',
      branch: 'topic',
      exec: 'make check',
      options: { updateRefs: true },
    });
    expect(second).toEqual({
      targets: { topic: 'origin/main' },
      options: { updateRefs: true },
      execHistory: ['make check', 'npm test'],
    });
    // A command run again moves to the front, once.
    expect(rememberRebase(second, { onto: 'main', exec: 'npm test' }).execHistory).toEqual([
      'npm test',
      'make check',
    ]);
  });

  it('keeps the options as they were when a rebase chose none (arranged in the editor)', () => {
    const memory = rememberRebase(NO_REBASE_MEMORY, {
      onto: 'main',
      branch: 'a',
      options: { signoff: true },
    });
    const next = rememberRebase(memory, { onto: 'main', branch: 'b' });
    expect(next.options).toEqual({ signoff: true });
    expect(next.targets).toEqual({ a: 'main', b: 'main' });
    // A detached HEAD has no branch to remember a target for.
    expect(rememberRebase(memory, { onto: 'v1.0' }).targets).toEqual({ a: 'main' });
  });

  it('never remembers where a rebase started or which side won its conflicts', () => {
    const memory = rememberRebase(NO_REBASE_MEMORY, {
      onto: 'main',
      branch: 'topic',
      options: {
        prefer: 'branch',
        start: { kind: 'after', rev: 'x' },
        exec: 'npm test',
        dates: 'author',
      } as never,
    });
    expect(memory.options).toEqual({ dates: 'author' });
  });

  it('gives a rebase the remembered options it does not set itself, and names them', () => {
    const memory = {
      ...NO_REBASE_MEMORY,
      options: { updateRefs: true, signoff: true, merges: 'keep' as const },
    };
    const fresh = withRemembered({ kind: 'rebase', onto: 'main' }, memory);
    expect(fresh.operation).toEqual({
      kind: 'rebase',
      onto: 'main',
      updateRefs: true,
      signoff: true,
      merges: 'keep',
    });
    expect([...fresh.remembered].sort()).toEqual(['merges', 'signoff', 'updateRefs']);
    // What the operation says wins.
    const asked = withRemembered(
      { kind: 'rebase', onto: 'main', updateRefs: false, merges: 'flatten' },
      memory,
    );
    expect(asked.operation).toEqual({
      kind: 'rebase',
      onto: 'main',
      updateRefs: false,
      merges: 'flatten',
      signoff: true,
    });
    expect(asked.remembered).toEqual(['signoff']);
    // Nothing remembered: the operation as it is.
    const operation = { kind: 'rebase', onto: 'main' } as const;
    expect(withRemembered(operation, NO_REBASE_MEMORY)).toEqual({ operation, remembered: [] });
  });
});
