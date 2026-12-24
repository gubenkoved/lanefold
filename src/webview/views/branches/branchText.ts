import type { RefInfo } from '../../../shared/models';
import type { BranchFilter, BranchItem, SourceCount, Where } from './branchItems';

/** What the Branches view says of branches, in words. */

export const many = (n: number, one: string, more = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : more}`;
export const branches = (n: number) => many(n, 'branch', 'branches');

export const sourceName = ({ remote }: SourceCount) => remote ?? 'Local';

/** Remotes by name, or how many there are: "origin and fork", "3 remotes". */
export const remotesText = (remotes: readonly string[]) =>
  remotes.length <= 2 ? remotes.join(' and ') : `${remotes.length} remotes`;

/** Where a filter lists branches from: "All sources", "Local, origin", "3 of 6 sources". */
export function whereText({ unchecked, only }: Where, sources: readonly SourceCount[]): string {
  if (only === 'local') return 'Local only';
  // (Only the remotes count for those with no local branch.)
  const all = only ? sources.filter(({ remote }) => remote !== undefined) : sources;
  const checked = all.filter(({ source }) => !unchecked.includes(source));
  if (checked.length === all.length) return only ? 'Remote only' : 'All sources';
  const from =
    checked.length <= 2
      ? checked.map(sourceName).join(', ')
      : `${checked.length} of ${all.length} ${only ? 'remotes' : 'sources'}`;
  return only ? `${from}, remote only` : from;
}

/** Whose branches a filter lists: "Any author", "Ada, Bob", "3 authors", "All but 3 authors". */
export function authorsText({
  authors,
  exceptAuthors,
}: Pick<BranchFilter, 'authors' | 'exceptAuthors'>): string {
  if (authors.length === 0) return 'Any author';
  if (authors.length > 2) return `${exceptAuthors ? 'All but ' : ''}${many(authors.length, 'author')}`;
  return `${exceptAuthors ? 'Not ' : ''}${authors.join(', ')}`;
}

export const MERGED_TEXT = { merged: 'Merged', own: 'Not merged' } as const;

/** The most branches a view of their own is called by their names. */
const NAMED = 2;

/** What a graph of these branches is called: their names, or how many there are. */
export function graphTitle(names: readonly string[]): string {
  return names.length <= NAMED ? names.join(', ') : branches(names.length);
}

/** How a local branch stands with the one it tracks: "in step", "2 commits to push, 3 to pull". */
function sync({ ahead, behind }: RefInfo): string {
  if (!ahead && !behind) return 'in step';
  if (!behind) return `${many(ahead!, 'commit')} to push`;
  return ahead
    ? `${many(ahead, 'commit')} to push, ${behind.toLocaleString()} to pull`
    : `${many(behind, 'commit')} to pull`;
}

/** Where a branch is, and how the two stand when it is in two places. */
export function whereabouts(item: BranchItem): string {
  const { local, remote } = item;
  if (item.unfetched) return `On ${remote}, not fetched here`;
  if (!local) return `On ${remote}`;
  const here = local.isHead ? 'Checked out' : 'Local';
  if (item.tracking) return `${here}, and on ${remote}: ${sync(local)}`;
  if (!local.upstream) return `${here}, tracks no remote branch`;
  if (local.gone)
    return local.unfetched
      ? `${here}. It tracks ${local.upstream}, which is not fetched here`
      : `${here}. ${local.upstream}, which it tracked, is gone`;
  return `${here}, tracks ${local.upstream}: ${sync(local)}`;
}

/** How a branch stands against another: "3 commits of its own, 5 behind main". */
export function standingText(own: number, behind: number, base: string): string {
  if (own === 0) return behind === 0 ? `The same as ${base}` : `Merged: ${base} has all its commits`;
  return `${many(own, 'commit')} of its own, ${behind === 0 ? `none behind ${base}` : `${behind.toLocaleString()} behind ${base}`}`;
}
