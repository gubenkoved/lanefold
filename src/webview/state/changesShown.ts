import { useCallback } from 'react';
import { create } from 'zustand';

/**
 * The repository whose uncommitted changes are on screen, with the files git stopped on and what
 * concludes the step: the banner offers neither then.
 */
const useShown = create<{ readonly pane?: Element; readonly repoId?: string }>(() => ({}));

/** Whether the uncommitted changes of a repository are on screen, in the log tab in front. */
export const useChangesShown = (repoId: string | undefined): boolean =>
  useShown((state) => repoId !== undefined && state.repoId === repoId);

/** For the pane that shows them: a ref that notes when it is on screen (a tab left behind is not). */
export function useNoteChangesShown(repoId: string): (element: HTMLElement | null) => (() => void) | void {
  return useCallback(
    (pane: HTMLElement | null) => {
      if (!pane) return;
      const gone = () => {
        // The pane of the tab now in front may have said so before.
        if (useShown.getState().pane === pane) useShown.setState({ pane: undefined, repoId: undefined });
      };
      const observer = new ResizeObserver(([entry]) => {
        if (entry!.contentRect.width > 0) useShown.setState({ pane, repoId });
        else gone();
      });
      observer.observe(pane);
      return () => {
        observer.disconnect();
        gone();
      };
    },
    [repoId],
  );
}
