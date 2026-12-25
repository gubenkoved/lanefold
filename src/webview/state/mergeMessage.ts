import { create } from 'zustand';
import type { OpState } from '../../shared/operations';

/** The message of a merge as it was edited: the merge can be concluded where it is not in view. */
interface EditedMessage {
  readonly repoId: string;
  /** The commit being merged: another merge starts from git's message again. */
  readonly commit: string | undefined;
  readonly text: string;
}

const useEdited = create<{ readonly edited?: EditedMessage }>(() => ({}));

const textOf = (edited: EditedMessage | undefined, repoId: string, { commit, message = '' }: OpState) =>
  edited && edited.repoId === repoId && edited.commit === commit ? edited.text : message;

/** The message the merge is to have: git's, until it is edited. */
export const useMergeMessage = (repoId: string, state: OpState): string =>
  useEdited(({ edited }) => textOf(edited, repoId, state));

export function editMergeMessage(repoId: string, { commit }: OpState, text: string): void {
  useEdited.setState({ edited: { repoId, commit, text } });
}

/** The merge is over: one of the same commit later starts anew. */
export function forgetMergeMessage(repoId: string): void {
  if (useEdited.getState().edited?.repoId === repoId) useEdited.setState({ edited: undefined });
}

/** What goes on with the step git stopped at. Git's own message needs no repeating. */
export function continueWith(repoId: string, state: OpState): { kind: 'continue'; message?: string } {
  const message = textOf(useEdited.getState().edited, repoId, state);
  const edited =
    state.kind === 'merge' && message.trim() !== '' && message.trim() !== (state.message ?? '').trim();
  return edited ? { kind: 'continue', message } : { kind: 'continue' };
}
