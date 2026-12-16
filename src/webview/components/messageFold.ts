/**
 * Where a long commit message folds: only where it would push what follows it (the files, say)
 * out of view. A message that fits with them shows whole.
 */

/** Lines a folded message always keeps, however short the pane. */
export const MIN_LINES = 6;
/** A fold that would hide fewer lines than this hides none: the message shows whole. */
export const MIN_HIDDEN = 3;
/**
 * Room kept below the message for what follows it, in lines of the message: eight file rows of
 * 24px and their heading, at the 18px lines of a 12px message.
 */
export const KEEP_LINES = 14;

export interface FoldSizes {
  /** Height the frame may fill: the visible height of the pane it scrolls in. */
  readonly view: number;
  /** The frame's content above the message's text. */
  readonly before: number;
  /** The frame's content below the message's text, the Show more line left out. */
  readonly after: number;
  /** Height of the Show more line. */
  readonly toggle: number;
  /** Height of one line of the message. */
  readonly line: number;
  /** Height of the whole text, wrapped lines included. */
  readonly full: number;
}

/** The height the folded text keeps (whole lines), or undefined when it shows whole. */
export function foldHeight({ view, before, after, toggle, line, full }: FoldSizes): number | undefined {
  if (!(line > 0)) return undefined;
  const room = view - before - Math.min(after, KEEP_LINES * line) - toggle;
  const kept = Math.max(MIN_LINES, Math.floor(room / line)) * line;
  return full - kept >= MIN_HIDDEN * line ? kept : undefined;
}

/** How many lines a fold to `height` hides. */
export function hiddenLines(full: number, height: number, line: number): number {
  return Math.max(0, Math.round((full - height) / line));
}
