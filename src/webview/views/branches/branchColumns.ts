/**
 * The columns the lists of branches show beside the names (one choice for all of them, kept in the
 * webview's storage like its other preferences), and the menu that changes them.
 */

import { create } from 'zustand';
import type { MenuEntry } from '../../components/Menu';

const COLUMNS = ['subject', 'author', 'date', 'standing'] as const;
export type BranchColumn = (typeof COLUMNS)[number];

const NAMES: Readonly<Record<BranchColumn, string>> = {
  subject: 'Latest commit',
  author: 'Author',
  date: 'Date',
  standing: 'Ahead and behind',
};

/** A list narrower than this (px) leaves the column out: the same widths as in the stylesheet. */
const SHOWN_FROM: Readonly<Record<BranchColumn, number>> = {
  subject: 561,
  author: 561,
  date: 0,
  standing: 331,
};

const STORAGE_KEY = 'lanefold.branches.hiddenColumns';

/** The columns a stored choice hides (what it says of others is ignored). */
export function parseHidden(stored: string | null): readonly BranchColumn[] {
  const names = (stored ?? '').split(' ');
  return COLUMNS.filter((column) => names.includes(column));
}

function load(): readonly BranchColumn[] {
  try {
    return parseHidden(localStorage.getItem(STORAGE_KEY));
  } catch {
    return [];
  }
}

export const useBranchColumns = create<{ readonly hidden: readonly BranchColumn[] }>(() => ({
  hidden: load(),
}));

function toggle(column: BranchColumn): void {
  const { hidden } = useBranchColumns.getState();
  const next = COLUMNS.filter((one) => hidden.includes(one) !== (one === column));
  useBranchColumns.setState({ hidden: next });
  try {
    if (next.length > 0) localStorage.setItem(STORAGE_KEY, next.join(' '));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Not persisted; fine.
  }
}

// Another view of the same webview origin (the panel and an editor tab) changed them.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY || event.key === null) useBranchColumns.setState({ hidden: load() });
  });
}

/** A checkable item per column, for a list `width` pixels wide. */
export function branchColumnEntries(width: number): MenuEntry[] {
  const { hidden } = useBranchColumns.getState();
  return [
    { kind: 'header', label: 'Columns' },
    ...COLUMNS.map((column): MenuEntry => {
      const shown = !hidden.includes(column);
      return {
        id: `column-${column}`,
        label: NAMES[column],
        checked: shown,
        hint: shown && width < SHOWN_FROM[column] ? 'Shown when the list is wider' : undefined,
        onSelect: () => toggle(column),
      };
    }),
  ];
}
