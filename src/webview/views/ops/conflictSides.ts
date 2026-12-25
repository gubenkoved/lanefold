import type { OpState } from '../../../shared/operations';
import { shortSha } from '../../graph/format';

/** The sides of the conflict as they are named to choose from (see `sideLabels`). */
export interface ConflictSides {
  readonly current: string;
  readonly incoming: string;
  readonly currentName: string;
  readonly incomingName: string;
  readonly currentTitle: string;
  readonly incomingTitle: string;
  /** The sides in a sentence (“main”, “the stash”), and the version a file has from them. */
  readonly currentShort: string;
  readonly incomingShort: string;
  readonly currentVersion: string;
  readonly incomingVersion: string;
}

/** A commit’s subject for a button: in quotes, shortened (undefined when there is none). */
export function quoted(subject: string | undefined, max = 28): string | undefined {
  if (!subject) return undefined;
  return `“${subject.length > max ? `${subject.slice(0, max - 1)}…` : subject}”`;
}

/**
 * Sides of a conflict in plain words, named by what they are — a branch, or the commit being
 * applied by its subject: never "ours/theirs", which flip meaning in a rebase.
 */
export function sideLabels(state: OpState): ConflictSides {
  const named = nameSides(state);
  const short = (label: string) => label.replace(/^(?:Keep|Use) /, '');
  const current = short(named.current);
  const incoming = short(named.incoming);
  const version = (name: string) =>
    name === 'your changes'
      ? 'your version'
      : name.startsWith('“')
        ? `the version of ${name}`
        : `${name}’s version`;
  return {
    ...named,
    currentShort: current === 'current' ? 'the current branch' : current,
    incomingShort: incoming === 'incoming' ? 'the incoming side' : incoming,
    currentVersion: current === 'current' ? 'the current version' : version(current),
    incomingVersion: incoming === 'incoming' ? 'the incoming version' : version(incoming),
  };
}

/** What a choice of each side is called, and what the side is. */
function nameSides(
  state: OpState,
): Omit<ConflictSides, 'currentShort' | 'incomingShort' | 'currentVersion' | 'incomingVersion'> {
  const subject = state.commitSubject ? ` “${state.commitSubject}”` : '';
  // The commit being applied, as a button names it: its subject, else its short name.
  const applied = quoted(state.commitSubject) ?? (shortSha(state.commit) || undefined);
  if (state.kind === 'rebase') {
    // A history edit replays the branch's own commits onto the history edited so far.
    const branch = state.branch ?? 'HEAD';
    const onto = state.historyEdit ? `${branch} as edited so far` : (state.ontoRef ?? 'upstream');
    const replayed = shortSha(state.commit) || 'replayed';
    return {
      current: `Keep ${state.historyEdit ? branch : onto}`,
      incoming: `Use ${applied ?? 'the replayed commit'}`,
      currentName: state.historyEdit ? `${branch} (edited so far)` : onto,
      incomingName: `${replayed}${subject}`,
      currentTitle: state.historyEdit
        ? `The version in ${onto}, before this commit`
        : `The version in ${onto}, which the commits are replayed onto`,
      incomingTitle: `The version in ${shortSha(state.commit) || 'the commit being replayed'}${subject}`,
    };
  }
  if (!state.kind) {
    const incoming =
      state.applied === 'stash' ? 'the stash' : state.applied === 'carried' ? 'your changes' : 'incoming';
    return {
      current: `Keep ${state.branch ?? 'current'}`,
      incoming: `Use ${incoming}`,
      currentName: state.branch ?? 'Current',
      incomingName: `${incoming.charAt(0).toUpperCase()}${incoming.slice(1)}`,
      currentTitle: `The version in ${state.branch ?? 'the current branch'}, before the changes were applied`,
      incomingTitle: `The version ${
        state.applied === 'stash'
          ? 'in the stash'
          : state.applied === 'carried'
            ? 'you brought along'
            : 'in the applied changes'
      }`,
    };
  }
  const incomingName = state.incomingRef ?? (shortSha(state.commit) || 'incoming');
  const what =
    state.kind === 'revert'
      ? 'the revert'
      : state.kind === 'cherry-pick'
        ? `the picked commit ${shortSha(state.commit)}${subject}`
        : `${incomingName}${state.incomingRef && state.commit ? ` (${shortSha(state.commit)})` : ''}`;
  return {
    current: `Keep ${state.branch ?? 'current'}`,
    incoming:
      state.kind === 'revert'
        ? 'Use the revert'
        : state.kind === 'cherry-pick'
          ? `Use ${applied ?? 'the picked commit'}`
          : `Use ${state.incomingRef ?? applied ?? 'incoming'}`,
    currentName: state.branch ?? 'Current',
    incomingName:
      state.kind === 'revert'
        ? `Revert of ${shortSha(state.commit)}${subject}`
        : state.kind === 'cherry-pick'
          ? `${shortSha(state.commit)}${subject}`
          : incomingName,
    currentTitle: `The version in ${state.branch ?? 'the current branch'} (HEAD)`,
    incomingTitle: `The version from ${what}`,
  };
}
