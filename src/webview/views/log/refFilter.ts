import type { RefInfo } from '../../../shared/models';

/*
 * How branches and tags are found by what is typed of their names, in the branches pane and in the
 * Branches view alike: by all the words, in any order ("rack view" finds "feature/rack-view").
 */

/** The words typed, in lower case. */
export const wordsOf = (text: string) => text.trim().toLowerCase().split(/\s+/).filter(Boolean);

/**
 * How well a name fits what was typed, best first: it is just that, starts with it, has a part
 * that does (after a "/", then after a "-"), or has it anywhere.
 */
function rank(name: string, word: string): number {
  if (name === word) return 0;
  if (name.startsWith(word)) return 1;
  if (name.includes(`/${word}`)) return 2;
  return name.includes(`-${word}`) || name.includes(`_${word}`) ? 3 : 4;
}

/**
 * How well a branch or tag fits the `words` (at least one), the lower the better; undefined when
 * it lacks one of them. `full` is its name after its remote's, which may be typed as well: what is
 * found by the remote's name only comes after the rest.
 */
export function fitOf(words: readonly string[], name: string, full = name): number | undefined {
  const [own, whole] = [name.toLowerCase(), full.toLowerCase()];
  if (!words.every((word) => whole.includes(word))) return undefined;
  const best = rank(own, words[0]!);
  return words.every((word) => own.includes(word)) ? best : 5 + Math.min(best, rank(whole, words[0]!));
}

/**
 * The refs of a section that have all the words, the best matches first: only so many are listed,
 * and "master" must not be behind every "fix-…-to-master". Those that match as well as each other
 * stay in the section's order. `labelOf` is the name the section shows (without the remote).
 */
export function matchingRefs(
  refs: readonly RefInfo[],
  words: readonly string[],
  labelOf: (ref: RefInfo) => string,
): RefInfo[] {
  return refs
    .flatMap((ref) => {
      const fit = fitOf(words, labelOf(ref), ref.short);
      return fit === undefined ? [] : [{ ref, fit }];
    })
    .sort((a, b) => a.fit - b.fit)
    .map(({ ref }) => ref);
}
