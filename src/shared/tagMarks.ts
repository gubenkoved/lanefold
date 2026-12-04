/**
 * What a tag's pill and row show of the remotes (see `RefInfo.remotes`): nothing for a tag the
 * remotes have, as most are; a mark for one made here and not pushed, or one a remote has another
 * of (it was moved, here or there).
 */

import type { RefInfo } from './models';

/**
 * A tag here that no remote whose tags are known has (none of theirs has its name): made here,
 * and not pushed. False while no remote's tags are known.
 */
export function tagOnlyHere(ref: RefInfo): boolean {
  const remotes = ref.remotes && Object.values(ref.remotes);
  return !!remotes && remotes.length > 0 && remotes.every((has) => has === 'none');
}

/** The remotes that have another tag of a tag's name (it was moved, here or there). */
export function tagDiffersOn(ref: RefInfo): string[] {
  return Object.entries(ref.remotes ?? {}).flatMap(([remote, has]) => (has === 'other' ? [remote] : []));
}

/** "a", "a and b", "a, b and c". */
export function names(items: readonly string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** A tag's mark, with what it means; undefined for a tag the remotes have (or none's are known). */
export function tagMark(
  ref: RefInfo,
): { readonly kind: 'onlyHere' | 'differs'; readonly title: string } | undefined {
  const differs = tagDiffersOn(ref);
  if (differs.length > 0)
    return {
      kind: 'differs',
      title: `${names(differs)} ${differs.length === 1 ? 'has' : 'have'} another ${ref.short}`,
    };
  if (!tagOnlyHere(ref)) return undefined;
  const remotes = Object.keys(ref.remotes ?? {});
  return {
    kind: 'onlyHere',
    title:
      remotes.length === 1
        ? `Only here: not on ${remotes[0]} yet`
        : `Only here: on none of ${names(remotes)}`,
  };
}
