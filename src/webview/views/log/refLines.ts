import type { RefInfo } from '../../../shared/models';
import { openMenu, pointOf, type MenuAnchor, type MenuEntry } from '../../components/Menu';

/** A click on a pill, or a right click. */
export interface PillEvent {
  readonly currentTarget: EventTarget | null;
  readonly clientX: number;
  readonly clientY: number;
  readonly type?: string;
}

/** Where a pill's menu opens: by the pill, or where a right click happened, like any context menu. */
export function pillAnchor(event: PillEvent): MenuAnchor {
  return event.currentTarget instanceof Element && event.type !== 'contextmenu'
    ? event.currentTarget
    : pointOf(event);
}

const ICON: Record<RefInfo['kind'], string> = { branch: 'git-branch', remote: 'cloud', tag: 'tag' };

/** A line for each of these branches and tags, which opens what its own menu has (`entriesOf`). */
export function refLines(
  refs: readonly RefInfo[],
  entriesOf: (ref: RefInfo) => readonly MenuEntry[],
): MenuEntry[] {
  return refs.map((ref): MenuEntry => ({
    kind: 'submenu',
    id: `ref ${ref.name}`,
    label: ref.short,
    icon: ref.isHead ? 'check' : ICON[ref.kind],
    // The line says what it is about.
    entries: entriesOf(ref).filter((entry) => entry.kind !== 'title'),
  }));
}

/** The menu of a pill in a graph: its branch's or tag's own; for the several behind a "+N", a list of them. */
export function showPillMenu(
  refs: readonly RefInfo[],
  event: PillEvent,
  entriesOf: (ref: RefInfo, anchor: MenuAnchor) => readonly MenuEntry[],
): void {
  const anchor = pillAnchor(event);
  if (refs.length === 1) return openMenu(anchor, entriesOf(refs[0]!, anchor));
  openMenu(anchor, [
    { kind: 'title', label: `${refs.length} more on this commit` },
    ...refLines(refs, (ref) => entriesOf(ref, anchor)),
  ]);
}
