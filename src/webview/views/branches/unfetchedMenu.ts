import type { BranchesOf } from '../../../shared/fetchChoice';
import type { MenuEntry } from '../../components/Menu';
import { NAMES } from '../../components/names';
import { fetchAndSwitch } from '../../state/fetchChoice';
import { copyWithToast } from '../log/parts';
import { byRemote, type BranchItem } from './branchItems';
import { branches } from './branchText';

/*
 * What can be done with branches that are not fetched, one or several: little beyond fetching them,
 * as nothing but their names is known here.
 */

/** Fetching branches from the Branches view, which keeps them chosen. */
export interface FetchActions {
  /** As they are now, each remote's in one go; later fetches leave them out as before. */
  readonly once: (items: readonly BranchItem[]) => void;
  /** With every fetch, after a review: what each remote's fetches bring is a choice of its own. */
  readonly fromNowOn: (group: BranchesOf) => void;
}

/** Fetching what is chosen of one remote (`total`: of all of them) from now on. */
export function fromNowOnLabel({ remote, names }: BranchesOf, total: number): string {
  if (total === 1) return 'Fetch it from now on…';
  if (names.length === total) return 'Fetch these from now on…';
  return `Fetch ${names.length.toLocaleString()} of ${remote} from now on…`;
}

export const everyFetchBrings = ({ names }: BranchesOf) =>
  `Every fetch brings ${names.length === 1 ? 'it' : 'them'}, like those chosen already.`;

export const ONCE_HINT = 'All in one go, as they are now. Later fetches leave them out again.';

export function copyNames(items: readonly BranchItem[]): void {
  void copyWithToast(
    items.map((item) => item.name).join('\n'),
    items.length === 1 ? 'name' : `${items.length.toLocaleString()} names`,
  );
}

export function unfetchedEntries(
  repoId: string,
  items: readonly BranchItem[],
  { once, fromNowOn }: FetchActions,
): MenuEntry[] {
  const { name, remote = '' } = items[0]!;
  const one = items.length === 1;
  return [
    { kind: 'title', label: one ? `${remote}/${name}` : branches(items.length) },
    ...(one
      ? [
          {
            id: 'fetch-switch',
            label: 'Fetch and check out',
            icon: NAMES.checkOut.icon,
            hint: `Fetch it from now on, then git switch -c ${name} --track ${remote}/${name}`,
            onSelect: () => fetchAndSwitch(repoId, remote, name),
          },
        ]
      : []),
    {
      id: 'fetch-once',
      label: one ? 'Fetch it once' : 'Fetch these once',
      icon: 'repo-fetch',
      shortcut: 'Enter',
      hint: one ? `git fetch ${remote} ${name}` : ONCE_HINT,
      onSelect: () => once(items),
    },
    ...byRemote(items).map((group) => ({
      id: `fetch-from-now-on-${group.remote}`,
      label: fromNowOnLabel(group, items.length),
      icon: 'repo-fetch',
      hint: everyFetchBrings(group),
      onSelect: () => fromNowOn(group),
    })),
    { kind: 'separator' },
    {
      id: 'copy',
      label: one ? 'Copy name' : `Copy ${items.length.toLocaleString()} names`,
      icon: 'copy',
      hint: one ? undefined : 'One name a line',
      onSelect: () => copyNames(items),
    },
  ];
}
