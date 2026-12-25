import { create } from 'zustand';

/**
 * How much of a commit to bring into view: its row in the graph, its details too (the details
 * pane opens if it is closed), the focused commit box, or the row
 * from blame (which can also move to an unfiltered log). 'ifHere': its row, where the view has it;
 * nothing is said where it does not. 'conflicts': the files git stopped on, one of which takes the
 * focus; 'stopped': the same as git stops, without a word where they are not in the view, and
 * without taking the focus from anything.
 */
export type RevealShow = 'row' | 'details' | 'commitBox' | 'blame' | 'ifHere' | 'conflicts' | 'stopped';

/** A commit the host asked to show (blame hover, status bar), until a log view takes it. */
interface RevealStore {
  readonly request?: {
    readonly repoId: string;
    readonly sha: string;
    readonly show: RevealShow;
    /** Original log tab when a blamed commit needed a wider view. */
    readonly backTo?: string;
    readonly id: number;
    /** When it was asked for (ms since epoch). */
    readonly time: number;
  };
}

export const useReveal = create<RevealStore>(() => ({}));

let counter = 0;

export function requestReveal(repoId: string, sha: string, show: RevealShow = 'row', backTo?: string): void {
  useReveal.setState({ request: { repoId, sha, show, backTo, id: ++counter, time: Date.now() } });
}

/** Marks a request as handled (only if it is still the current one). */
export function takeReveal(id: number): void {
  if (useReveal.getState().request?.id === id) useReveal.setState({ request: undefined });
}
