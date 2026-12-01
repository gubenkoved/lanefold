import type { RewrittenBranch } from '../../shared/operations';
import { useApp } from './store';
import { compareTitle, type CompareConfig } from './tabs';

/**
 * Opens a comparison of `b` with what it was before it was rewritten (`a`), commit by commit —
 * or shows the tab that already compares the two that way. `onto`: what the rewrite replayed the
 * branch onto, when an operation says so.
 */
export function compareAsRewrite(a: string, b: string, onto?: CompareConfig['onto']): void {
  const { tabs, activateTab, addTab, updateTab } = useApp.getState();
  const compare: CompareConfig = { a, b, mode: 'rewrite', ...(onto ? { onto } : {}) };
  const open = tabs.tabs.find(
    (tab) =>
      tab.kind === 'compare' && tab.compare?.mode === 'rewrite' && tab.compare.a === a && tab.compare.b === b,
  );
  if (!open) {
    addTab({ kind: 'compare', title: compareTitle(compare), compare });
    return;
  }
  // Asked for again (the toast's button, then the reflog's entry): the tab that has it, which
  // keeps what it knows of the rewrite's target unless this says it anew.
  if (onto) updateTab(open.id, { compare });
  activateTab(open.id);
}

/**
 * Compares a branch an operation rewrote with what it was before: the commit it was at, with the
 * branch as it is now (its commit, when it was on no branch).
 */
export function compareWithBefore(rewrote: RewrittenBranch): void {
  compareAsRewrite(
    rewrote.before,
    rewrote.branch ?? rewrote.after,
    rewrote.onto ? { sha: rewrote.onto, tip: rewrote.after } : undefined,
  );
}
