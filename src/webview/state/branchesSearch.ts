import { create } from 'zustand';
import { showBranches } from './store';

/** What the Branches view is asked to find when something else opens it. */
export interface BranchesSearch {
  readonly text: string;
  /** Only the local branches. */
  readonly here?: boolean;
}

/** The last search asked for, until the view has taken it. */
export const useBranchesSearch = create<{ readonly asked?: BranchesSearch }>(() => ({}));

/** Opens the Branches view with a search in place: the branches pane lists only so many. */
export function findInBranches(search: BranchesSearch): void {
  useBranchesSearch.setState({ asked: search });
  showBranches();
}
