/**
 * What several places offer has one name and one icon, so that what is learned in one of them holds
 * in the others. Buttons may shorten a name that a menu writes out ("Open all", "Open all changes").
 */
export const NAMES = {
  undo: { icon: 'reply', label: 'Undo' },
  redo: { icon: 'reply', mirrored: true, label: 'Redo' },
  /** Every change in one diff: on a button, and in a menu. */
  openAll: { icon: 'diff-multiple', label: 'Open all', title: 'Open all changes in a multi-file diff' },
  openAllChanges: { icon: 'diff-multiple', label: 'Open all changes' },
  showInGraph: { icon: 'source-control', label: 'Show in graph' },
  checkOut: { icon: 'target', label: 'Check out' },
  chooseBranches: { icon: 'checklist', label: 'Choose branches…' },
  /** Pull with rebase too. */
  rebase: { icon: 'git-pull-request' },
  reset: { icon: 'debug-restart' },
  /** Throwing uncommitted changes away, and nothing else. */
  discard: { icon: 'discard' },
  /** Taking back what a commit did, with changes of its own. */
  revert: { icon: 'lf-revert' },
} as const;
