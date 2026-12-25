import { useEffect } from 'react';
import { create } from 'zustand';
import { useRewrite } from './rewrite';
import { useApp } from './store';
import { plainLogTab, type TabModel } from './tabs';

/** The log tab asked to show what the last fetch brought, until it does. */
const useAsked = create<{ readonly tabId?: string }>(() => ({}));

/** Whether a tab has the commits of every branch, whatever is typed in its search box. */
function showsEverything(tab: TabModel): boolean {
  return (
    !!plainLogTab([{ ...tab, search: undefined }], { type: 'all' }) &&
    !tab.view?.firstParent &&
    !tab.view?.noMerges &&
    // (The history editor covers the tab it was opened in.)
    useRewrite.getState().session?.tabId !== tab.id
  );
}

/**
 * Searches the graph for what the last fetch brought: in the tab in front if it shows every
 * branch, else in one that does (a new one if there is none).
 */
export function showFetched(): void {
  const { tabs, activateTab, addTab } = useApp.getState();
  const front = tabs.tabs.find((tab) => tab.id === tabs.activeTabId);
  if (!front || !showsEverything(front)) {
    // One with a search of its own is somebody's commits, say: it stays as it is.
    const all = tabs.tabs.find((tab) => !tab.search && showsEverything(tab));
    if (all) activateTab(all.id);
    else addTab({ kind: 'log', title: 'All', view: { scope: { type: 'all' } } });
  }
  useAsked.setState({ tabId: useApp.getState().tabs.activeTabId });
}

/** Runs `show` once a tab is asked for what the last fetch brought, and is in front. */
export function useShowFetched(tabId: string, active: boolean, show: () => void): void {
  const asked = useAsked((state) => state.tabId === tabId);
  useEffect(() => {
    if (!asked || !active) return;
    useAsked.setState({ tabId: undefined });
    show();
  });
}
