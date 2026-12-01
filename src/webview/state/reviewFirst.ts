/**
 * Choosing a menu's action with Shift held asks to look it over first: the operation it starts
 * opens its review, where its options are, even when it would otherwise run at once (a
 * cherry-pick or revert of one commit, say).
 */
let asked = false;

/** Runs a menu action; with `review`, whatever operation it starts is reviewed first. */
export function chooseAction(run: () => void, review: boolean): void {
  asked = review;
  try {
    run();
  } finally {
    asked = false;
  }
}

/** Whether the action being chosen right now was chosen with Shift held. */
export const reviewFirstAsked = (): boolean => asked;
