import { describe, expect, it } from 'vitest';
import type { DiffLine } from '../../src/shared/hunks';
import { whitespaceChanges } from '../../src/webview/views/log/diffWhitespace';

const removed = (text: string, cr = false): DiffLine => ({ kind: 'removed', text, cr });
const added = (text: string, cr = false): DiffLine => ({ kind: 'added', text, cr });

describe('inline diff whitespace markers', () => {
  it('marks just the changed gaps, even when earlier gaps move the offsets', () => {
    const changes = whitespaceChanges([removed('  a b  c'), added('\ta   b  c ')]);
    expect(changes.get(0)?.gaps).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 4 },
    ]);
    expect(changes.get(1)?.gaps).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 5 },
      { start: 9, end: 10 },
    ]);
  });

  it('marks an inserted or deleted gap only where there are characters to mark', () => {
    const changes = whitespaceChanges([removed('x = 1'), added('x= 1'), added('x  = 1')]);
    expect([...changes.keys()]).toEqual([0]);
    expect(changes.get(0)?.gaps).toEqual([{ start: 1, end: 2 }]);
  });

  it('pairs repeated lines in order within the same replacement', () => {
    const changes = whitespaceChanges([removed(' a'), removed('a '), added('  a'), added('a  ')]);
    expect(changes.get(2)?.gaps).toEqual([{ start: 0, end: 2 }]);
    expect(changes.get(3)?.gaps).toEqual([{ start: 1, end: 3 }]);
    expect(whitespaceChanges([removed(' a'), { kind: 'context', text: 'other' }, added('  a')]).size).toBe(0);
  });

  it('leaves different code and literal marker characters alone', () => {
    expect(whitespaceChanges([removed(' a → b'), added(' a → c')]).size).toBe(0);
    expect(whitespaceChanges([removed('a\u00a0b'), added('a b')]).size).toBe(0);
  });

  it('reports the line ending only when it changes', () => {
    const changes = whitespaceChanges([removed('  ok', true), added('  ok')]);
    expect(changes.get(0)).toEqual({ gaps: [], ending: 'CRLF' });
    expect(changes.get(1)).toEqual({ gaps: [], ending: 'LF' });
    expect(whitespaceChanges([removed(' a', true), added('  a', true)]).get(1)?.ending).toBeUndefined();
  });

  it('keeps a long run of spaces in one range', () => {
    const changes = whitespaceChanges([removed(''), added(' '.repeat(100000))]);
    expect(changes.get(1)?.gaps).toEqual([{ start: 0, end: 100000 }]);
  });
});
