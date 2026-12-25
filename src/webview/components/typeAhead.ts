/** Letters typed longer apart than this start anew. */
const PAUSE_MS = 800;

/** What was typed into a list lately, and when. */
export interface Typed {
  readonly letters: string;
  readonly at: number;
}

/**
 * What is typed once `key` is pressed at `at` (ms), or undefined when the key does not type here: it
 * is not a character, or a space that starts nothing (which presses the entry instead).
 */
export function typeLetter(typed: Typed | undefined, key: string, at: number): Typed | undefined {
  if ([...key].length !== 1) return undefined;
  const before = typed && at - typed.at <= PAUSE_MS ? typed.letters : '';
  if (key === ' ' && !before) return undefined;
  return { letters: before + key.toLowerCase(), at };
}

/**
 * The entry that typing `letters` goes to: the next one that starts with them, from the `active` one
 * on and around the end. A letter that starts the search, or the same one again, goes past the
 * active entry; further letters can also stay on it. Undefined: nothing starts so.
 */
export function entryStartingWith(
  labels: readonly (string | undefined)[],
  letters: string,
  active: number,
): number | undefined {
  const [first = ''] = letters;
  const repeated = [...letters].every((letter) => letter === first);
  const start = repeated ? first : letters;
  for (let step = 0; step < labels.length; step++) {
    const index = (Math.max(active + (repeated ? 1 : 0), 0) + step) % labels.length;
    if (labels[index]?.toLowerCase().startsWith(start)) return index;
  }
  return undefined;
}
