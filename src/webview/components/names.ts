/**
 * What several places offer has one name and one icon, so that what is learned in one of them holds
 * in the others.
 */
export const NAMES = {
  undo: { icon: 'reply', label: 'Undo' },
  redo: { icon: 'reply', mirrored: true, label: 'Redo' },
  /** Every change in one diff. */
  openAll: { icon: 'diff-multiple', label: 'Open all', title: 'Open all changes in a multi-file diff' },
} as const;
