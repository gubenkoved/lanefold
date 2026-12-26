/** The same column controls in the graph and the branch list, each with its own preferences. */

import type { MenuEntry } from '../components/Menu';
import { AVATAR_WIDTH, COLUMN_WIDTHS } from './columns';

type Person = 'author' | 'committer';
type SetWidth = (width: number) => void;

/** A column can be switched on yet omitted or shortened for lack of room. */
export function columnEntry(
  id: string,
  label: string,
  checked: boolean,
  toggle: () => void,
  options: {
    fixed?: string;
    dropped?: string;
    avatars?: boolean;
    compact?: boolean;
    hint?: string;
  },
): MenuEntry {
  const dropped = checked && options.dropped;
  return {
    id: `column-${id}`,
    label,
    checked,
    stays: true,
    disabled: !!options.fixed,
    reason: options.fixed,
    value: dropped ? 'No room' : undefined,
    hint:
      dropped ||
      (checked && options.avatars
        ? 'Avatar only. Drag the edge of the heading to show names'
        : checked && options.compact
          ? 'Shortened to fit the column'
          : options.hint),
    onSelect: toggle,
  };
}

function nameWidths(column: Person, setWidth: SetWidth, stays: boolean, hint?: string): MenuEntry[] {
  return [
    { label: 'Avatar only', width: AVATAR_WIDTH },
    { label: 'Compact names', width: 108 },
    { label: 'Standard width', width: COLUMN_WIDTHS[column] },
  ].map(({ label, width }) => ({
    id: `width-${column}-${width}`,
    stays,
    label,
    value: `${width} px`,
    hint: width === AVATAR_WIDTH ? undefined : hint,
    onSelect: () => setWidth(width),
  }));
}

export function authorWidthEntry(hidden: boolean, setWidth: SetWidth, hint?: string): MenuEntry {
  return {
    kind: 'submenu',
    id: 'author-width',
    label: 'Author width',
    disabled: hidden,
    reason: 'Switch on Author first',
    entries: nameWidths('author', setWidth, true, hint),
  };
}

/** The first section of a heading's menu. A narrow list can still save a preferred width. */
export function widthEntries(
  name: string,
  fit: () => void,
  person?: { column: Person; setWidth: SetWidth },
  unavailable?: string,
): MenuEntry[] {
  return [
    { kind: 'header', label: name },
    ...(person ? nameWidths(person.column, person.setWidth, false, unavailable) : []),
    {
      id: 'column-fit',
      label: 'Fit to text',
      hint: 'Double-click the edge of the column',
      disabled: !!unavailable,
      reason: unavailable,
      onSelect: fit,
    },
    { kind: 'separator' },
  ];
}

export function moveEntries(
  name: string,
  index: number,
  count: number,
  shift: (direction: -1 | 1) => void,
): MenuEntry[] {
  return [
    { kind: 'separator' },
    {
      id: 'column-left',
      label: `Move ${name} left`,
      icon: 'arrow-left',
      shortcut: { arrow: 'left', alt: true },
      disabled: index <= 0,
      reason: 'It is the first column',
      onSelect: () => shift(-1),
    },
    {
      id: 'column-right',
      label: `Move ${name} right`,
      icon: 'arrow-right',
      shortcut: { arrow: 'right', alt: true },
      disabled: index < 0 || index >= count - 1,
      reason: 'It is the last column',
      onSelect: () => shift(1),
    },
  ];
}

export function resetWidthsEntry(hasWidths: boolean, reset: () => void, stays = false): MenuEntry {
  return {
    id: 'column-reset-widths',
    stays,
    label: 'Reset widths',
    disabled: !hasWidths,
    reason: 'No widths have been set',
    hint: 'Keep the columns you chose and their order',
    onSelect: reset,
  };
}

export function resetColumnsEntry(isDefault: boolean, reset: () => void): MenuEntry {
  return {
    id: 'column-reset',
    label: 'Reset columns',
    disabled: isDefault,
    reason: 'The columns are as they come',
    hint: 'The usual columns, in the usual order and widths',
    onSelect: reset,
  };
}
