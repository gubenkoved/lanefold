/**
 * Parses `git range-diff --no-patch`: one line per pair of commits, the commits of the first
 * range on the left and those of the second on the right, in the order of the second.
 *
 *     1:  1a2b3c4 = 1:  5d6e7f8 Add the parser        the same message and changes
 *     2:  2b3c4d5 ! 2:  6e7f8a9 Fix the lexer         something differs
 *     3:  3c4d5e6 < -:  ------- Work in progress      only in the first range
 *     -:  ------- > 3:  7f8a9b0 Add tests             only in the second range
 *
 * The numbers are padded on the left once a range has ten commits. The subject is the second
 * commit's, or the first one's where there is no second.
 */

/** How git marks a pair: the same, different, only before, only after. */
export type RangeDiffMark = '=' | '!' | '<' | '>';

export interface RangeDiffPair {
  /** The commit of the first range (undefined: only in the second). */
  readonly old?: string;
  /** The commit of the second range (undefined: only in the first). */
  readonly new?: string;
  readonly mark: RangeDiffMark;
  /** The subject git printed: the second commit's, else the first's. */
  readonly subject: string;
}

const PAIR = /^ *(\d+|-): {2}([0-9a-f]+|-+) ([=!<>]) +(\d+|-): {2}([0-9a-f]+|-+)(?: (.*))?$/;

/**
 * The pairs of a range-diff, in git's order. Hashes are as git printed them (full ones with
 * `--no-abbrev`). Lines that are no pair (the diff between two patches, when git prints it) are
 * skipped.
 */
export function parseRangeDiff(stdout: string): RangeDiffPair[] {
  const pairs: RangeDiffPair[] = [];
  for (const line of stdout.split('\n')) {
    const match = PAIR.exec(line.endsWith('\r') ? line.slice(0, -1) : line);
    if (!match) continue;
    const old = match[1] === '-' ? undefined : match[2]!;
    const now = match[4] === '-' ? undefined : match[5]!;
    if (!old && !now) continue;
    // What is there says more than the mark: a commit alone is only before, or only after.
    const mark = !now ? '<' : !old ? '>' : match[3] === '=' ? '=' : '!';
    pairs.push({ ...(old ? { old } : {}), ...(now ? { new: now } : {}), mark, subject: match[6] ?? '' });
  }
  return pairs;
}
