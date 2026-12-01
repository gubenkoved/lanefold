import type { LostCommit } from '../../../shared/models';
import { stashTitle } from '../stash/stashText';

/**
 * What a lost commit is called in lists: its subject; a dropped stash, what the stash list
 * called it (its message, or "WIP on main" for git's own messages).
 */
export function lostTitle(commit: Pick<LostCommit, 'subject' | 'stash'>): string {
  return commit.stash ? stashTitle(commit.stash) : commit.subject;
}
