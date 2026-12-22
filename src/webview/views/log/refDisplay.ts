import type { RefInfo, ViewConfig } from '../../../shared/models';
import type { MenuEntry } from '../../components/Menu';
import { toggleFavorite } from '../../state/favorites';
import { refShown, withRef } from './viewRefs';

/*
 * Whether a branch or tag is at hand and in sight, for its menu: the same from the branches pane
 * and from its label in a graph.
 */

/** Keeps a ref among the favorites, or no longer (`favorites`: full names, once loaded). */
export function favoriteEntry(repoId: string, ref: RefInfo, favorites: readonly string[]): MenuEntry {
  const favorite = favorites.includes(ref.name);
  return {
    id: 'favorite',
    label: favorite ? 'Remove from favorites' : 'Add to favorites',
    icon: favorite ? 'star-empty' : 'star-full',
    onSelect: () => toggleFavorite(repoId, ref.name),
  };
}

/** Shows a ref in a log view, or hides it there. */
export function shownEntry(
  view: ViewConfig,
  ref: RefInfo,
  refs: readonly RefInfo[],
  setView: (next: ViewConfig) => void,
  /** The key that does the same where the menu opens. */
  shortcut?: string,
): MenuEntry {
  const { shown, fixed } = refShown(view, ref);
  return {
    id: 'shown',
    label: shown ? 'Hide in this view' : 'Show in this view',
    icon: shown ? 'eye-closed' : 'eye',
    shortcut,
    disabled: !!fixed,
    reason: fixed,
    onSelect: () => setView(withRef(view, ref, !shown, refs)),
  };
}
