import { describe, expect, it } from 'vitest';
import { entryStartingWith, typeLetter, type Typed } from '../../src/webview/components/typeAhead';

const LABELS = [undefined, 'Open changes', 'Compare', 'Copy hash', undefined, 'Check out', 'Cherry-pick'];
const at = (letters: string, active: number) => LABELS[entryStartingWith(LABELS, letters, active) ?? -1];

describe('the entry that typed letters go to', () => {
  it('is the next one that starts with the letter, and the first one again after the last', () => {
    expect(at('c', -1)).toBe('Compare');
    expect(at('c', 2)).toBe('Copy hash');
    expect(at('cc', 3)).toBe('Check out');
    expect(at('ccc', 5)).toBe('Cherry-pick');
    expect(at('cccc', 6)).toBe('Compare');
  });

  it('stays while further letters still fit, else goes on to one they fit', () => {
    expect(at('co', 2)).toBe('Compare');
    expect(at('cop', 2)).toBe('Copy hash');
    expect(at('che', 5)).toBe('Check out');
    expect(at('cher', 5)).toBe('Cherry-pick');
    expect(at('check o', 5)).toBe('Check out');
  });

  it('is found around the end, the active one last', () => {
    expect(at('o', 5)).toBe('Open changes');
    expect(at('o', 1)).toBe('Open changes');
  });

  it('is none when nothing starts so', () => {
    expect(at('x', 1)).toBeUndefined();
    expect(at('chanel', 5)).toBeUndefined();
    expect(entryStartingWith([], 'a', -1)).toBeUndefined();
  });
});

describe('typed letters', () => {
  const type = (keys: readonly (readonly [string, number])[]) =>
    keys.reduce<Typed | undefined>((typed, [key, time]) => typeLetter(typed, key, time) ?? typed, undefined)
      ?.letters;

  it('add up, whatever their case, and start anew after a pause', () => {
    expect(type([['C', 0], ['h', 300], ['e', 700]])).toBe('che'); // prettier-ignore
    expect(type([['c', 0], ['r', 1000]])).toBe('r'); // prettier-ignore
  });

  it('take a space only after a letter', () => {
    expect(typeLetter(undefined, ' ', 0)).toBeUndefined();
    expect(typeLetter({ letters: 'check', at: 0 }, ' ', 200)?.letters).toBe('check ');
    expect(typeLetter({ letters: 'check', at: 0 }, ' ', 2000)).toBeUndefined();
  });

  it('are not the keys that have names', () => {
    for (const key of ['Enter', 'ArrowDown', 'F2', 'Dead', 'Shift'])
      expect(typeLetter(undefined, key, 0)).toBeUndefined();
  });
});
