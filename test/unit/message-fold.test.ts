import { describe, expect, it } from 'vitest';
import {
  foldHeight,
  hiddenLines,
  KEEP_LINES,
  MIN_HIDDEN,
  MIN_LINES,
} from '../../src/webview/components/messageFold';

const LINE = 20;
/** A 700px pane, 150px of header above the message, a line for Show more. */
const sizes = (full: number, after: number, view = 700) => ({
  view,
  before: 150,
  after,
  toggle: 30,
  line: LINE,
  full: full * LINE,
});

describe('foldHeight', () => {
  it('shows a message whole when it fits with what follows', () => {
    expect(foldHeight(sizes(12, 200))).toBeUndefined();
  });

  it('folds where what follows would be pushed out of view, at a whole line', () => {
    // 700 - 150 - 200 - 30 = 320: 16 lines.
    expect(foldHeight(sizes(48, 200))).toBe(16 * LINE);
  });

  it('keeps room for at most so much of what follows: a long file list does not squeeze it', () => {
    const kept = foldHeight(sizes(200, 5000))!;
    expect(kept).toBe(Math.floor((700 - 150 - KEEP_LINES * LINE - 30) / LINE) * LINE);
    // Fewer files leave the message more.
    expect(foldHeight(sizes(200, 60))!).toBeGreaterThan(kept);
  });

  it('never folds below a few lines, however short the pane', () => {
    expect(foldHeight(sizes(100, 200, 300))).toBe(MIN_LINES * LINE);
  });

  it('does not fold away just a line or two: then the whole message shows', () => {
    // Room for 16 lines.
    expect(foldHeight(sizes(16 + MIN_HIDDEN - 1, 200))).toBeUndefined();
    expect(foldHeight(sizes(16 + MIN_HIDDEN, 200))).toBe(16 * LINE);
  });

  it('does not fold without a line height to go by', () => {
    expect(foldHeight({ ...sizes(100, 200), line: Number.NaN })).toBeUndefined();
  });
});

describe('hiddenLines', () => {
  it('counts the lines a fold hides', () => {
    expect(hiddenLines(48 * LINE, 16 * LINE, LINE)).toBe(32);
    expect(hiddenLines(10 * LINE, 16 * LINE, LINE)).toBe(0);
  });
});
