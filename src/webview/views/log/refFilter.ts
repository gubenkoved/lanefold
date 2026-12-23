import type { RefInfo } from '../../../shared/models';

/**
 * How well a name fits what was typed, best first: it is just that, starts with it, has a part
 * that does (after a "/"), or has it anywhere.
 */
function rank(name: string, needle: string): number {
  if (name === needle) return 0;
  if (name.startsWith(needle)) return 1;
  return name.includes(`/${needle}`) ? 2 : 3;
}

/**
 * The refs of a section that match the filter (`needle`, in lower case), the best matches first:
 * only so many are listed, and "master" must not be behind every "fix-…-to-master". Those that
 * match as well as each other stay in the section's order. `labelOf` is the name the section
 * shows (without the remote, which may be typed all the same).
 */
export function matchingRefs(
  refs: readonly RefInfo[],
  needle: string,
  labelOf: (ref: RefInfo) => string,
): RefInfo[] {
  return refs
    .flatMap((ref) => {
      const full = ref.short.toLowerCase();
      if (!full.includes(needle)) return [];
      return [{ ref, rank: Math.min(rank(full, needle), rank(labelOf(ref).toLowerCase(), needle)) }];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ ref }) => ref);
}
