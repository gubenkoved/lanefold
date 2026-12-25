import { describe, expect, it } from 'vitest';
import { conflictCounter } from '../../src/core/repo/conflictMarkers';

/** How many conflicts are marked in these lines. */
function count(lines: readonly string[], size?: number): number {
  const counter = conflictCounter(size);
  for (const line of lines) counter.add(line);
  return counter.count;
}

const conflict = (size = 7) => [
  `${'<'.repeat(size)} HEAD`,
  'ours',
  '='.repeat(size),
  'theirs',
  `${'>'.repeat(size)} feature`,
];

describe('conflicts marked in a file', () => {
  it('are whole sets of a start, a middle and an end', () => {
    expect(count(['one', 'two'])).toBe(0);
    expect(count(conflict())).toBe(1);
    expect(count([...conflict(), 'between', ...conflict()])).toBe(2);
    // With the common version between them (merge.conflictStyle diff3), and CRLF line ends.
    expect(count(['<<<<<<< HEAD', 'a', '||||||| 1234567', 'b', '=======', 'c', '>>>>>>> x'])).toBe(1);
    expect(count(conflict().map((line) => `${line}\r`))).toBe(1);
    // Without names.
    expect(count(['<<<<<<<', '=======', '>>>>>>>'])).toBe(1);
  });

  it('are not the lines of a text that only look like one of them', () => {
    // A heading's underline, a quoted mail, a part of a conflict, the parts in another order.
    expect(count(['Title', '=======', 'Text'])).toBe(0);
    expect(count(['>>>>>>> a quote of a quote', '=======', '<<<<<<<'])).toBe(0);
    expect(count(['<<<<<<< HEAD', 'ours', '>>>>>>> feature'])).toBe(0);
    expect(count(['=======', 'theirs', '>>>>>>> feature'])).toBe(0);
    // Not at the start of the line, or running into other text.
    expect(count(conflict().map((line) => ` ${line}`))).toBe(0);
    expect(count(['<<<<<<<a', '=======', '>>>>>>>b'])).toBe(0);
  });

  it('have markers of the length the file asks for, or longer ones', () => {
    expect(count(conflict(7), 12)).toBe(0);
    expect(count(conflict(12), 12)).toBe(1);
    expect(count(conflict(4), 7)).toBe(0);
    // Git's own are longer where files were renamed to one name.
    expect(count(conflict(8))).toBe(1);
    // The parts of one conflict are of one length: an underline in it is no middle.
    expect(count(['<<<<<<< HEAD', '=========', '>>>>>>> x'])).toBe(0);
  });

  it('are counted once where one is inside another', () => {
    expect(count(['<<<<<<< HEAD', ...conflict(9), '=======', 'theirs', '>>>>>>> x'])).toBe(1);
    // The outer one is not whole: the inner one is what is left.
    expect(count(['<<<<<<< HEAD', ...conflict(9)])).toBe(1);
  });
});
